/**
 * What happens after a file is dropped on SyncPaws.
 *
 * Two surfaces, because a drop means two different things depending on where it
 * lands. Dropped onto the app at large, it asks a question it cannot answer
 * itself — who is this for? — and gets a picker: the recent chats, with search
 * and checkboxes, and one button that says exactly how many people it will send
 * to. Dropped into a conversation the user already has open, the destination is
 * not in doubt, so the question collapses to a confirmation: a drop is easy to
 * fumble, and a file that goes to the wrong person cannot be recalled.
 *
 * Both surfaces stage the file rather than sending it. Nothing leaves the app
 * until the user has said where it goes and pressed a button that names the
 * destination.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { SearchResult } from '@shared/types'
import { formatBytes } from '../shared/format'
import { metaFor } from '../shared/platform'
import { Avatar } from '../shared/Avatar'
import { usePopupStore, resultKey } from './store'
import { useSendMedia } from './hooks'
import {
  SearchIcon,
  SendIcon,
  SpinnerIcon,
  CloseIcon,
  FileIcon,
  ImageIcon,
  CheckIcon,
  AlertIcon,
  PaperclipIcon
} from '../shared/icons'

/** A file is described the same way wherever it is shown. */
function KindIcon({ kind, size = 18 }: { kind: 'image' | 'video' | 'document'; size?: number }): JSX.Element {
  return kind === 'image' ? <ImageIcon size={size} /> : <FileIcon size={size} />
}

/**
 * The staged file, shown the same in both surfaces so the user can see at a
 * glance *which* file is about to go — the thing a mis-drop needs to be caught
 * by, and the thing a filename alone makes hard to spot among five similar ones.
 */
function FileChip({ name, byteLength, kind }: { name: string; byteLength: number; kind: 'image' | 'video' | 'document' }): JSX.Element {
  return (
    <div className="flex items-center gap-xs rounded-lg bg-surface-2 px-sm py-2 ring-1 ring-inset ring-line">
      <span className="shrink-0 text-fg-muted">
        <KindIcon kind={kind} />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-fine font-medium text-fg">{name}</span>
        <span className="block text-micro text-fg-subtle">
          {kind === 'image' ? 'Image' : kind === 'video' ? 'Video' : 'Document'} ·{' '}
          {formatBytes(byteLength)}
        </span>
      </span>
    </div>
  )
}

/**
 * Why some of the send did not happen.
 *
 * The composer surfaces a failed target as a red tick on that person's row, but
 * neither drop surface has rows to mark — the picker lists the destinations, not
 * the outcomes. Without this, a partial failure would leave the sheet sitting
 * there open with the selection intact and no explanation, which reads as the
 * button having done nothing. The selection is deliberately kept, because it is
 * exactly what a retry needs.
 */
function SendFailureNote({ count }: { count: number }): JSX.Element | null {
  const sendResults = usePopupStore((s) => s.sendResults)
  const failures = useMemo(
    () => (sendResults ?? []).filter((r) => !r.ok),
    [sendResults]
  )
  if (failures.length === 0) return null

  const shown = failures.slice(0, 3)
  return (
    <div className="mx-sm mb-xs rounded-lg bg-[#ff453a]/10 px-sm py-2 ring-1 ring-inset ring-[#ff453a]/30">
      <p className="text-micro font-semibold text-[#ff453a]">
        {failures.length} of {count} didn&rsquo;t send
      </p>
      <ul className="pt-1 text-micro leading-snug text-fg-muted">
        {shown.map((f) => (
          <li key={resultKey(f.target)} className="truncate">
            {f.target.name}
            {f.error ? ` — ${f.error}` : ''}
          </li>
        ))}
        {failures.length > shown.length && (
          <li className="text-fg-subtle">and {failures.length - shown.length} more</li>
        )}
      </ul>
    </div>
  )
}

