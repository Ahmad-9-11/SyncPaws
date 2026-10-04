/**
 * ResultList — the scrollable body of the popup. Renders a small section header
 * ("Contacts · N" for the empty query, otherwise a match count), the rows
 * themselves, and the empty / loading / error placeholders. Keeps the
 * keyboard-highlighted row scrolled into view, and pages the contact index in as
 * the user reaches the bottom.
 */
import { useCallback, useEffect, useRef } from 'react'
import type { SearchResult } from '@shared/types'
import { usePopupStore, resultKey } from './store'
import { useContactList } from './hooks'
import { ResultRow } from './ResultRow'
import { PawIcon, AlertIcon } from '../shared/icons'

/** How close to the bottom (px) the user must scroll before the next page loads. */
const LOAD_MORE_THRESHOLD_PX = 240

interface ResultListProps {
  onToggle: (result: SearchResult) => void
  onSelectChat?: (result: SearchResult) => void
  onOpen: (result: SearchResult) => void
}

export function ResultList({ onToggle, onSelectChat, onOpen }: ResultListProps): JSX.Element {
  const results = usePopupStore((s) => s.results)
  const query = usePopupStore((s) => s.query)
  const loading = usePopupStore((s) => s.loading)
  const error = usePopupStore((s) => s.error)
  const highlight = usePopupStore((s) => s.highlight)
  const selected = usePopupStore((s) => s.selected)
  const sending = usePopupStore((s) => s.sending)
  const sendResults = usePopupStore((s) => s.sendResults)
  const contactsTotal = usePopupStore((s) => s.contactsTotal)
  const setHighlight = usePopupStore((s) => s.setHighlight)

  const { loadingMore, hasMore, loadMore } = useContactList()

  const scrollRef = useRef<HTMLDivElement>(null)

  // Follow the keyboard highlight — keep the active row within the viewport.
  useEffect(() => {
    const container = scrollRef.current
    if (!container || highlight < 0) return
    const row = container.querySelector<HTMLElement>(`[data-index="${highlight}"]`)
    row?.scrollIntoView({ block: 'nearest' })
  }, [highlight])

  // Fetch ahead of the bottom rather than at it, so the list keeps moving
  // instead of stopping dead and then jumping. `loadMore` ignores repeat calls
  // while a page is in flight or the index is exhausted, so the scroll event's
  // frequency is not a problem.
  const onScroll = useCallback((): void => {
    const container = scrollRef.current
    if (!container) return
    const distanceToBottom = container.scrollHeight - container.scrollTop - container.clientHeight
    if (distanceToBottom <= LOAD_MORE_THRESHOLD_PX) loadMore()
  }, [loadMore])

  const isSearch = query.trim().length > 0

  if (error) {
    return <Placeholder icon={<AlertIcon size={22} />} title="Something went wrong" hint={error} />
  }

  if (results.length === 0) {
    if (loading) {
      return (
        <Placeholder
          icon={<PawIcon size={24} />}
          title={isSearch ? 'Searching…' : 'Loading contacts…'}
          muted
        />
      )
    }
    return isSearch ? (
      <Placeholder icon={<PawIcon size={24} />} title="No matches" hint="Try a different name." />
    ) : (
      <Placeholder
        icon={<PawIcon size={24} />}
        title="No contacts yet"
        hint="Connect a platform in Settings to get started."
      />
    )
  }

  // Build a per-row send-result lookup so each row can show its own tick/alert.
  const sendByKey = sendResults ? new Map(sendResults.map((r) => [resultKey(r.target), r])) : null

  return (
    <div className="min-h-0 flex-1 overflow-hidden">
      <div className="flex items-baseline justify-between px-sm pb-1 pt-xs">
        <span className="text-micro font-semibold uppercase tracking-wide text-fg-subtle">
          {isSearch ? `${results.length} result${results.length === 1 ? '' : 's'}` : 'Contacts'}
        </span>
        {!isSearch && (
          <span className="text-micro text-fg-subtle">
            {/* `contactsTotal` is the whole index; `results.length` is what has been
                paged in so far. During a cold walk the two differ, and seeing the
                number climb is how the user knows more is still coming. */}
            {loadingMore
              ? `${results.length} of ${contactsTotal}`
              : hasMore
                ? `${contactsTotal} contacts`
                : `${results.length}`}
          </span>
        )}
      </div>
      <div
        ref={scrollRef}
        role="listbox"
        aria-label={isSearch ? 'Search results' : 'Contacts'}
        onScroll={onScroll}
        className="sp-scroll max-h-[300px] overflow-y-auto px-1 pb-1"
      >
        {results.map((result, index) => (
          <ResultRow
            key={resultKey(result)}
            result={result}
            index={index}
            highlighted={index === highlight}
            selected={selected.has(resultKey(result))}
            sending={sending}
            sendResult={sendByKey?.get(resultKey(result))}
            onToggle={onToggle}
            onSelectChat={onSelectChat}
            onOpen={onOpen}
            onHover={setHighlight}
          />
        ))}
        {!isSearch && hasMore && (
          <div className="px-sm py-2 text-center text-micro text-fg-subtle">
            {loadingMore ? 'Loading more…' : 'Scroll for more'}
          </div>
        )}
      </div>
    </div>
  )
}

function Placeholder({
  icon,
  title,
  hint,
  muted
}: {
  icon: JSX.Element
  title: string
  hint?: string
  muted?: boolean
}): JSX.Element {
  return (
    <div className="flex flex-col items-center gap-xs px-md py-lg text-center">
      <span className={muted ? 'text-fg-subtle' : 'text-fg-muted'}>{icon}</span>
      <span className="text-fine font-semibold text-fg">{title}</span>
      {hint && <span className="max-w-[240px] text-micro leading-snug text-fg-subtle">{hint}</span>}
    </div>
  )
}
