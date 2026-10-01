/**
 * QuotedReplyBanner — Platform-authentic quoted/replied-to message preview.
 *
 * Used both inside speech bubbles (showing what a message replied to) and in the
 * live composer (showing the currently staged reply with a dismiss ✕ button).
 */
import type { PlatformId, QuotedMessage } from '@shared/types'
import { CloseIcon, ImageIcon, MicIcon, ReplyIcon } from '../shared/icons'

interface QuotedReplyBannerProps {
  platformId: PlatformId
  reply: QuotedMessage
  isOutgoing?: boolean
  isComposerDraft?: boolean
  onCancel?: () => void
  onClick?: () => void
}

export function QuotedReplyBanner({
  platformId,
  reply,
  isOutgoing = false,
  isComposerDraft = false,
  onCancel,
  onClick
}: QuotedReplyBannerProps): JSX.Element {
  // Platform-specific styling for the reply block
  const getThemeStyles = () => {
    switch (platformId) {
      case 'whatsapp':
        return {
          barColor: isOutgoing ? 'bg-[#25d366]' : 'bg-[#00a884]',
          authorColor: isOutgoing ? 'text-[#25d366] dark:text-[#25d366]' : 'text-[#00a884] dark:text-[#25d366]',
          bg: isOutgoing
            ? 'bg-black/20 text-white/90 border-l-[3.5px] border-[#25d366]'
            : 'bg-black/5 dark:bg-white/5 text-fg/90 border-l-[3.5px] border-[#00a884] dark:border-[#25d366]',
          draftBg: 'bg-emerald-500/10 border-l-4 border-emerald-500 text-fg'
        }
      case 'instagram':
        return {
          barColor: 'bg-gradient-to-b from-[#833ab4] to-[#fd1d1d]',
          authorColor: isOutgoing ? 'text-white font-semibold' : 'text-pink-600 dark:text-pink-400 font-semibold',
          bg: isOutgoing
            ? 'bg-black/25 text-white border-l-[3px] border-white/60'
            : 'bg-black/5 dark:bg-white/5 text-fg border-l-[3px] border-pink-500',
          draftBg: 'bg-pink-500/10 border-l-4 border-pink-500 text-fg'
        }
      case 'telegram':
        return {
          barColor: 'bg-[#50b2ff]',
          authorColor: isOutgoing ? 'text-[#50b2ff]' : 'text-[#3390ec]',
          bg: isOutgoing
            ? 'bg-black/25 text-white border-l-[3px] border-[#50b2ff]'
            : 'bg-[#3390ec]/10 text-fg border-l-[3px] border-[#3390ec]',
          draftBg: 'bg-sky-500/10 border-l-4 border-sky-500 text-fg'
        }
      case 'discord':
        return {
          barColor: 'bg-[#5865F2]',
          authorColor: 'text-[#5865F2]',
          bg: 'bg-[#5865F2]/10 text-fg border-l-[3px] border-[#5865F2]',
          draftBg: 'bg-indigo-500/10 border-l-4 border-indigo-500 text-fg'
        }
      default:
        return {
          barColor: 'bg-accent',
          authorColor: 'text-accent font-semibold',
          bg: 'bg-accent/10 text-fg border-l-[3px] border-accent',
          draftBg: 'bg-accent/10 border-l-4 border-accent text-fg'
        }
    }
  }

  const styles = getThemeStyles()
  const authorName = reply.senderName || (reply.isOutgoing ? 'You' : 'Original message')

  // Composer draft banner mode
  if (isComposerDraft) {
    return (
      <div
        className={`flex items-center justify-between rounded-t-xl px-3 py-1.5 backdrop-blur-md text-[12px] animate-in fade-in slide-in-from-bottom-1 duration-150 ${styles.draftBg}`}
      >
        <div className="flex items-center gap-2 min-w-0 pr-2">
          <ReplyIcon size={14} className="shrink-0 text-accent" />
          <div className="min-w-0">
            <div className="truncate font-semibold text-[11.5px] leading-tight text-accent">
              Replying to {authorName}
            </div>
            <div className="truncate text-[11.5px] text-fg-muted opacity-90 leading-tight">
              {reply.mediaType === 'image' ? '📷 Photo' : reply.mediaType === 'voice' ? '🎤 Voice message' : reply.text}
            </div>
          </div>
        </div>

        {onCancel && (
          <button
            type="button"
            onClick={onCancel}
            title="Cancel reply (Esc)"
            className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-fg-subtle transition-colors hover:bg-black/10 hover:text-fg dark:hover:bg-white/10"
          >
            <CloseIcon size={13} />
          </button>
        )}
      </div>
    )
  }

  // In-bubble quoted message card
  return (
    <div
      onClick={onClick}
      className={`group mb-1.5 flex cursor-pointer items-center justify-between overflow-hidden rounded-md px-2 py-1 text-[11.5px] transition-all hover:brightness-105 active:scale-[0.99] select-none ${styles.bg}`}
    >
      <div className="min-w-0 flex-1">
        <div className={`truncate text-[11px] font-bold leading-tight ${styles.authorColor}`}>
          {authorName}
        </div>
        <div className="flex items-center gap-1 truncate text-[11.5px] leading-tight opacity-90">
          {reply.mediaType === 'image' && <ImageIcon size={12} className="shrink-0 inline" />}
          {reply.mediaType === 'voice' && <MicIcon size={12} className="shrink-0 inline" />}
          <span className="truncate">{reply.text}</span>
        </div>
      </div>
    </div>
  )
}
