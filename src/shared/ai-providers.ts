/**
 * The provider *catalogue* — the one place SyncPaws describes which AI providers
 * exist, how they are reached, and how they should look.
 *
 * Deliberately free of behaviour: a descriptor says "Claude is a web-session
 * provider whose session lives in `persist:ai-claude`", never *how* to drive
 * claude.ai. That logic belongs to the provider adapter in
 * `src/main/ai/providers/<id>/`, so a change to a provider's website is a
 * one-directory fix.
 *
 * Pure types + data — no Electron, no Node — so the main process, both preload
 * bridges and every renderer import the same definition.
 */

// ---------------------------------------------------------------------------
// Transports
// ---------------------------------------------------------------------------

/**
 * How SyncPaws reaches a provider's intelligence.
 *
 * `web-session` — the user's own logged-in browser session, running locally on
 *   their machine inside an isolated Electron partition. The default: no API key,
 *   no SyncPaws server, nothing leaves the device except the provider's own
 *   traffic to the provider.
 * `api` — a provider REST API driven by a user-supplied key. Kept as an entirely
 *   optional transport (see `main/ai/migration.ts`) so existing key holders lose
 *   nothing, but nothing in SyncPaws depends on it.
 */
export type AiTransportKind = 'web-session' | 'api'

// ---------------------------------------------------------------------------
// Provider identity
// ---------------------------------------------------------------------------

/** Providers reached through the user's own authenticated web session. */
export const WEB_SESSION_PROVIDER_IDS = ['chatgpt', 'claude', 'gemini'] as const

/** Providers reached through a REST API with a user-supplied key (optional). */
export const API_PROVIDER_IDS = ['openai', 'anthropic', 'google', 'openrouter'] as const

export type WebSessionProviderId = (typeof WEB_SESSION_PROVIDER_IDS)[number]
export type ApiProviderId = (typeof API_PROVIDER_IDS)[number]

/**
 * Any provider id. Widened to `string` at the boundaries on purpose — adapters
 * can be added without touching core types, and old conversations may reference
 * provider ids that no longer ship.
 */
export type AiProviderId = WebSessionProviderId | ApiProviderId

/** Every provider id SyncPaws ships, web sessions first (the default path). */
export const AI_PROVIDER_IDS: readonly AiProviderId[] = [
  ...WEB_SESSION_PROVIDER_IDS,
  ...API_PROVIDER_IDS
] as const

/** True for the provider ids whose transport is the user's own web session. */
export function isWebSessionProviderId(providerId: string): providerId is WebSessionProviderId {
  return (WEB_SESSION_PROVIDER_IDS as readonly string[]).includes(providerId)
}

// ---------------------------------------------------------------------------
// Capabilities — the UI adapts to these, it never branches on provider id
// ---------------------------------------------------------------------------

/**
 * What a provider can actually do. Not every provider behaves identically, and
 * the UI must reflect that rather than offering buttons that silently fail.
 */
export interface ProviderCapabilities {
  supportsStreaming: boolean
  supportsFileUpload: boolean
  supportsImages: boolean
  supportsLongContext: boolean
  supportsConversationHistory: boolean
  supportsAttachments: boolean
  supportsModelSelection: boolean
  supportsRegeneration: boolean
  supportsStopGeneration: boolean
  /** Rough usable context size in tokens — drives context budgeting, not UI. */
  approxContextWindow: number
}

/** A conservative capability set: every optional feature off, streaming on. */
export const BASE_CAPABILITIES: ProviderCapabilities = {
  supportsStreaming: true,
  supportsFileUpload: false,
  supportsImages: false,
  supportsLongContext: false,
  supportsConversationHistory: true,
  supportsAttachments: false,
  supportsModelSelection: false,
  supportsRegeneration: false,
  supportsStopGeneration: false,
  approxContextWindow: 32_000
}

/** The boolean capability flags, i.e. everything the UI renders as a chip. */
export type ProviderCapabilityFlag = keyof Omit<ProviderCapabilities, 'approxContextWindow'>

/** Human labels for the capability flags, for the capability chips in the UI. */
export const CAPABILITY_LABELS: Record<ProviderCapabilityFlag, string> = {
  supportsStreaming: 'Streaming',
  supportsFileUpload: 'File upload',
  supportsImages: 'Images',
  supportsLongContext: 'Long context',
  supportsConversationHistory: 'History',
  supportsAttachments: 'Attachments',
  supportsModelSelection: 'Model choice',
  supportsRegeneration: 'Regenerate',
  supportsStopGeneration: 'Stop'
}

