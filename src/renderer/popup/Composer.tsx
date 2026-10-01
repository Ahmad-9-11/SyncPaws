/**
 * Composer — the "little DM bar" at the foot of the popup and SyncPaws' primary
 * action. Type a message, hit ↵, and it's delivered to the targeted chat(s) in
 * the background without ever revealing a platform window. If the draft is empty
 * but an image is armed, the same button sends that image instead — text always
 * wins when both are present. The circular button mirrors the whole send
 * lifecycle: idle → sending → sent, or a red retry state when a target failed.
 */
import { forwardRef } from 'react'
import type { SearchResult } from '@shared/types'
import { usePopupStore } from './store'
import { SendIcon, SpinnerIcon, CheckIcon, ImageIcon, AlertIcon } from '../shared/icons'

interface ComposerProps {
  /** Effective targets: the explicit selection, or the highlighted row. */
  targets: SearchResult[]
  onSubmit: () => void
}

export const Composer = forwardRef<HTMLInputElement, ComposerProps>(function Composer(
  { targets, onSubmit },
  ref
) {
  const draft = usePopupStore((s) => s.draft)
  const setDraft = usePopupStore((s) => s.setDraft)
  const sending = usePopupStore((s) => s.sending)
  const sendResults = usePopupStore((s) => s.sendResults)
  const clipboardImage = usePopupStore((s) => s.clipboardImage)

  const hasText = draft.trim().length > 0
  const imageOnly = !hasText && Boolean(clipboardImage)
  const count = targets.length
  const failedCount = sendResults?.filter((r) => !r.ok).length ?? 0
  const allSent = sendResults != null && failedCount === 0
  // Need somewhere to send *and* something to send (typed text, or an armed image).
  const canSend = count > 0 && (hasText || imageOnly) && !sending

  const placeholder =
    count === 0
      ? 'Pick someone above to message'
      : count > 1
        ? `Message ${count} chats…`
        : `Message ${targets[0].name}…`

  return (
    <div className="flex items-center gap-xs border-t border-line px-sm py-sm">
      <div className="flex h-10 flex-1 items-center gap-xs rounded-pill bg-surface-2 px-md ring-1 ring-inset ring-line focus-within:ring-2 focus-within:ring-accent">
        {imageOnly && <ImageIcon size={16} className="shrink-0 text-accent" />}
        <input
          ref={ref}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            // Enter sends; the panel keeps arrows (re-target) and Escape (close).
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault()
              if (canSend) onSubmit()
            }
          }}
          placeholder={placeholder}
          className="min-w-0 flex-1 bg-transparent text-[15px] leading-none tracking-tightest text-fg placeholder:text-fg-subtle focus:outline-none"
          spellCheck
          autoComplete="off"
          autoCorrect="off"
          type="text"
        />
      </div>
      <button
        type="button"
        onClick={onSubmit}
        disabled={!canSend}
        title={hasText ? 'Send message' : imageOnly ? 'Send image' : 'Type a message'}
        aria-label="Send"
        className={[
          'flex h-10 w-10 shrink-0 items-center justify-center rounded-full transition-all active:scale-95',
          !canSend
            ? 'cursor-not-allowed bg-surface-3 text-fg-subtle'
            : failedCount > 0
              ? 'bg-[#ff453a] text-white'
              : 'bg-accent text-white shadow-product'
        ].join(' ')}
      >
        <ComposerIcon sending={sending} allSent={allSent} failed={failedCount > 0} image={imageOnly} />
      </button>
    </div>
  )
})

function ComposerIcon({
  sending,
  allSent,
  failed,
  image
}: {
  sending: boolean
  allSent: boolean
  failed: boolean
  image: boolean
}): JSX.Element {
  if (sending) return <SpinnerIcon size={17} />
  if (allSent) return <CheckIcon size={17} />
  if (failed) return <AlertIcon size={16} />
  if (image) return <ImageIcon size={17} />
  return <SendIcon size={17} />
}
