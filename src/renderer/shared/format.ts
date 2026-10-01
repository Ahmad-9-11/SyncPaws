/**
 * Small, dependency-free formatting helpers shared by the renderers.
 */

/** Human, compact relative time ("now", "5m", "3h", "2d", "Mar 4"). */
export function relativeTime(epochMs: number | undefined, now = Date.now()): string {
  if (!epochMs) return ''
  const diff = Math.max(0, now - epochMs)
  const sec = Math.floor(diff / 1000)
  if (sec < 45) return 'now'
  const min = Math.floor(sec / 60)
  if (min < 60) return `${min}m`
  const hr = Math.floor(min / 60)
  if (hr < 24) return `${hr}h`
  const day = Math.floor(hr / 24)
  if (day < 7) return `${day}d`
  return new Date(epochMs).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
}

/** Format timestamp into compact clock time ("10:45 AM" or "14:30"). */
export function formatTime(epochMs: number | undefined): string {
  if (!epochMs) return ''
  return new Date(epochMs).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
}

/** Compact byte size for the clipboard thumbnail ("48 KB", "1.2 MB"). */
export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  const kb = bytes / 1024
  if (kb < 1024) return `${Math.round(kb)} KB`
  return `${(kb / 1024).toFixed(1)} MB`
}

/** Up-to-two-letter initials for an avatar fallback. */
export function initials(name: string): string {
  const parts = name
    .trim()
    .split(/\s+/)
    .filter((p) => /[\p{L}\p{N}]/u.test(p))
  if (parts.length === 0) return '?'
  if (parts.length === 1) return parts[0]!.slice(0, 2).toUpperCase()
  return (parts[0]![0]! + parts[parts.length - 1]![0]!).toUpperCase()
}
