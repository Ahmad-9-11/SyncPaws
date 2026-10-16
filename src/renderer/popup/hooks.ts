/**
 * Popup hooks: the imperative glue between the store and the typed bridge.
 *
 *  - `useSearch`        answers a keystroke from memory, then debounces and
 *                       calls `syncpaws.search` for the ranked answer.
 *  - `useContactList`   pages the idle chat list behind the empty query.
 *  - `usePopupLifecycle` wires clipboard/status/shown events and the initial load.
 *  - `useAutoResize`    reports the panel's measured size back to the window.
 *  - `useSendText`      sends the composed message to the chosen targets.
 *  - `useSend`          sends the armed clipboard image to the chosen targets.
 *  - `usePickMedia`     opens the file chooser and stages what was chosen.
 *  - `useSendMedia`     sends a file — staged or dropped — to the chosen targets.
 *
 * `results` has exactly one writer at a time and the query decides which:
 * `useContactList` owns it while the query is empty, `useSearch` once it isn't.
 * Both writing it would mean whichever answered last won, which is how a slow
 * page of contacts could land on top of a search the user was reading.
 */
import { useCallback, useEffect, type RefObject } from 'react'
import type { ContactPage, OutgoingMedia, SearchResult, SendResult } from '@shared/types'
import { usePopupStore } from './store'

/**
 * Contacts fetched per page. Comfortably more than fits in the 300px list, so
 * the next page is usually already in hand by the time the user reaches the
 * bottom, and short enough that a cold first paint isn't waiting on a big slice.
 */
const CONTACT_PAGE_SIZE = 60

/** True while a typed query, rather than the idle contact list, owns `results`. */
function isSearching(): boolean {
  return usePopupStore.getState().query.trim().length > 0
}

/** Apply a page of the idle list to the store, in place or appended. */
function applyContactPage(page: ContactPage, mode: 'replace' | 'append'): void {
  const state = usePopupStore.getState()
  state.setContactsTotal(page.total)
  state.setNextOffset(page.nextOffset)
  // Recorded unfiltered as well as applied, so `useSearch` has a full set to
  // filter against the moment the user types — see `useSearch`.
  state.setIdleResults(page.items, mode === 'append')
  if (mode === 'append') state.appendResults(page.items)
  else state.setResults(page.items)
}

/**
 * Filter the idle list down to what `query` matches, keeping its recency order.
 *
 * Deliberately a plain substring test and nothing more. This is not trying to be
 * a search engine — it is answering the first few keystrokes from rows already
 * in memory while main's ranked, cross-platform answer is on its way. Anything
 * cleverer here would be thrown away a moment later, and would risk disagreeing
 * with the real answer about who exists.
 */
function filterIdleRows(rows: readonly SearchResult[], query: string): SearchResult[] {
  const needle = query.toLowerCase()
  return rows.filter(
    (r) =>
      r.name.toLowerCase().includes(needle) ||
      (r.username ? r.username.toLowerCase().includes(needle) : false)
  )
}

