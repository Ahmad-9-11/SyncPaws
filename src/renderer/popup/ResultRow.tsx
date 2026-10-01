/**
 * ResultRow — one contact/chat in the list. The whole row toggles selection for
 * a fan-out send; a hover-revealed "open" button reveals that platform's chat
 * instead. Shows avatar (+platform chip +presence), name, subtitle/snippet,
 * relative time, unread state, and the multi-select check.
 */
import type { SearchResult, SendResult } from '@shared/types'
import { Avatar } from '../shared/Avatar'
import { relativeTime } from '../shared/format'
import { CheckIcon, OpenIcon, SpinnerIcon, AlertIcon } from '../shared/icons'

interface ResultRowProps {
  result: SearchResult
  index: number
  highlighted: boolean
  selected: boolean
  sending: boolean
  sendResult?: SendResult
  onToggle: (result: SearchResult) => void
  onSelectChat?: (result: SearchResult) => void
  onOpen: (result: SearchResult) => void
  onHover: (index: number) => void
}

const PLATFORM_CARD_STYLES: Record<string, { hover: string; highlight: string; accentBadge: string }> = {
  whatsapp: {
    hover: 'hover:border-emerald-500/30 hover:bg-emerald-500/[0.05]',
    highlight: 'bg-emerald-500/[0.08] border-emerald-500/30',
    accentBadge: 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 border-emerald-500/20'
  },
  instagram: {
    hover: 'hover:border-pink-500/30 hover:bg-gradient-to-r hover:from-purple-500/[0.05] hover:via-pink-500/[0.05] hover:to-orange-500/[0.05]',
    highlight: 'bg-gradient-to-r from-purple-500/[0.08] via-pink-500/[0.08] to-orange-500/[0.08] border-pink-500/30',
    accentBadge: 'bg-pink-500/15 text-pink-600 dark:text-pink-400 border-pink-500/20'
  },
  telegram: {
    hover: 'hover:border-sky-500/30 hover:bg-sky-500/[0.05]',
    highlight: 'bg-sky-500/[0.08] border-sky-500/30',
    accentBadge: 'bg-sky-500/15 text-sky-600 dark:text-sky-400 border-sky-500/20'
  },
  discord: {
    hover: 'hover:border-indigo-500/30 hover:bg-indigo-500/[0.05]',
    highlight: 'bg-indigo-500/[0.08] border-indigo-500/30',
    accentBadge: 'bg-indigo-500/15 text-indigo-400 border-indigo-500/20'
  },
  slack: {
    hover: 'hover:border-amber-500/30 hover:bg-amber-500/[0.05]',
    highlight: 'bg-amber-500/[0.08] border-amber-500/30',
    accentBadge: 'bg-amber-500/15 text-amber-500 border-amber-500/20'
  }
}

export function ResultRow({
  result,
  index,
  highlighted,
  selected,
  sending,
  sendResult,
  onToggle,
  onSelectChat,
  onOpen,
  onHover
}: ResultRowProps): JSX.Element {
  const time = relativeTime(result.lastActivityAt)
  const theme = PLATFORM_CARD_STYLES[result.platformId] || {
    hover: 'hover:bg-surface-2',
    highlight: 'bg-surface-2',
    accentBadge: 'bg-surface-3 text-fg-subtle border-line'
  }

  return (
    <div
      data-index={index}
      role="option"
      aria-selected={selected}
      onMouseMove={() => onHover(index)}
      onClick={() => (onSelectChat ? onSelectChat(result) : onToggle(result))}
      className={[
        'group relative flex cursor-pointer items-center gap-sm rounded-lg px-2.5 py-2 transition-all border border-transparent',
        highlighted ? theme.highlight : theme.hover,
        selected ? 'ring-1.5 ring-inset ring-accent' : ''
      ].join(' ')}
    >
      <Avatar
        name={result.name}
        platformId={result.platformId}
        avatarUrl={result.avatarUrl}
        presence={result.presence}
        size={38}
      />

      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-xs">
          <span className="truncate text-[14.5px] font-semibold leading-tight tracking-tightest text-fg">
            {result.name}
          </span>
          {result.unread && (
            <span className="h-2 w-2 shrink-0 rounded-full bg-accent animate-pulse" title="Unread" />
          )}
          {result.username && (
            <span className={`truncate text-[11px] font-medium px-1.5 py-0.2 rounded-full border ${theme.accentBadge}`}>
              @{result.username}
            </span>
          )}
        </div>
        {result.subtitle && !result.username && (
          <div className="flex items-center gap-1 truncate text-fine leading-tight text-fg-muted mt-0.5">
            {result.matchedInMessage && (
              <span className="shrink-0 rounded-xs bg-surface-3 px-1 text-micro text-fg-subtle">
                message
              </span>
            )}
            <span className="truncate text-micro text-fg-subtle">{result.subtitle}</span>
          </div>
        )}
      </div>

      <div className="flex shrink-0 items-center gap-xs">
        {time && !sendResult && (
          <span className="text-micro tabular-nums text-fg-subtle">{time}</span>
        )}

        {/* Open the actual chat (reveals the platform view) — hover affordance. */}
        <button
          type="button"
          title={`Open in ${result.platformId}`}
          aria-label="Open chat"
          onClick={(e) => {
            e.stopPropagation()
            onOpen(result)
          }}
          className="flex h-7 w-7 items-center justify-center rounded-full text-fg-muted opacity-0 transition-opacity hover:bg-surface-3 hover:text-fg group-hover:opacity-100"
        >
          <OpenIcon size={16} />
        </button>

        {/* Selection / send-state indicator. */}
        <div
          onClick={(e) => {
            e.stopPropagation()
            onToggle(result)
          }}
          className="flex items-center justify-center"
        >
          <SelectionMark selected={selected} sending={sending} sendResult={sendResult} />
        </div>
      </div>
    </div>
  )
}

function SelectionMark({
  selected,
  sending,
  sendResult
}: {
  selected: boolean
  sending: boolean
  sendResult?: SendResult
}): JSX.Element {
  if (sendResult) {
    return sendResult.ok ? (
      <span className="flex h-6 w-6 items-center justify-center rounded-full bg-[#30d158] text-white">
        <CheckIcon size={15} />
      </span>
    ) : (
      <span
        className="flex h-6 w-6 items-center justify-center rounded-full bg-[#ff453a] text-white"
        title={sendResult.error ?? 'Failed'}
      >
        <AlertIcon size={14} />
      </span>
    )
  }
  if (sending && selected) {
    return (
      <span className="flex h-6 w-6 items-center justify-center text-accent">
        <SpinnerIcon size={16} />
      </span>
    )
  }
  return (
    <span
      className={[
        'flex h-6 w-6 items-center justify-center rounded-full border transition-colors',
        selected ? 'border-accent bg-accent text-white' : 'border-line text-transparent'
      ].join(' ')}
    >
      <CheckIcon size={14} />
    </span>
  )
}