/** One selectable chat in the picker. */
function TargetRow({
  result,
  selected,
  onToggle
}: {
  result: SearchResult
  selected: boolean
  onToggle: (r: SearchResult) => void
}): JSX.Element {
  return (
    <button
      type="button"
      role="option"
      aria-selected={selected}
      onClick={() => onToggle(result)}
      className={[
        'flex w-full items-center gap-sm rounded-lg border px-2.5 py-2 text-left transition-colors',
        selected
          ? 'border-accent/40 bg-accent/[0.07]'
          : 'border-transparent hover:bg-surface-2'
      ].join(' ')}
    >
      <Avatar
        name={result.name}
        platformId={result.platformId}
        avatarUrl={result.avatarUrl}
        presence={result.presence}
        size={34}
      />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-fine font-medium text-fg">{result.name}</span>
        <span className="block truncate text-micro text-fg-subtle">
          {metaFor(result.platformId).displayName}
          {result.username ? ` · @${result.username}` : ''}
        </span>
      </span>
      <span
        className={[
          'flex h-5 w-5 shrink-0 items-center justify-center rounded-md border transition-colors',
          selected ? 'border-accent bg-accent text-white' : 'border-line'
        ].join(' ')}
      >
        {selected && <CheckIcon size={13} />}
      </span>
    </button>
  )
}