/** The capability flags, in the order the UI shows them. */
export const CAPABILITY_FLAGS = Object.keys(CAPABILITY_LABELS) as ProviderCapabilityFlag[]

// ---------------------------------------------------------------------------
// Presentation
// ---------------------------------------------------------------------------

/** How a provider is named and coloured. One source of truth for every surface. */
export interface ProviderPresentation {
  /** Full name shown in settings and menus, e.g. "ChatGPT". */
  displayName: string
  /** Terse name shown on message badges, e.g. "GPT". */
  shortName: string
  /** Brand accent, used for the status dot and provider badges. */
  color: string
}

const PRESENTATION: Record<string, ProviderPresentation> = {
  chatgpt: { displayName: 'ChatGPT', shortName: 'ChatGPT', color: '#10a37f' },
  claude: { displayName: 'Claude', shortName: 'Claude', color: '#d97706' },
  gemini: { displayName: 'Gemini', shortName: 'Gemini', color: '#1a73e8' },
  openai: { displayName: 'OpenAI API', shortName: 'GPT', color: '#10a37f' },
  anthropic: { displayName: 'Anthropic API', shortName: 'Claude', color: '#d97706' },
  google: { displayName: 'Google AI API', shortName: 'Gemini', color: '#1a73e8' },
  openrouter: { displayName: 'OpenRouter', shortName: 'OpenRouter', color: '#8b5cf6' }
}

/**
 * Provider ids written by earlier SyncPaws versions, mapped to what they mean
 * now. Old messages keep rendering with the right name and colour instead of
 * degrading to a raw id — history itself is never rewritten to achieve that.
 */
const LEGACY_ID_ALIASES: Record<string, AiProviderId> = {
  openai_api: 'openai',
  anthropic_api: 'anthropic',
  'google-gemini': 'gemini'
}

/** Resolve a possibly-legacy or unknown provider id to its canonical id. */
export function canonicalProviderId(providerId: string): string {
  const trimmed = providerId?.trim() ?? ''
  return LEGACY_ID_ALIASES[trimmed] ?? trimmed
}

/** Name + colour for any provider id, including ones that no longer ship. */
export function providerPresentation(providerId: string | null | undefined): ProviderPresentation {
  if (!providerId) return { displayName: 'SyncPaws', shortName: 'AI', color: '#6366f1' }
  const id = canonicalProviderId(providerId)
  return (
    PRESENTATION[id] ?? {
      displayName: id.charAt(0).toUpperCase() + id.slice(1),
      shortName: id.toUpperCase(),
      color: '#6366f1'
    }
  )
}

// ---------------------------------------------------------------------------
// Descriptors
// ---------------------------------------------------------------------------

/**
 * Everything the app needs to know about a provider *without* loading its
 * adapter: enough to render the connections list and the switcher while offline.
 */
export interface AiProviderDescriptor extends ProviderPresentation {
  id: string
  transport: AiTransportKind
  /** Web-session providers only: the page the user logs into. */
  webUrl?: string
  /** Web-session providers only: the isolated Electron session partition. */
  sessionPartition?: string
  /** API providers only: where the user obtains a key. */
  apiKeysUrl?: string
  /** API providers only: the shape of the key, for the input placeholder. */
  apiKeyPlaceholder?: string
  capabilities: ProviderCapabilities
  /** Adapter version, bumped when a provider's web interface handling changes. */
  adapterVersion: string
}

/** Session partition for a web-session provider. One partition per provider. */
export function aiSessionPartition(providerId: string): string {
  return `persist:ai-${providerId}`
}

// ---------------------------------------------------------------------------
// API-key help (settings UI only)
// ---------------------------------------------------------------------------

/**
 * Where to get a key and what it looks like, for the optional API transports.
 *
 * Presentation data for the one screen that offers key entry. It exists so the
 * settings UI needs no provider branching of its own — and it deliberately
 * contains no keys, only public documentation links.
 */
export interface ApiKeyHelp {
  keysUrl: string
  placeholder: string
}

export const API_KEY_HELP: Record<ApiProviderId, ApiKeyHelp> = {
  openai: { keysUrl: 'https://platform.openai.com/api-keys', placeholder: 'sk-…' },
  anthropic: { keysUrl: 'https://console.anthropic.com/settings/keys', placeholder: 'sk-ant-…' },
  google: { keysUrl: 'https://aistudio.google.com/app/apikey', placeholder: 'AIza…' },
  openrouter: { keysUrl: 'https://openrouter.ai/keys', placeholder: 'sk-or-…' }
}

