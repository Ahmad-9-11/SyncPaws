/**
 * Platform adapter registry — the single place the app learns which platforms
 * exist.
 *
 * Adding a platform is a two-file change: write `src/main/platforms/<id>.ts`
 * (subclass {@link BasePlatformAdapter} or `StubPlatformAdapter`) and add ONE
 * line here. Everything else — the view host, IPC handlers, search, ranking and
 * the UI — iterates this registry and never hard-codes a platform, which is the
 * whole point of the adapter pattern.
 */
import type { PlatformAdapter } from './base-platform'
import type { PlatformId } from '@shared/types'
import { PLATFORM_IDS } from '@shared/types'
import { WhatsAppAdapter } from './whatsapp'
import { InstagramAdapter } from './instagram'
import { TelegramAdapter } from './telegram'
import { DiscordAdapter } from './discord'
import { SlackAdapter } from './slack'

/**
 * Factory per platform. Adapters are constructed lazily so a disabled platform
 * (and its hidden web view) costs nothing until the user turns it on.
 */
type AdapterFactory = () => PlatformAdapter

const REGISTRY: Record<PlatformId, AdapterFactory> = {
  whatsapp: () => new WhatsAppAdapter(),
  instagram: () => new InstagramAdapter(),
  telegram: () => new TelegramAdapter(),
  discord: () => new DiscordAdapter(),
  slack: () => new SlackAdapter()
}

/** Create a single adapter instance for the given platform. */
export function createAdapter(id: PlatformId): PlatformAdapter {
  return REGISTRY[id]()
}

/** Create one adapter per known platform, in canonical display order. */
export function createAllAdapters(): PlatformAdapter[] {
  return PLATFORM_IDS.map((id) => REGISTRY[id]())
}

/** The platform ids the registry knows about, in canonical order. */
export const REGISTERED_PLATFORM_IDS: readonly PlatformId[] = PLATFORM_IDS
