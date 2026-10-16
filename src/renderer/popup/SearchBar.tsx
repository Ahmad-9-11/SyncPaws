/**
 * SearchBar — the pill-shaped search input that owns the popup's focus, with a
 * leading glyph, an inline loading spinner, and the panel's chrome: the AI
 * workspace toggle, settings, and the close button.
 *
 * The close button is the popup's only pointer-driven dismissal now that the
 * panel no longer hides when it loses focus, so it is part of this row rather
 * than something the shell overlays. Escape remains as the keyboard
 * equivalent — see `App`.
 *
 * Text entry only; the panel handles navigation keys (see App). Enter hands off
 * to `onEnter` so the shell can move focus down into the message composer.
 */
import { forwardRef } from 'react'
import { usePopupStore } from './store'
import { SearchIcon, SpinnerIcon, SettingsIcon, CloseIcon } from '../shared/icons'

interface SearchBarProps {
  /** Fired on Enter — the shell uses it to focus the DM composer. */
  onEnter?: () => void
  onOpenAi?: () => void
  /** Dismiss the popup. The panel's only pointer dismissal. */
  onClose?: () => void
}

export const SearchBar = forwardRef<HTMLInputElement, SearchBarProps>(function SearchBar(
  { onEnter, onOpenAi, onClose },
  ref
) {
  const query = usePopupStore((s) => s.query)
  const loading = usePopupStore((s) => s.loading)
  const setQuery = usePopupStore((s) => s.setQuery)

  return (
    <div className="flex items-center gap-xs px-sm pt-sm">
      <div className="flex h-11 flex-1 items-center gap-xs rounded-pill bg-surface-2 px-md text-fg ring-1 ring-inset ring-line focus-within:ring-2 focus-within:ring-accent">
        <SearchIcon size={17} className="shrink-0 text-fg-muted" />
        <input
          ref={ref}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault()
              onEnter?.()
            }
          }}
          placeholder="Search people & chats…"
          className="min-w-0 flex-1 bg-transparent text-[15px] leading-none tracking-tightest text-fg placeholder:text-fg-subtle focus:outline-none"
          autoFocus
          spellCheck={false}
          autoComplete="off"
          autoCorrect="off"
          type="text"
        />
        {loading && <SpinnerIcon size={16} className="shrink-0 text-fg-muted" />}
      </div>
      {onOpenAi && (
        <button
          type="button"
          onClick={onOpenAi}
          title="Open AI Chat Workspace"
          aria-label="Open AI Chat Workspace"
          className="flex h-11 w-11 shrink-0 items-center justify-center rounded-pill bg-surface-2 text-accent shadow-2xs border border-line/60 transition-transform hover:scale-105 active:scale-95"
        >
          <span className="text-base">🐾</span>
        </button>
      )}
      <button
        type="button"
        onClick={() => void window.syncpaws.openSettings()}
        title="Settings"
        aria-label="Settings"
        className="flex h-11 w-11 shrink-0 items-center justify-center rounded-pill text-fg-muted transition-transform hover:text-fg active:scale-95"
      >
        <SettingsIcon size={19} />
      </button>
      {onClose && (
        <button
          type="button"
          onClick={onClose}
          title="Close (Esc)"
          aria-label="Close"
          className="flex h-11 w-11 shrink-0 items-center justify-center rounded-pill text-fg-muted transition-colors hover:bg-red-500/10 hover:text-red-500 active:scale-95"
        >
          <CloseIcon size={19} />
        </button>
      )}
    </div>
  )
})
