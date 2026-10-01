/**
 * ClipboardBanner — a preview strip that appears only while an image is armed
 * (copied or dragged in): a shadowed thumbnail plus its dimensions/size in an
 * accent tint. When nothing is armed it renders nothing at all, keeping the
 * text-first DM bar uncluttered — the composer handles the send.
 */
import { usePopupStore } from './store'
import { formatBytes } from '../shared/format'

export function ClipboardBanner(): JSX.Element | null {
  const image = usePopupStore((s) => s.clipboardImage)

  if (!image) return null

  return (
    <div className="mx-sm mt-xs flex items-center gap-sm rounded-md bg-accent/10 px-sm py-xs ring-1 ring-inset ring-accent/25">
      <img
        src={image.dataUrl}
        alt="Clipboard preview"
        draggable={false}
        className="h-9 w-9 shrink-0 rounded-sm object-cover shadow-product"
      />
      <div className="min-w-0 flex-1 leading-tight">
        <div className="text-fine font-semibold text-accent">Image ready to send</div>
        <div className="text-micro text-fg-muted">
          {image.width} × {image.height} · {formatBytes(image.byteLength)}
        </div>
      </div>
    </div>
  )
}
