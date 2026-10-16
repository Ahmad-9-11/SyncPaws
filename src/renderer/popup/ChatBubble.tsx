/**
 * ChatBubble — Platform-authentic message bubble component.
 *
 * Renders platform-accurate bubble tails, colors, quoted replies, voice note waveforms,
 * images, reaction badges, quick hover actions (Reply ↩️, React ❤️, Copy 📋), and the
 * chevron that opens the per-message menu (Reply / Copy / Edit / Delete).
 */
import { useState, useCallback, memo } from 'react'
import type { ChatMessage, PlatformId } from '@shared/types'
import { formatTime } from '../shared/format'
import {
  CheckDoubleIcon,
  CheckSingleIcon,
  SpinnerIcon,
  ReplyIcon,
  CopyIcon,
  HeartIcon,
  ChevronDownIcon
} from '../shared/icons'
import { VoiceNotePlayer } from './VoiceNotePlayer'
import { QuotedReplyBanner } from './QuotedReplyBanner'
import type { MenuAnchor } from './MessageMenu'

interface ChatBubbleProps {
  message: ChatMessage
  platformId: PlatformId
  contactName: string
  onReply?: (msg: ChatMessage) => void
  onReact?: (msg: ChatMessage, emoji: string) => void
  onScrollToMessage?: (msgId: string) => void
  onOpenMedia?: (msg: ChatMessage) => void
  /**
   * Ask the platform to play this note in its own view. Returning `false` means
   * it could not be played, which the player surfaces instead of animating over.
   */
  onPlayVoiceNote?: (msg: ChatMessage) => void | boolean | Promise<void | boolean>
  /** Open the per-message menu, anchored on the chevron that was clicked. */
  onOpenMenu?: (msg: ChatMessage, anchor: MenuAnchor) => void
  /** True while this message's menu is open, so the chevron stays lit. */
  menuOpen?: boolean
  /** True while a delete is in flight, so the bubble reads as busy, not gone. */
  deleting?: boolean
  /** True while this message is the one being edited in the composer. */
  editing?: boolean
}

