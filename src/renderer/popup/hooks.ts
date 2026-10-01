/**
 * Popup hooks: the imperative glue between the store and the typed bridge.
 *
 *  - `useSearch`        debounces the query and calls `syncpaws.search`.
 *  - `usePopupLifecycle` wires clipboard/status/shown events and the initial load.
 *  - `useAutoResize`    reports the panel's measured size back to the window.
 *  - `useSendText`      sends the composed message to the chosen targets.
 *  - `useSend`          sends the armed clipboard image to the chosen targets.
 */
import { useCallback, useEffect, type RefObject } from 'react'
import type { SearchResult, SendResult } from '@shared/types'
import { usePopupStore } from './store'

/** Debounced search that re-runs on query change and on refresh bumps. */
export function useSearch(): void {
  const query = usePopupStore((s) => s.query)
  const refreshNonce = usePopupStore((s) => s.refreshNonce)

  useEffect(() => {
    const { setResults, setLoading, setError, results } = usePopupStore.getState()
    let cancelled = false
    // Only show full loading spinner if we don't already have results to display
    if (results.length === 0 || query.trim().length > 0) {
      setLoading(true)
    }
    // Snappy search: recents load immediately (0ms), typed queries debounce at 60ms
    const delay = query.trim() ? 60 : 0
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
    }, delay)

    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [query, refreshNonce])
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

/** Send the armed clipboard image to every target. */
export function useSend(): (targets: SearchResult[]) => Promise<void> {
  return useCallback(async (targets: SearchResult[]) => {
    await runFanOut(targets, (ts) =>
      window.syncpaws.sendClipboard(
        ts.map((t) => ({ platformId: t.platformId, chatId: t.chatId, name: t.name }))
      )
    )
  }, [])
}