/** Shared selection state for the picker: which chats, and how to find them. */
function useTargetPicker(): {
  query: string
  setQuery: (value: string) => void
  rows: SearchResult[]
  selected: Map<string, SearchResult>
  toggle: (r: SearchResult) => void
} {
  const idleResults = usePopupStore((s) => s.idleResults)
  const [query, setQuery] = useState('')
  const [live, setLive] = useState<{ for: string; rows: SearchResult[] } | null>(null)
  const [selected, setSelected] = useState<Map<string, SearchResult>>(() => new Map())

  // The full cross-platform answer, once the typing pauses. Until then the rows
  // are filtered from the chat list already in memory, so the list responds to
  // the first keystroke rather than to the round trip.
  useEffect(() => {
    const trimmed = query.trim()
    if (!trimmed) {
      setLive(null)
      return
    }
    let cancelled = false
    const timer = setTimeout(() => {
      void window.syncpaws
        .search(trimmed)
        .then((found) => {
          if (!cancelled) setLive({ for: trimmed, rows: found })
        })
        .catch(() => {
          /* the in-memory filter stays on screen; searching again retries */
        })
    }, 200)
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [query])

  const rows = useMemo((): SearchResult[] => {
    const trimmed = query.trim()
    // Named for the query it answers, not just held: a live result set is a
    // ranked answer to *one* string, and reusing it for the next one is wrong in
    // both directions — narrowing it as the user types more drops matches the
    // real answer would have, and it cannot grow back when they delete a letter.
    if (live && live.for === trimmed) return live.rows
    if (!trimmed) return idleResults
    const needle = trimmed.toLowerCase()
    return idleResults.filter(
      (r) =>
        r.name.toLowerCase().includes(needle) ||
        (r.username ? r.username.toLowerCase().includes(needle) : false)
    )
  }, [query, idleResults, live])

  const toggle = useCallback((r: SearchResult) => {
    setSelected((prev) => {
      const next = new Map(prev)
      const key = resultKey(r)
      if (next.has(key)) next.delete(key)
      else next.set(key, r)
      return next
    })
  }, [])

  return { query, setQuery, rows, selected, toggle }
}

/**
 * Shown while a file is being carried over the popup, before it is let go.
 *
 * It says what will happen, not just that something can: "drop to send" leaves
 * open whether the file goes to the person highlighted behind it or to nobody at
 * all, and the second is what a user will assume if the panel says nothing. So
 * it names the outcome, and the outcome depends on what is open underneath —
 * with a conversation up there is only one possible destination, and the hint
 * says so rather than promising a picker that will not appear.
 *
 * `pointer-events-none` keeps it out of the way of the drop it is advertising —
 * it is a sign, not a surface.
 */
export function DropHint(): JSX.Element {
  const activeChat = usePopupStore((s) => s.activeChat)
  return (
    // Aligned to the card, not the panel: the panel is the card plus a 10px
    // transparent gutter, so `inset-2.5` puts the ring exactly on the card's
    // edge. `inset-1` would draw it six pixels proud of the thing it outlines.
    <div className="pointer-events-none absolute inset-2.5 z-40 flex flex-col items-center justify-center gap-xs rounded-2xl border-2 border-dashed border-accent bg-accent/[0.06]">
      <PaperclipIcon size={22} className="text-accent" />
      <p className="text-fine font-semibold text-accent">Drop to send</p>
      <p className="text-micro text-fg-muted">
        {activeChat ? `To ${activeChat.name}, if you confirm` : 'You’ll pick who it goes to'}
      </p>
    </div>
  )
}

/**
 * A message the panel has to show somewhere, for the views that have nowhere.
 *
 * A refused file is normally reported by `ResultList`, which is the surface a
 * drop looks like it belongs to. But a drop can land with a conversation open or
 * the AI workspace up, and there the same refusal would have no place to appear.
 * Silence is the worst possible answer to "I dropped a file on this app" — it
 * reads as the app not having noticed, and the user's next move is to try again.
 */
export function ErrorToast(): JSX.Element | null {
  const error = usePopupStore((s) => s.error)
  const setError = usePopupStore((s) => s.setError)
  if (!error) return null

  return (
    <div className="absolute inset-x-2.5 top-2.5 z-50 flex items-start gap-xs rounded-xl bg-surface px-sm py-2.5 text-fg shadow-popup ring-1 ring-inset ring-[#ff453a]/40">
      <AlertIcon size={15} className="mt-px shrink-0 text-[#ff453a]" />
      <p className="min-w-0 flex-1 text-fine leading-snug">{error}</p>
      <button
        type="button"
        onClick={() => setError(null)}
        title="Dismiss"
        aria-label="Dismiss"
        className="-mr-1 flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-fg-muted transition-colors hover:text-fg"
      >
        <CloseIcon size={12} />
      </button>
    </div>
  )
}

/**
 * The recipient picker: a file was dropped on the app, and it needs a
 * destination. Replaces the panel body rather than overlaying it, so the window
 * grows to fit the list the same way the chat view does.
 */
export function DropPicker(): JSX.Element {
  const drop = usePopupStore((s) => s.pendingDrop)
  const setPendingDrop = usePopupStore((s) => s.setPendingDrop)
  const sending = usePopupStore((s) => s.sending)
  const sendMedia = useSendMedia()
  const { query, setQuery, rows, selected, toggle } = useTargetPicker()
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    inputRef.current?.focus()
  }, [])

  const cancel = useCallback((): void => {
    setPendingDrop(null)
  }, [setPendingDrop])

  // The count is the button's own label, so the user always knows what pressing
  // it will do before they do it — the whole point of asking.
  const count = selected.size
  const send = useCallback((): void => {
    if (count === 0 || !drop) return
    void sendMedia([...selected.values()], drop.media)
  }, [count, drop, selected, sendMedia])

  if (!drop) return <></>

  return (
    <div
      className="flex w-[390px] flex-col overflow-hidden rounded-2xl bg-surface text-fg shadow-popup ring-1 ring-inset ring-line/60"
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.preventDefault()
          cancel()
        }
      }}
    >
      <div className="flex items-center gap-xs px-sm pt-sm">
        <span className="flex h-11 items-center gap-xs text-fine font-semibold text-fg">
          <PaperclipIcon size={17} className="text-fg-muted" />
          Send this file to…
        </span>
        <span className="flex-1" />
        <button
          type="button"
          onClick={cancel}
          title="Cancel"
          aria-label="Cancel"
          className="flex h-11 w-11 shrink-0 items-center justify-center rounded-pill text-fg-muted transition-colors hover:bg-surface-2 hover:text-fg active:scale-95"
        >
          <CloseIcon size={18} />
        </button>
      </div>

      <div className="px-sm pb-xs">
        <FileChip name={drop.media.name} byteLength={drop.media.byteLength} kind={drop.media.kind} />
        {drop.note && (
          <p className="mt-xs text-micro leading-snug text-fg-subtle">{drop.note}</p>
        )}
      </div>

      <div className="px-sm pb-xs">
        <div className="flex h-10 items-center gap-xs rounded-pill bg-surface-2 px-md text-fg ring-1 ring-inset ring-line focus-within:ring-2 focus-within:ring-accent">
          <SearchIcon size={16} className="shrink-0 text-fg-muted" />
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search people…"
            className="min-w-0 flex-1 bg-transparent text-fine leading-none text-fg placeholder:text-fg-subtle focus:outline-none"
            spellCheck={false}
            autoComplete="off"
            type="text"
          />
        </div>
      </div>

      <div role="listbox" aria-label="Send to" className="sp-scroll max-h-[260px] overflow-y-auto px-1">
        {rows.length === 0 ? (
          <p className="px-sm py-lg text-center text-micro text-fg-subtle">
            {query.trim() ? 'No matches — try a different name.' : 'No chats yet.'}
          </p>
        ) : (
          rows.map((r) => (
            <TargetRow
              key={resultKey(r)}
              result={r}
              selected={selected.has(resultKey(r))}
              onToggle={toggle}
            />
          ))
        )}
      </div>

      <SendFailureNote count={count} />

      <div className="flex items-center gap-xs border-t border-line/60 px-sm py-xs">
        <span className="flex-1 text-micro text-fg-subtle">
          {count === 0 ? 'Choose one or more people' : `${count} selected`}
        </span>
        <button
          type="button"
          onClick={cancel}
          disabled={sending}
          className="rounded-pill px-md py-1.5 text-fine font-medium text-fg-muted transition-colors hover:bg-surface-2 hover:text-fg disabled:opacity-40"
        >
          Cancel
        </button>
        <button
          type="button"
          onClick={send}
          disabled={count === 0 || sending}
          className="flex items-center gap-xs rounded-pill bg-accent px-md py-1.5 text-fine font-semibold text-white transition-opacity hover:opacity-90 disabled:opacity-40"
        >
          {sending ? <SpinnerIcon size={14} /> : <SendIcon size={14} />}
          {count === 0 ? 'Send' : `Send to ${count}`}
        </button>
      </div>
    </div>
  )
}

