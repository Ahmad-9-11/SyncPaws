/**
 * Static platform metadata and the default application config.
 *
 * `PLATFORM_META` is the single source of truth for each platform's brand
 * colour, web URL and session partition. Both the concrete adapters (main
 * process) and the renderers import from here, so a brand tweak never has to be
 * made in two places.
 */
import type { AppConfig, PlatformId, PlatformMeta } from './types'
import { PLATFORM_IDS } from './types'

export const PLATFORM_META: Record<PlatformId, PlatformMeta> = {
  whatsapp: {
    id: 'whatsapp',
    displayName: 'WhatsApp',
    webUrl: 'https://web.whatsapp.com/',
    color: '#25D366',
    sessionPartition: 'persist:whatsapp',
    maturity: 'full',
    canDeleteMessages: true,
    canEditMessages: true
  },
  instagram: {
    id: 'instagram',
    displayName: 'Instagram',
    webUrl: 'https://www.instagram.com/direct/inbox/',
    color: '#E1306C',
    sessionPartition: 'persist:instagram',
    maturity: 'full',
    // Instagram DMs let you unsend, but have never let you edit a sent message —
    // so we don't offer Edit there either. Matching the real app includes
    // matching what it refuses to do.
    canDeleteMessages: true,
    canEditMessages: false
  },
  telegram: {
    id: 'telegram',
    displayName: 'Telegram',
    webUrl: 'https://web.telegram.org/a/',
    color: '#229ED9',
    sessionPartition: 'persist:telegram',
    maturity: 'full',
    canDeleteMessages: true,
    canEditMessages: true
  },
  discord: {
    id: 'discord',
    displayName: 'Discord',
    webUrl: 'https://discord.com/channels/@me',
    color: '#5865F2',
    sessionPartition: 'persist:discord',
    maturity: 'stub',
    canDeleteMessages: false,
    canEditMessages: false
  },
  slack: {
    id: 'slack',
    displayName: 'Slack',
    webUrl: 'https://app.slack.com/client',
    color: '#611F69',
    sessionPartition: 'persist:slack',
    maturity: 'stub',
    canDeleteMessages: false,
    canEditMessages: false
  }
}

/** Ordered list of platform metadata for iterating in the UI. */
export const PLATFORM_META_LIST: PlatformMeta[] = PLATFORM_IDS.map((id) => PLATFORM_META[id])

/** Default global show/hide shortcut (Electron accelerator syntax). */
export const DEFAULT_SHORTCUT = 'CommandOrControl+Shift+K'

/** Build a fresh default config. Full adapters are enabled by default; the
 *  stub platforms (Discord, Slack) start disabled until their strategy lands. */
export function createDefaultConfig(): AppConfig {
  return {
    shortcut: DEFAULT_SHORTCUT,
    launchOnStartup: false,
    theme: 'auto',
    focusMode: false,
    mascotEnabled: true,
    mascotPosition: null,
    priorityContacts: [],
    notificationsEnabled: true,
    notificationMode: 'all',
    hiddenContacts: [],
    hideSensitiveContacts: true,
    platforms: {
      whatsapp: { enabled: true },
      instagram: { enabled: true },
      telegram: { enabled: true },
      discord: { enabled: false },
      slack: { enabled: false }
    },
    contactPreferences: {}
  }
}
