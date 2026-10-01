/**
 * Renderer-side platform helpers: thin conveniences over the shared metadata
 * plus small display mappings for connection/presence state. No Electron here.
 */
import type {
  PlatformConnectionState,
  PlatformId,
  PlatformMeta,
  PresenceState
} from '@shared/types'
import { PLATFORM_META, PLATFORM_META_LIST } from '@shared/defaults'

export { PLATFORM_META, PLATFORM_META_LIST }
export type { PlatformId, PlatformMeta }

export function metaFor(id: PlatformId): PlatformMeta {
  return PLATFORM_META[id]
}

/** Short human label for a connection state. */
export function connectionLabel(state: PlatformConnectionState): string {
  switch (state) {
    case 'connected':
      return 'Connected'
    case 'connecting':
      return 'Connecting…'
    case 'degraded':
      return 'Needs attention'
    case 'error':
      return 'Error'
    case 'disconnected':
      return 'Off'
  }
}

/** A status is "actionable now" only when a real, ready session backs it. */
export function isSendable(state: PlatformConnectionState): boolean {
  return state === 'connected'
}

/** Whether a state should surface the "reconnect" affordance. */
export function needsReconnect(state: PlatformConnectionState): boolean {
  return state === 'degraded' || state === 'error'
}

export function presenceLabel(presence: PresenceState): string {
  switch (presence) {
    case 'online':
      return 'Online'
    case 'away':
      return 'Away'
    case 'offline':
      return 'Offline'
    case 'unknown':
      return ''
  }
}

/** Presence dot colour (hex), or null when presence is unknown (dot hidden). */
export function presenceColor(presence: PresenceState): string | null {
  switch (presence) {
    case 'online':
      return '#30d158' // Apple system green
    case 'away':
      return '#ffd60a' // system yellow
    case 'offline':
      return '#8e8e93' // system gray
    case 'unknown':
      return null
  }
}
