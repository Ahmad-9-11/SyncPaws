/**
 * Popup state — a single small Zustand store holding everything the search UI
 * renders from: the query, results, keyboard highlight, the multi-select target
 * set, the armed clipboard image, live platform statuses, and transient
 * send/loading flags. Orchestration (debounced search, IPC calls) lives in the
 * components/hooks; this store is pure state + setters.
 */
import { create } from 'zustand'
import type {
  ClipboardImage,
  OutgoingMedia,
  PlatformRuntimeStatus,
  SearchResult,
  SendResult
} from '@shared/types'

/** Stable per-result key: platform-scoped, unique across the merged list. */
export function resultKey(r: Pick<SearchResult, 'platformId' | 'chatId'>): string {
  return `${r.platformId}:${r.chatId}`
}

/**
 * A file dragged onto the app, waiting for the user to say where it goes.
 *
 * Held until the destination is chosen or the drop is cancelled, because the
 * question a drop asks — "who is this for?" — has no default answer. Dragging a
 * file *into an open conversation* is the one case that does, and it is answered
 * by confirming rather than by sending directly: a drop is easy to fumble, and a
 * file that goes to the wrong person cannot be taken back.
 */
export interface PendingDrop {
  media: OutgoingMedia
  /** An aside to show with it — e.g. that a multi-file drop kept only the first. */
  note?: string
}

interface PopupState {
  query: string
  /** The message being composed in the DM bar — the popup's primary action. */
  draft: string
  results: SearchResult[]
  /** Contact currently open in the compact Mini-Chat modal. */
  activeChat: SearchResult | null
  loading: boolean
  error: string | null
  /** Keyboard cursor into `results` (−1 = none). */
  highlight: number
  /** Chosen fan-out targets, keyed by `resultKey`. */
  selected: Map<string, SearchResult>
  clipboardImage: ClipboardImage | null
  /**
   * A file the user chose to attach, held as bytes plus a display name.
   *
   * Only ever the shape main handed back — the renderer never sees, names or
   * constructs a filesystem path; see `@main/media-picker`.
   */
  attachedMedia: OutgoingMedia | null
  statuses: PlatformRuntimeStatus[]
  sending: boolean
  /** Outcome of the most recent send, briefly surfaced then cleared. */
  sendResults: SendResult[] | null
  /** Bumped to force a re-run of the current search (e.g. when the popup reopens). */
  refreshNonce: number
  /** Size of the whole cross-platform contact index, not just the loaded pages. */
  contactsTotal: number
  /** Where the next page of the idle contact list starts; `null` = exhausted. */
  nextOffset: number | null
  /** True while a further page of contacts is in flight. */
  loadingMore: boolean
  /**
   * The idle chat list as it was last read, unfiltered.
   *
   * Held apart from `results` so a keystroke can be answered from it in the same
   * frame — see `useSearch`. `results` is the wrong source for that: once a query
   * is active it holds the *previous* query's answer, and filtering that again
   * makes the list shrink as the user refines and refuse to grow back when they
   * delete a character.
   */
  idleResults: SearchResult[]
  /** A dragged-in file awaiting a destination, if any. */
  pendingDrop: PendingDrop | null
  /**
   * True while a file is being carried over the popup.
   *
   * Separate from `pendingDrop` because the two are the before and after of one
   * gesture, and only the second one has anything to send.
   */
  dragActive: boolean

  setQuery: (query: string) => void
  setDraft: (draft: string) => void
  setResults: (results: SearchResult[]) => void
  /** Extend `results` with a later page, skipping any row already present. */
  appendResults: (results: SearchResult[]) => void
  /** Record the unfiltered idle list, in place or extended by a later page. */
  setIdleResults: (results: SearchResult[], append?: boolean) => void
  setPendingDrop: (drop: PendingDrop | null) => void
  setDragActive: (active: boolean) => void
  setActiveChat: (chat: SearchResult | null) => void
  setLoading: (loading: boolean) => void
  setError: (error: string | null) => void
  setHighlight: (index: number) => void
  moveHighlight: (delta: number) => void
  toggleSelect: (result: SearchResult) => void
  clearSelection: () => void
  setClipboardImage: (image: ClipboardImage | null) => void
  setAttachedMedia: (media: OutgoingMedia | null) => void
  setStatuses: (statuses: PlatformRuntimeStatus[]) => void
  setSending: (sending: boolean) => void
  setSendResults: (results: SendResult[] | null) => void
  setContactsTotal: (total: number) => void
  setNextOffset: (offset: number | null) => void
  setLoadingMore: (loading: boolean) => void
  /** Trigger a re-run of the active search/recents query. */
  bumpRefresh: () => void
  /** Reset search inputs but preserve active open chat conversation */
  softReset: () => void
  /** Reset everything to the just-opened state (query cleared, selection empty). */
  reset: () => void
}