/**
 * The confirmation shown when the file was dropped into a conversation that is
 * already open. The destination is known, so there is nothing to choose — but
 * it is still named, and still needs a press.
 */
export function DropConfirm({ chat }: { chat: SearchResult }): JSX.Element {
  const drop = usePopupStore((s) => s.pendingDrop)
  const setPendingDrop = usePopupStore((s) => s.setPendingDrop)
  const sending = usePopupStore((s) => s.sending)
  const sendMedia = useSendMedia()

  const cancel = useCallback((): void => {
    setPendingDrop(null)
  }, [setPendingDrop])

  const send = useCallback((): void => {
    if (!drop) return
    void sendMedia([chat], drop.media)
  }, [chat, drop, sendMedia])

  if (!drop) return <></>

  return (
    <div className="absolute inset-0 z-30 flex items-end justify-center bg-black/25 p-sm backdrop-blur-[2px]">
      <div className="w-full rounded-xl bg-surface p-sm text-fg shadow-popup ring-1 ring-inset ring-line/60">
        <p className="pb-xs text-fine font-semibold">Send to {chat.name}?</p>
        <FileChip name={drop.media.name} byteLength={drop.media.byteLength} kind={drop.media.kind} />
        {drop.note && (
          <p className="mt-xs text-micro leading-snug text-fg-subtle">{drop.note}</p>
        )}
        <SendFailureNote count={1} />
        <div className="flex items-center justify-end gap-xs pt-sm">
          <button
            type="button"
            onClick={cancel}
            disabled={sending}
            className="rounded-pill px-md py-1.5 text-fine font-medium text-fg-muted transition-colors hover:bg-surface-2 hover:text-fg disabled:opacity-40"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={send}
            disabled={sending}
            className="flex items-center gap-xs rounded-pill bg-accent px-md py-1.5 text-fine font-semibold text-white transition-opacity hover:opacity-90 disabled:opacity-40"
          >
            {sending ? <SpinnerIcon size={14} /> : <SendIcon size={14} />}
            Send
          </button>
        </div>
      </div>
    </div>
  )
}
