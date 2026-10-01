/**
 * Avatar — a contact's picture when the platform gave us one, else a tidy
 * initials tile, with a small brand-coloured platform chip in the corner so the
 * same person on different platforms stays visually distinct.
 */
import type { PlatformId, PresenceState } from '@shared/types'
import { metaFor, presenceColor } from './platform'
import { initials } from './format'
import { PlatformIcon } from './PlatformIcon'

interface AvatarProps {
  name: string
  platformId: PlatformId
  avatarUrl?: string
  presence?: PresenceState
  size?: number
}

/** A muted, deterministic tint for the initials fallback, derived from name. */
function tintFor(name: string): string {
  let hash = 0
  for (let i = 0; i < name.length; i++) hash = (hash * 31 + name.charCodeAt(i)) | 0
  const hue = Math.abs(hash) % 360
  return `hsl(${hue} 42% 52%)`
}

export function Avatar({
  name,
  platformId,
  avatarUrl,
  presence = 'unknown',
  size = 40
}: AvatarProps): JSX.Element {
  const meta = metaFor(platformId)
  const chip = Math.round(size * 0.44)
  const dot = presenceColor(presence)

  return (
    <div className="relative shrink-0" style={{ width: size, height: size }}>
      {avatarUrl ? (
        <img
          src={avatarUrl}
          alt=""
          className="h-full w-full rounded-full object-cover shadow-sm ring-1 ring-black/10 dark:ring-white/10"
          draggable={false}
        />
      ) : (
        <div
          className="flex h-full w-full items-center justify-center rounded-full font-text font-semibold text-white shadow-sm ring-1 ring-black/10 dark:ring-white/10"
          style={{ background: tintFor(name), fontSize: size * 0.36 }}
        >
          {initials(name)}
        </div>
      )}

      {/* Brand chip: authentic vector logo badge */}
      <span
        className="absolute -bottom-0.5 -right-0.5 flex items-center justify-center rounded-full shadow-md ring-2 ring-surface"
        style={{ width: chip, height: chip }}
        title={meta.displayName}
      >
        <PlatformIcon platformId={platformId} size={chip} />
      </span>

      {/* Presence dot (only when known). */}
      {dot && (
        <span
          className="absolute -top-0.5 right-0 rounded-full ring-2 ring-surface"
          style={{ width: size * 0.24, height: size * 0.24, background: dot }}
        />
      )}
    </div>
  )
}