export const usePopupStore = create<PopupState>((set) => ({
  query: '',
  draft: '',
  results: [],
  activeChat: null,
  loading: false,
  error: null,
  highlight: -1,
  selected: new Map(),
  clipboardImage: null,
  attachedMedia: null,
  statuses: [],
  sending: false,
  sendResults: null,
  refreshNonce: 0,
  contactsTotal: 0,
  nextOffset: null,
  loadingMore: false,
  idleResults: [],
  pendingDrop: null,
  dragActive: false,

  setQuery: (query) => set({ query }),
  setDraft: (draft) => set({ draft }),
  setActiveChat: (activeChat) => set({ activeChat }),
  setPendingDrop: (pendingDrop) => set({ pendingDrop }),
  setDragActive: (dragActive) => set({ dragActive }),
  setIdleResults: (incoming, append) =>
    set((state) => {
      if (!append) return { idleResults: incoming }
      const seen = new Set(state.idleResults.map(resultKey))
      const fresh = incoming.filter((r) => !seen.has(resultKey(r)))
      if (fresh.length === 0) return {}
      return { idleResults: [...state.idleResults, ...fresh] }
    }),
  setResults: (results) =>
    set((state) => ({
      results,
      // Keep the highlight in range; default to the first row when we have one.
      highlight:
        results.length === 0 ? -1 : Math.min(Math.max(state.highlight, 0), results.length - 1)
    })),
  appendResults: (incoming) =>
    set((state) => {
      // Dedupe on the way in: a page is fetched against the index as it was at
      // request time, so a walk that finished in between can shift a contact into
      // a later page it already appeared in. Appending a duplicate would give two
      // rows one React key.
      const seen = new Set(state.results.map(resultKey))
      const fresh = incoming.filter((r) => !seen.has(resultKey(r)))
      if (fresh.length === 0) return {}
      return { results: [...state.results, ...fresh] }
    }),
  setLoading: (loading) => set({ loading }),
  setError: (error) => set({ error }),
  setHighlight: (highlight) => set({ highlight }),
  moveHighlight: (delta) =>
    set((state) => {
      if (state.results.length === 0) return { highlight: -1 }
      const next = (state.highlight + delta + state.results.length) % state.results.length
      return { highlight: next }
    }),
  toggleSelect: (result) =>
    set((state) => {
      const next = new Map(state.selected)
      const key = resultKey(result)
      if (next.has(key)) next.delete(key)
      else next.set(key, result)
      return { selected: next }
    }),
  clearSelection: () => set({ selected: new Map() }),
  setClipboardImage: (clipboardImage) => set({ clipboardImage }),
  setAttachedMedia: (attachedMedia) => set({ attachedMedia }),
  setStatuses: (statuses) => set({ statuses }),
  setSending: (sending) => set({ sending }),
  setSendResults: (sendResults) => set({ sendResults }),
  setContactsTotal: (contactsTotal) => set({ contactsTotal }),
  setNextOffset: (nextOffset) => set({ nextOffset }),
  setLoadingMore: (loadingMore) => set({ loadingMore }),
  bumpRefresh: () => set((state) => ({ refreshNonce: state.refreshNonce + 1 })),
  softReset: () =>
    set((state) => ({
      query: '',
      draft: '',
      // A staged file goes with the draft it was staged alongside. The popup
      // closes on blur, so leaving one armed would mean a later Ctrl+Space and a
      // stray Enter could send a file the user chose minutes ago and forgot.
      attachedMedia: null,
      // A held drop goes the same way, and for a stronger version of the same
      // reason: it is not a chip in a bar but a prompt filling the panel, so
      // surviving a close would mean reopening SyncPaws to a question about a
      // file dropped in a previous, abandoned moment.
      pendingDrop: null,
      dragActive: false,
      error: null,
      highlight: state.results.length > 0 ? 0 : -1,
      selected: new Map(),
      sending: false,
      sendResults: null
    })),
  reset: () =>
    set((state) => ({
      query: '',
      draft: '',
      activeChat: null,
      attachedMedia: null,
      pendingDrop: null,
      dragActive: false,
      error: null,
      highlight: state.results.length > 0 ? 0 : -1,
      selected: new Map(),
      sending: false,
      sendResults: null
    }))
}))
