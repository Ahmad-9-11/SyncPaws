/**
 * MessageMenu — the compact per-message menu opened by the hover chevron.
 *
 * Mirrors what WhatsApp and Telegram put behind their own chevron: Reply, Copy,
 * and — for your own messages — Edit and Delete. What the menu *offers* is
 * gated on what the platform's adapter can actually do
 * (`PlatformMeta.canDeleteMessages` / `canEditMessages`), so a platform that
 * cannot drive its own delete UI simply never shows the item. A menu entry that
 * cannot act is worse than no entry.
 *
 * Positioning is `fixed` against the viewport rather than absolute inside the
 * bubble, deliberately: the message feed is an `overflow-y-auto` scroller, and
 * an overflowing menu rendered inside it would be clipped — horizontally as well
 * as vertically, since a non-visible overflow on one axis computes the other to
 * `auto`. The popup is its own small window, so viewport coordinates and window
 * coordinates are the same thing here.
 */
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { ChatMessage, PlatformId } from '@shared/types'
import { metaFor } from '../shared/platform'
import { ReplyIcon, CopyIcon, EditIcon, TrashIcon, CheckIcon } from '../shared/icons'

/** The chevron's viewport rect, as the opener measured it. */
export interface MenuAnchor {
  top: number
  bottom: number
  left: number
  right: number
}

interface MessageMenuProps {
  message: ChatMessage
  platformId: PlatformId
  anchor: MenuAnchor
  /** True while the "copied" confirmation should show on the Copy item. */
  copied: boolean
  onReply: () => void
  onCopy: () => void
  onEdit: () => void
  onDelete: () => void
  onClose: () => void
}

/** Gap between the chevron and the menu, and the smallest tolerated inset. */
const GAP = 6
const EDGE = 6

export function MessageMenu({
  message,
  platformId,
  anchor,
  copied,
  onReply,
  onCopy,
  onEdit,
  onDelete,
  onClose
}: MessageMenuProps): JSX.Element {
  const meta = metaFor(platformId)
  const ref = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null)

  // Measured before paint, so the menu is never visible at the wrong place for a
  // frame. It defaults to hidden and is revealed by the position landing.
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const { width, height } = el.getBoundingClientRect()
    const vw = window.innerWidth
    const vh = window.innerHeight

    // Hangs off the side the bubble is on, so it reads as belonging to it.
    let left = message.isOutgoing ? anchor.right - width : anchor.left
    left = Math.max(EDGE, Math.min(left, vw - width - EDGE))

    // Below by default; flipped above when it would run off the bottom, since the
    // newest messages — where the menu is most often used — sit at the bottom.
    let top = anchor.bottom + GAP
    if (top + height > vh - EDGE) top = Math.max(EDGE, anchor.top - height - GAP)
    setPos({ left, top })
  }, [anchor, message.isOutgoing])

  // Outside click and Escape dismiss. `pointerdown` rather than `click` so the
  // menu is gone before the press lands on whatever is underneath it.
  useEffect(() => {
    const onPointerDown = (e: PointerEvent): void => {
      if (ref.current && e.target instanceof Node && ref.current.contains(e.target)) return
      onClose()
    }
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        onClose()
      }
    }
    window.addEventListener('pointerdown', onPointerDown, true)
    window.addEventListener('keydown', onKeyDown, true)
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true)
      window.removeEventListener('keydown', onKeyDown, true)
    }
  }, [onClose])

  const canEdit = message.isOutgoing && meta.canEditMessages && Boolean(message.text)
  const canDelete = meta.canDeleteMessages

  return (
    <div
      ref={ref}
      role="menu"
      style={{ left: pos?.left ?? 0, top: pos?.top ?? 0, visibility: pos ? 'visible' : 'hidden' }}
      className="animate-pop-in fixed z-50 w-44 overflow-hidden rounded-xl bg-surface/95 py-1 shadow-popup ring-1 ring-line/80 backdrop-blur-md"
    >
      <Item icon={<ReplyIcon size={14} />} label="Reply" onClick={onReply} />
      <Item
        icon={copied ? <CheckIcon size={14} /> : <CopyIcon size={14} />}
        label={copied ? 'Copied' : 'Copy'}
        onClick={onCopy}
      />
      {canEdit && <Item icon={<EditIcon size={14} />} label="Edit message" onClick={onEdit} />}
      {canDelete && (
        <Item
          icon={<TrashIcon size={14} />}
          // The label names the outcome, because the two deletes are not the same
          // act and the user should be choosing between them knowingly.
          label={message.isOutgoing ? 'Delete for everyone' : 'Delete for me'}
          destructive
          onClick={onDelete}
        />
      )}
    </div>
  )
}

function Item({
  icon,
  label,
  onClick,
  destructive
}: {
  icon: JSX.Element
  label: string
  onClick: () => void
  destructive?: boolean
}): JSX.Element {
  return (
    <button
      type="button"
      role="menuitem"
      onClick={onClick}
      className={`flex w-full items-center gap-2.5 px-3 py-1.5 text-left text-[13px] transition-colors ${
        destructive ? 'text-[#ff453a] hover:bg-[#ff453a]/10' : 'text-fg hover:bg-surface-2'
      }`}
    >
      <span className={destructive ? 'text-[#ff453a]' : 'text-fg-subtle'}>{icon}</span>
      {label}
    </button>
  )
}