export const ChatBubble = memo(function ChatBubble({
  message,
  platformId,
  contactName,
  onReply,
  onReact,
  onScrollToMessage,
  onOpenMedia,
  onPlayVoiceNote,
  onOpenMenu,
  menuOpen,
  deleting,
  editing
}: ChatBubbleProps): JSX.Element {
  const [showActions, setShowActions] = useState(false)
  const [copied, setCopied] = useState(false)
  const isOutgoing = message.isOutgoing
  const timeDisplay = message.timeString || (message.timestamp ? formatTime(message.timestamp) : '')

  const handleCopy = useCallback(() => {
    if (message.text) {
      void navigator.clipboard.writeText(message.text)
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    }
  }, [message.text])

  // Platform specific bubble styling
  const getBubbleStyles = () => {
    switch (platformId) {
      case 'whatsapp':
        return {
          outgoing:
            'bg-[#d9fdd3] dark:bg-[#005c4b] text-[#111b21] dark:text-[#e9edef] rounded-2xl rounded-tr-xs shadow-xs border border-emerald-600/10 dark:border-[#005c4b]/40',
          incoming:
            'bg-white dark:bg-[#202c33] text-[#111b21] dark:text-[#e9edef] rounded-2xl rounded-tl-xs shadow-xs border border-black/5 dark:border-white/5',
          authorNameColor: 'text-[#008069] dark:text-[#25d366]'
        }
      case 'instagram':
        return {
          outgoing:
            'bg-gradient-to-tr from-[#7834eb] via-[#d62976] to-[#fa7e1e] text-white font-normal rounded-[18px] rounded-br-[4px] shadow-sm',
          incoming:
            'bg-[#efefef] dark:bg-[#262626] text-fg dark:text-white rounded-[18px] rounded-bl-[4px] shadow-xs border border-black/5 dark:border-white/5',
          authorNameColor: 'text-pink-600 dark:text-pink-400'
        }
      case 'telegram':
        return {
          outgoing:
            'bg-[#eeffde] dark:bg-[#2b5278] text-[#111b21] dark:text-white rounded-2xl rounded-br-xs shadow-xs border border-emerald-500/20 dark:border-sky-600/30',
          incoming:
            'bg-white dark:bg-[#182533] text-[#111b21] dark:text-white rounded-2xl rounded-bl-xs shadow-xs border border-black/5 dark:border-white/5',
          authorNameColor: 'text-[#007acc] dark:text-[#50b2ff]'
        }
      case 'discord':
        return {
          outgoing: 'bg-[#5865F2] text-white rounded-xl rounded-br-xs shadow-xs',
          incoming: 'bg-white dark:bg-[#2b2d31] text-fg dark:text-white rounded-xl rounded-bl-xs shadow-xs border border-line/40',
          authorNameColor: 'text-[#5865F2]'
        }
      default:
        return {
          outgoing: 'bg-accent text-white rounded-2xl rounded-br-xs shadow-xs',
          incoming: 'bg-surface-2 text-fg rounded-2xl rounded-bl-xs shadow-xs border border-line/60',
          authorNameColor: 'text-accent'
        }
    }
  }

  const styles = getBubbleStyles()

  /**
   * The chevron opens the menu, and is measured from the click rather than from
   * the bubble: the menu hangs off the chevron, so that is the edge it should
   * line up with. Reported to the parent instead of rendering the menu here —
   * the message feed is a scroller, and a menu rendered inside it would be
   * clipped by it.
   */
  const handleOpenMenu = useCallback(
    (e: React.MouseEvent<HTMLButtonElement>) => {
      e.stopPropagation()
      const r = e.currentTarget.getBoundingClientRect()
      onOpenMenu?.(message, { top: r.top, bottom: r.bottom, left: r.left, right: r.right })
    },
    [message, onOpenMenu]
  )

  const isVoice =
    message.type === 'voice' ||
    message.text === '🎤 Voice message' ||
    Boolean(message.audioDuration) ||
    Boolean(message.text && (/^:?\d{1,2}:\d{2}$/.test(message.text.trim()) || /^:\d{2}$/.test(message.text.trim())))

  const voiceDuration =
    message.audioDuration ||
    (message.text && (/^:?\d{1,2}:\d{2}$/.test(message.text.trim()) || /^:\d{2}$/.test(message.text.trim()))
      ? (message.text.trim().startsWith(':') ? '0' + message.text.trim() : message.text.trim())
      : '0:05')

  return (
    <div
      onMouseEnter={() => setShowActions(true)}
      onMouseLeave={() => setShowActions(false)}
      className={`group relative flex flex-col py-1 ${isOutgoing ? 'items-end' : 'items-start'}`}
    >
      {/* Sender Name for Incoming Messages in Groups / Threads */}
      {!isOutgoing && message.senderName && message.senderName !== contactName && message.senderName !== 'You' && (
        <span className={`px-2.5 pb-0.5 text-[11px] font-bold tracking-tight ${styles.authorNameColor}`}>
          {message.senderName}
        </span>
      )}

      {/* Bubble Container with Adjacent Actions */}
      <div className={`relative group/bubble max-w-[88%] flex items-center gap-1.5 ${isOutgoing ? 'flex-row-reverse' : 'flex-row'}`}>
        {/* Main Bubble Card */}
        <div
          onDoubleClick={() => onReply?.(message)}
          className={`relative px-3.5 py-2 text-[13.5px] leading-relaxed break-words select-text transition-opacity ${
            isOutgoing ? styles.outgoing : styles.incoming
          } ${deleting ? 'pointer-events-none opacity-50' : ''} ${
            editing ? 'ring-2 ring-accent/70 ring-offset-1 ring-offset-transparent' : ''
          }`}
        >
          {/* Quoted / Replied-To Message Attachment */}
          {message.replyTo && (
            <QuotedReplyBanner
              platformId={platformId}
              reply={message.replyTo}
              isOutgoing={isOutgoing}
              onClick={() => message.replyTo?.id && onScrollToMessage?.(message.replyTo.id)}
            />
          )}

          {/* Media / Photo Thumbnail */}
          {message.mediaUrl && message.type !== 'voice' && !message.text?.includes('Voice message') && (
            <div
              className="mb-1.5 overflow-hidden rounded-xl bg-black/10 flex items-center justify-center cursor-pointer relative group/media select-none"
              onClick={() => onOpenMedia?.(message)}
              title="Click to view full size in app"
            >
              <img
                src={message.mediaUrl}
                alt="Attached media"
                className="max-h-56 w-full object-cover transition-transform duration-200 group-hover/media:scale-105"
                decoding="async"
                onError={(e) => {
                  e.currentTarget.onerror = null
                  e.currentTarget.style.display = 'none'
                }}
              />
              <div className="absolute inset-0 bg-black/10 opacity-0 group-hover/media:opacity-100 transition-opacity flex items-center justify-center">
                 <span className="text-white text-xs font-semibold bg-black/50 px-2.5 py-1 rounded-full backdrop-blur-sm shadow-sm">Open</span>
              </div>
            </div>
          )}

          {/* Voice Note Player (when type is voice) */}
          {isVoice ? (
            <VoiceNotePlayer
              platformId={platformId}
              duration={voiceDuration}
              isOutgoing={isOutgoing}
              waveform={message.audioWaveform}
              audioUrl={message.mediaUrl}
              onPlayPlatform={() => onPlayVoiceNote?.(message)}
            />
          ) : (message.type === 'image' || message.type === 'sticker' || message.mediaUrl) && (!message.text || message.text.includes('Photo') || message.text.includes('Sticker') || message.text.includes('ic-') || message.text.includes('wds-')) ? null : (
            <div className="whitespace-pre-wrap">{message.text}</div>
          )}

          {/* Timestamp & Delivery Status */}
          <div
            className={`mt-1 flex items-center justify-end gap-1 text-[10px] font-medium leading-none select-none ${
              isOutgoing
                ? platformId === 'instagram'
                  ? 'text-white/80'
                  : 'text-fg-subtle dark:text-white/70'
                : 'text-fg-subtle'
            }`}
          >
            {timeDisplay && <span>{timeDisplay}</span>}

            {/* WhatsApp prints this inline with the time, on the same baseline. */}
            {message.edited && <span className="opacity-80">edited</span>}

            {/* Status checkmarks for outgoing */}
            {isOutgoing && (
              <span className="inline-flex items-center gap-0.5">
                {deleting ? (
                  <SpinnerIcon size={10} className="text-fg-subtle dark:text-white/80" />
                ) : message.status === 'sending' ? (
                  <SpinnerIcon size={10} className={platformId === 'instagram' ? 'text-white/80' : 'text-fg-subtle dark:text-white/80'} />
                ) : message.status === 'failed' ? (
                  <span className="text-[#ff453a] font-bold">✕</span>
                ) : platformId === 'instagram' ? (
                  null
                ) : message.status === 'read' ? (
                  <CheckDoubleIcon size={13} className="text-[#53bdeb] dark:text-[#53bdeb]" />
                ) : message.status === 'delivered' ? (
                  <CheckDoubleIcon size={13} className="text-fg-subtle/80 dark:text-white/60" />
                ) : (
                  <CheckSingleIcon size={11} className="text-fg-subtle/80 dark:text-white/60" />
                )}
              </span>
            )}

            {/* Per-message menu trigger. Fades in with the bubble's hover, and
                stays lit while its own menu is open — otherwise the menu would
                look detached from the message it belongs to. */}
            {onOpenMenu && !deleting && (
              <button
                type="button"
                onClick={handleOpenMenu}
                title="More"
                aria-haspopup="menu"
                aria-expanded={menuOpen ? true : undefined}
                className={`-mr-1 flex h-4 w-4 items-center justify-center rounded-full transition-opacity ${
                  menuOpen ? 'opacity-100' : 'opacity-0 group-hover:opacity-100 focus-visible:opacity-100'
                } hover:bg-black/10 dark:hover:bg-white/15`}
              >
                <ChevronDownIcon size={11} />
              </button>
            )}
          </div>

          {/* Floating Reactions on Bubble */}
          {message.reactions && message.reactions.length > 0 && (
            <div className="absolute -bottom-2 right-2 flex items-center gap-1 rounded-full bg-surface-2 dark:bg-[#1E1E24] px-1.5 py-0.5 text-[11px] shadow-md border border-line/60">
              {message.reactions.map((r, idx) => (
                <span key={idx} className="flex items-center gap-0.5 font-medium leading-none">
                  <span>{r.emoji}</span>
                  {r.count && r.count > 1 && (
                    <span className="text-[9.5px] text-fg-subtle font-semibold">{r.count}</span>
                  )}
                </span>
              ))}
            </div>
          )}
        </div>

        {/* Floating Hover Action Toolbar (Positioned neatly beside bubble) */}
        {showActions && (
          <div
            className="z-30 flex items-center gap-0.5 rounded-full bg-surface/95 dark:bg-[#202026]/95 px-1.5 py-0.5 shadow-md border border-line/80 backdrop-blur-md shrink-0 animate-in fade-in zoom-in-95 duration-100"
          >
            {/* Quick React Heart */}
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation()
                onReact?.(message, '❤️')
              }}
              title="React ❤️"
              className="flex h-6 w-6 items-center justify-center rounded-full text-fg-subtle transition-colors hover:bg-pink-500/15 hover:text-pink-500"
            >
              <HeartIcon size={12} />
            </button>

            {/* Quick Reply Button */}
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation()
                onReply?.(message)
              }}
              title="Reply (Quote message)"
              className="flex h-6 w-6 items-center justify-center rounded-full text-fg-subtle transition-colors hover:bg-accent/15 hover:text-accent"
            >
              <ReplyIcon size={12} />
            </button>

            {/* Copy Text Button */}
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation()
                handleCopy()
              }}
              title={copied ? 'Copied!' : 'Copy message text'}
              className="flex h-6 w-6 items-center justify-center rounded-full text-fg-subtle transition-colors hover:bg-surface-3 hover:text-fg"
            >
              {copied ? <span className="text-[10px] font-bold text-emerald-500">✓</span> : <CopyIcon size={12} />}
            </button>
          </div>
        )}
      </div>
    </div>
  )
})