/** Debounced search that re-runs on query change and on refresh bumps. */
export function useSearch(): void {
  const query = usePopupStore((s) => s.query)
  const refreshNonce = usePopupStore((s) => s.refreshNonce)

  // Live platform results for a query we already answered from cache. Main
  // re-ranks its whole cache before pushing, so applying this is always safe —
  // it can add or reorder rows but never drop one that is already on screen.
  // The query is compared first because the user may have typed on: results for
  // a query they have moved past must be dropped, not flashed.
  useEffect(() => {
    return window.syncpaws.onSearchResultsLive(({ query: forQuery, results }) => {
      if (forQuery !== usePopupStore.getState().query.trim()) return
      usePopupStore.getState().setResults(results)
    })
  }, [])

  useEffect(() => {
    const trimmed = query.trim()
    // An empty query is the idle view, which `useContactList` owns. Asking main
    // to "search" for nothing would just be a slower way to fetch the head of
    // the same list, and the two would take turns overwriting `results`.
    if (!trimmed) return

    const { setResults, setLoading, setError, idleResults } = usePopupStore.getState()
    let cancelled = false

    // First paint, in this frame: filter the chat list already in memory and show
    // that. It is not the answer — main's ranked, cross-platform, cache-backed
    // answer is — but it is an answer, and it arrives before the debounce even
    // starts. Waiting for the round trip meant every keystroke showed the previous
    // query's rows for a fifth of a second.
    //
    // Only applied when it finds something. Typing a name that is not in the chat
    // list would otherwise blank the panel and flash "No matches" for the length
    // of the round trip, which reads as a broken search rather than a pending one.
    const local = filterIdleRows(idleResults, trimmed)
    if (local.length > 0) setResults(local)

    // Only show full loading spinner if we don't already have results to display
    if (usePopupStore.getState().results.length === 0) {
      setLoading(true)
    }
    // A typed query is debounced longer than the raw inter-key gap on purpose:
    // the answer shown above has already rendered, so the platform search this
    // triggers is an *enrichment*, not the first paint. On WhatsApp that search
    // drives the same sidebar box a send needs, so firing it less often is also
    // what keeps sends fast.
    const timer = setTimeout(() => {
      window.syncpaws
        .search(query)
        .then((res) => {
          if (cancelled) return
          setResults(res)
          setError(null)
        })
        .catch(() => {
          if (!cancelled) setError('Search failed — a platform may need reconnecting.')
        })
        .finally(() => {
          if (!cancelled) setLoading(false)
        })
    }, 220)

    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [query, refreshNonce])
}

/**
 * Owns the idle list: the chats the user is actually in, one row per person,
 * most recently active first — the app's own version of the WhatsApp chat list.
 *
 * Served from each platform's chat list, not from the accumulated contact
 * cache. The cache is every contact SyncPaws has ever seen, including people
 * who only ever turned up in a search, and paging that is what used to put
 * strangers at the top of this list. Nothing that has not been messaged is here.
 *
 * Paged because the list is genuinely long — a real account holds hundreds of
 * chats — and the popup only ever renders the couple of dozen in its 300px
 * viewport. Main answers with what it holds *now* and refreshes behind it, so a
 * cold start shows the previous session's list in milliseconds and corrects it
 * via {@link ContactsChanged} rather than blocking on the slowest platform.
 *
 * Returns the scroll handler's inputs; the caller wires them to its container.
 */
export function useContactList(): { loadingMore: boolean; hasMore: boolean; loadMore: () => void } {
  const query = usePopupStore((s) => s.query)
  const refreshNonce = usePopupStore((s) => s.refreshNonce)
  const loadingMore = usePopupStore((s) => s.loadingMore)
  const hasMore = usePopupStore((s) => s.nextOffset !== null)

  // Re-read everything currently loaded — used both for the initial page and
  // when main says the list moved. Deliberately re-fetches `results.length`
  // rows rather than resetting to one page: a user halfway down the list when a
  // background read finishes should see it grow, not snap back to the top.
  const refreshLoaded = useCallback((): void => {
    const loaded = Math.max(CONTACT_PAGE_SIZE, usePopupStore.getState().results.length)
    void window.syncpaws
      .listContacts({ offset: 0, limit: loaded })
      .then((page) => {
        if (isSearching()) return // the user started typing while we were away
        applyContactPage(page, 'replace')
      })
      .catch(() => {
        /* keep what we have; the next push or reopen retries */
      })
  }, [])

  useEffect(() => {
    if (query.trim()) return
    let cancelled = false
    const { setLoading, setError, results } = usePopupStore.getState()
    if (results.length === 0) setLoading(true)

    const limit = Math.max(CONTACT_PAGE_SIZE, usePopupStore.getState().results.length)
    window.syncpaws
      .listContacts({ offset: 0, limit })
      .then((page) => {
        if (cancelled || isSearching()) return
        applyContactPage(page, 'replace')
        setError(null)
      })
      .catch(() => {
        if (!cancelled && !isSearching()) {
          setError('Could not load contacts — a platform may need reconnecting.')
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })

    return () => {
      cancelled = true
    }
  }, [query, refreshNonce])

  // Main pushes this once a platform's chat-list read lands and whenever a
  // sweep notices the user's own activity move someone up.
  useEffect(() => {
    return window.syncpaws.onContactsChanged(() => {
      if (isSearching()) return
      refreshLoaded()
    })
  }, [refreshLoaded])

  const loadMore = useCallback((): void => {
    const state = usePopupStore.getState()
    if (state.query.trim()) return
    if (state.loadingMore || state.nextOffset === null) return
    const offset = state.nextOffset
    state.setLoadingMore(true)
    void window.syncpaws
      .listContacts({ offset, limit: CONTACT_PAGE_SIZE })
      .then((page) => {
        // Dropped silently if the user has started searching: their results are
        // the ones on screen, and this page is for a list nobody is looking at.
        if (isSearching()) return
        applyContactPage(page, 'append')
      })
      .catch(() => {
        /* leave `nextOffset` where it was, so the next scroll retries */
      })
      .finally(() => usePopupStore.getState().setLoadingMore(false))
  }, [])

  return { loadingMore, hasMore, loadMore }
}

/** Subscribe to main→renderer pushes and do the initial data pull. */
export function usePopupLifecycle(onShown?: () => void): void {
  useEffect(() => {
    const { setClipboardImage, setStatuses, bumpRefresh } = usePopupStore.getState()

    void window.syncpaws.getClipboardImage().then(setClipboardImage)
    void window.syncpaws.getPlatformStatuses().then(setStatuses)

    const offArmed = window.syncpaws.onClipboardArmed((event) => setClipboardImage(event.image))
    const offStatus = window.syncpaws.onPlatformStatus((statuses) => setStatuses(statuses))
    const offShown = window.syncpaws.onPopupShown(() => {
      void window.syncpaws.getClipboardImage().then(setClipboardImage)
      bumpRefresh()
      onShown?.()
    })

    return () => {
      offArmed()
      offStatus()
      offShown()
    }
  }, [onShown])
}

/** Report the measured content box to main so the window hugs the UI. */
export function useAutoResize(ref: RefObject<HTMLElement>): void {
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const report = (): void => {
      const rect = el.getBoundingClientRect()
      void window.syncpaws.resizePopup(Math.ceil(rect.width), Math.ceil(rect.height))
    }
    report()
    const observer = new ResizeObserver(report)
    observer.observe(el)
    return () => observer.disconnect()
  }, [ref])
}

