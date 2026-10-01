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
    maturity: 'full'
  },
  instagram: {
    id: 'instagram',
    displayName: 'Instagram',
    webUrl: 'https://www.instagram.com/direct/inbox/',
    color: '#E1306C',
    sessionPartition: 'persist:instagram',
    maturity: 'full'
  },
  telegram: {
    id: 'telegram',
    displayName: 'Telegram',
    webUrl: 'https://web.telegram.org/a/',
    color: '#229ED9',
    sessionPartition: 'persist:telegram',
    maturity: 'full'
  },
  discord: {
    id: 'discord',
    displayName: 'Discord',
    webUrl: 'https://discord.com/channels/@me',
    color: '#5865F2',
    sessionPartition: 'persist:discord',
    maturity: 'stub'
  },
  slack: {
    id: 'slack',
    displayName: 'Slack',
    webUrl: 'https://app.slack.com/client',
    color: '#611F69',
    sessionPartition: 'persist:slack',
    maturity: 'stub'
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
    recentContactsLimit: 8,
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
