/**
 * Composer — the "little DM bar" at the foot of the popup and SyncPaws' primary
 * action. Type a message, hit ↵, and it's delivered to the targeted chat(s) in
 * the background without ever revealing a platform window.
 *
 * The same bar carries the other two things a message can be. An armed clipboard
 * image sends when the draft is empty. A file the user attached via the paperclip
 * sits above the field as a chip — visible, named, removable — and sends on the
 * same gesture. Text always wins over both when present.
 *
 * The circular button mirrors the whole send lifecycle: idle → sending → sent,
 * or a red retry state when a target failed.
 */
import { forwardRef } from 'react'
import type { SearchResult } from '@shared/types'
import { usePopupStore } from './store'
import { usePickMedia } from './hooks'
import {
  SendIcon,
  SpinnerIcon,
  CheckIcon,
  ImageIcon,
  AlertIcon,
  PaperclipIcon,
  CloseIcon
} from '../shared/icons'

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
  const attachedMedia = usePopupStore((s) => s.attachedMedia)
  const setAttachedMedia = usePopupStore((s) => s.setAttachedMedia)
  const pickMedia = usePickMedia()

  const hasText = draft.trim().length > 0
  const imageOnly = !hasText && Boolean(clipboardImage)
  const fileOnly = !hasText && Boolean(attachedMedia)
  const count = targets.length
  const failedCount = sendResults?.filter((r) => !r.ok).length ?? 0
  const allSent = sendResults != null && failedCount === 0
  // Need somewhere to send *and* something to send — typed text, a staged file,
  // or an armed clipboard image.
  const canSend = count > 0 && (hasText || fileOnly || imageOnly) && !sending

  const placeholder =
    count === 0
      ? 'Pick someone above to message'
      : count > 1
        ? `Message ${count} chats…`
        : `Message ${targets[0].name}…`

  return (
    <div className="flex flex-col gap-xs border-t border-line px-sm py-sm">
      {attachedMedia && (
        <FileChip
          name={attachedMedia.name}
          byteLength={attachedMedia.byteLength}
          onRemove={() => setAttachedMedia(null)}
        />
      )}
      <div className="flex items-center gap-xs">
        <div className="flex h-10 flex-1 items-center gap-xs rounded-pill bg-surface-2 px-md ring-1 ring-inset ring-line focus-within:ring-2 focus-within:ring-accent">
          <button
            type="button"
            onClick={() => void pickMedia()}
            title="Attach a photo, video or file"
            aria-label="Attach a file"
            className="-ml-1 flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-fg-muted transition-colors hover:text-accent"
          >
            <PaperclipIcon size={16} />
          </button>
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
          title={
            hasText
              ? 'Send message'
              : fileOnly
                ? `Send ${attachedMedia?.name}`
                : imageOnly
                  ? 'Send image'
                  : 'Type a message'
          }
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
          <ComposerIcon sending={sending} allSent={allSent} failed={failedCount > 0} />
        </button>
      </div>
    </div>
  )
})

/**
 * The staged file, shown above the field: its name, its size, and a way off.
 *
 * A file is the one part of a message the user cannot read back out of the
 * composer, so it says which file it is rather than showing an icon. The remove
 * control is what makes attaching safe to do by accident — without it, the only
 * way to unstage the wrong file would be to close the popup.
 */
function FileChip({
  name,
  byteLength,
  onRemove
}: {
  name: string
  byteLength: number
  onRemove: () => void
}): JSX.Element {
  return (
    <div className="flex items-center gap-xs rounded-lg bg-surface-2 px-sm py-1 ring-1 ring-inset ring-line">
      <PaperclipIcon size={13} className="shrink-0 text-accent" />
      <span className="min-w-0 flex-1 truncate text-xs text-fg" title={name}>
        {name}
      </span>
      <span className="shrink-0 text-[11px] tabular-nums text-fg-subtle">
        {formatSize(byteLength)}
      </span>
      <button
        type="button"
        onClick={onRemove}
        title="Remove attachment"
        aria-label="Remove attachment"
        className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-fg-muted transition-colors hover:text-fg"
      >
        <CloseIcon size={12} />
      </button>
    </div>
  )
}

/** Bytes as a person reads them. Mirrors the main process's format, for the chip. */
function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

/**
 * What the send button is showing. Always a paper plane in its resting state:
 * the button's one job is "send", and the armed image already has its own
 * indicator inside the field — swapping the plane for a media glyph made the
 * primary action read as "attach" at the exact moment it sends.
 */
function ComposerIcon({
  sending,
  allSent,
  failed
}: {
  sending: boolean
  allSent: boolean
  failed: boolean
}): JSX.Element {
  if (sending) return <SpinnerIcon size={17} />
  if (allSent) return <CheckIcon size={17} />
  if (failed) return <AlertIcon size={16} />
  return <SendIcon size={17} />
}