/**
 * A fan-out send. On full success the popup dismisses itself shortly after; if
 * any target failed the popup stays open with the failures surfaced so the user
 * can retry just those. `deliver` performs the actual IPC (text or image);
 * `onAllOk` runs once every target succeeded, before the popup closes.
 */
async function runFanOut(
  targets: SearchResult[],
  deliver: (targets: SearchResult[]) => Promise<SendResult[]>,
  onAllOk?: () => void
): Promise<void> {
  if (targets.length === 0) return
  const { setSending, setSendResults, clearSelection } = usePopupStore.getState()
  setSending(true)
  setSendResults(null)
  try {
    const results = await deliver(targets)
    setSendResults(results)
    if (results.every((r) => r.ok)) {
      clearSelection()
      onAllOk?.()
      // Let the success tick register, then close.
      window.setTimeout(() => void window.syncpaws.closePopup(), 650)
    }
  } catch {
    setSendResults(targets.map((t) => ({ target: t, ok: false, error: 'Send failed' })))
  } finally {
    setSending(false)
  }
}

/** Send the composed message to every target — the popup's primary action. */
export function useSendText(): (targets: SearchResult[], text: string) => Promise<void> {
  return useCallback(async (targets: SearchResult[], text: string) => {
    const message = text.trim()
    if (!message) return
    await runFanOut(
      targets,
      (ts) =>
        window.syncpaws.sendText(
          ts.map((t) => ({ platformId: t.platformId, chatId: t.chatId, name: t.name })),
          message
        ),
      () => usePopupStore.getState().setDraft('')
    )
  }, [])
}

/**
 * Send the armed clipboard image to every target.
 *
 * The image is read from the store here, at send time, and travels with the call
 * — rather than being left for main to re-read from the OS clipboard once the
 * request lands. Those are not the same picture in general: the popup renders a
 * thumbnail from the bytes it was handed, while the clipboard is the user's and
 * moves on independently, so a main-side read is a race against whatever they
 * copied next. Losing that race is a send with nothing to attach.
 */
export function useSend(): (targets: SearchResult[]) => Promise<void> {
  return useCallback(async (targets: SearchResult[]) => {
    const image = usePopupStore.getState().clipboardImage
    if (!image) return
    await runFanOut(targets, (ts) =>
      window.syncpaws.sendClipboard(
        ts.map((t) => ({ platformId: t.platformId, chatId: t.chatId, name: t.name })),
        image
      )
    )
  }, [])
}

/**
 * Open the OS file chooser and stage what the user picked.
 *
 * The three outcomes are kept apart on purpose. A cancelled chooser leaves
 * everything exactly as it was — including a file already staged, which the user
 * may have meant to keep. A refusal (too large, unreadable) is *shown*, because
 * a chooser that closes and does nothing is indistinguishable from a click that
 * never registered. Only a file that actually arrived replaces what was staged.
 */
export function usePickMedia(): () => Promise<void> {
  return useCallback(async () => {
    const { setAttachedMedia, setError } = usePopupStore.getState()
    try {
      const result = await window.syncpaws.pickMedia()
      if (result.cancelled) return
      if (result.error) {
        setError(result.error)
        return
      }
      const file = result.files[0]
      if (!file) return
      setError(null)
      setAttachedMedia(file)
    } catch {
      setError('Could not attach that file.')
    }
  }, [])
}

/**
 * Send a file to every target, clearing the staged file once every one took it.
 *
 * `media` is optional and falls back to the file the user staged through the
 * chooser. The fallback exists because the composer's Enter key sends "whatever
 * is staged", and at that moment the caller has no interest in which of the two
 * routes put it there. Callers that *do* know — the drop picker, which holds the
 * bytes the user just dragged in and never staged in the store — pass them
 * explicitly, so a send can never pick up the wrong file from stale state.
 */
export function useSendMedia(): (targets: SearchResult[], media?: OutgoingMedia) => Promise<void> {
  return useCallback(async (targets: SearchResult[], media?: OutgoingMedia) => {
    const file = media ?? usePopupStore.getState().attachedMedia
    if (!file) return
    await runFanOut(
      targets,
      (ts) =>
        window.syncpaws.sendMedia(
          ts.map((t) => ({ platformId: t.platformId, chatId: t.chatId, name: t.name })),
          file
        ),
      () => {
        // Only the staged file is cleared. A file that arrived by drop was never
        // in the store, and clearing on its behalf would disarm a chosen file the
        // user is still holding.
        if (!media) usePopupStore.getState().setAttachedMedia(null)
      }
    )
  }, [])
}
