/**
 * Popup state — a single small Zustand store holding everything the search UI
 * renders from: the query, results, keyboard highlight, the multi-select target
 * set, the armed clipboard image, live platform statuses, and transient
 * send/loading flags. Orchestration (debounced search, IPC calls) lives in the
 * components/hooks; this store is pure state + setters.
 */
import { create } from 'zustand'
import type { ClipboardImage, PlatformRuntimeStatus, SearchResult, SendResult } from '@shared/types'

/** Stable per-result key: platform-scoped, unique across the merged list. */
export function resultKey(r: Pick<SearchResult, 'platformId' | 'chatId'>): string {
  return `${r.platformId}:${r.chatId}`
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
  statuses: PlatformRuntimeStatus[]
  sending: boolean
  /** Outcome of the most recent send, briefly surfaced then cleared. */
  sendResults: SendResult[] | null
  /** Bumped to force a re-run of the current search (e.g. when the popup reopens). */
  refreshNonce: number

  setQuery: (query: string) => void
  setDraft: (draft: string) => void
  setResults: (results: SearchResult[]) => void
  setActiveChat: (chat: SearchResult | null) => void
  setLoading: (loading: boolean) => void
  setError: (error: string | null) => void
  setHighlight: (index: number) => void
  moveHighlight: (delta: number) => void
  toggleSelect: (result: SearchResult) => void
  clearSelection: () => void
  setClipboardImage: (image: ClipboardImage | null) => void
  setStatuses: (statuses: PlatformRuntimeStatus[]) => void
  setSending: (sending: boolean) => void
  setSendResults: (results: SendResult[] | null) => void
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
  statuses: [],
  sending: false,
  sendResults: null,
  refreshNonce: 0,

  setQuery: (query) => set({ query }),
  setDraft: (draft) => set({ draft }),
  setActiveChat: (activeChat) => set({ activeChat }),
  setResults: (results) =>
    set((state) => ({
      results,
      // Keep the highlight in range; default to the first row when we have one.
      highlight:
        results.length === 0 ? -1 : Math.min(Math.max(state.highlight, 0), results.length - 1)
    })),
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
  setStatuses: (statuses) => set({ statuses }),
  setSending: (sending) => set({ sending }),
  setSendResults: (sendResults) => set({ sendResults }),
  bumpRefresh: () => set((state) => ({ refreshNonce: state.refreshNonce + 1 })),
  softReset: () =>
    set((state) => ({
      query: '',
      draft: '',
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
      error: null,
      highlight: state.results.length > 0 ? 0 : -1,
      selected: new Map(),
      sending: false,
      sendResults: null
    }))
}))
