/**
 * Shared AI domain types — the vocabulary of the SyncPaws conversation engine.
 *
 * The organising principle, and the reason this file exists separately from the
 * provider catalogue: **SyncPaws owns the conversation, providers are
 * replaceable.** Nothing here is provider-specific. A `Conversation` does not
 * know what ChatGPT is; it records which provider produced each turn and hands
 * every provider the same neutral {@link ContextPackage}. Converting that
 * package into a provider's own input format is the adapter's job, never the
 * core's.
 *
 * Pure types — no Electron, no Node — consumed by main, preload and renderers.
 */
import type { AiTransportKind, ProviderCapabilities } from './ai-providers'

// ---------------------------------------------------------------------------
// Messages
// ---------------------------------------------------------------------------

export type AiRole = 'user' | 'assistant' | 'system'

/**
 * A file a provider offered alongside one of its replies.
 *
 * SyncPaws never receives the bytes here — only a way to ask for them, resolved
 * on demand while the provider's own page is still holding the file. That keeps a
 * generated document out of the SQLite store and out of every state broadcast.
 */
export interface AiAttachment {
  /** What to save it as. */
  name: string
  /** Lowercase extension without the dot, when known. Chooses the chip's icon. */
  ext?: string | null
  /**
   * How the provider's own page should be asked for the bytes: a URL it can
   * still fetch (`blob:`, `https:`, `data:`), or `sp:control:<n>` — the n-th
   * download control in that turn, which gets clicked because providers that
   * render download as a button only produce the file when it is pressed.
   *
   * Deliberately best-effort across sessions: a `blob:` URL belongs to the page
   * that minted it, so it stops resolving once the provider's view reloads, and
   * asking for it again then fails honestly rather than silently saving nothing.
   */
  url: string
}

/** A single turn in a SyncPaws conversation. */
export interface AiMessage {
  id: string
  conversationId: string
  role: AiRole
  content: string
  /**
   * Which provider produced this turn (`null` for user/system messages). Recorded
   * per message, not per conversation, because one conversation legitimately
   * mixes providers — that is the whole point of the workspace.
   */
  providerId?: string | null
  /** The provider's own model label when it reports one, else `'current'`. */
  modelId?: string | null
  createdAt: number
  /**
   * True when this turn was the first one after a provider switch. Lets the
   * thread draw a handoff marker without re-deriving it from the message list.
   */
  handoffFrom?: string | null
  /** Files this turn offered for download, in the order the provider showed them. */
  attachments?: AiAttachment[] | null
  usage?: { inputTokens: number; outputTokens: number } | null
  metadata?: Record<string, unknown> | null
}

/** A provider-neutral chat turn, as handed to an adapter. */
export interface AiChatMessage {
  role: AiRole
  content: string
  /** Present on assistant turns so an adapter can attribute prior context. */
  providerId?: string | null
}

// ---------------------------------------------------------------------------
// Structured memory
// ---------------------------------------------------------------------------

/** The buckets SyncPaws sorts durable knowledge into. */
export type MemoryCategory =
  | 'userFacts'
  | 'projectContext'
  | 'importantDecisions'
  | 'preferences'
  | 'goals'
  | 'unresolvedTasks'

/**
 * One remembered thing. Individually addressable so the memory UI can show and
 * delete single entries — memory the user cannot inspect or correct is not
 * something we are willing to ship.
 */
export interface MemoryEntry {
  id: string
  text: string
  createdAt: number
  /** Which provider's turn the entry was distilled from, when known. */
  sourceProviderId?: string | null
}

/** A compressed representation of a stretch of older conversation history. */
export interface MemorySummary {
  id: string
  text: string
  createdAt: number
  /** How many raw messages this summary stands in for. */
  messageCount: number
}

/**
 * Everything SyncPaws remembers about one conversation, structured rather than
 * stored as one ever-growing transcript.
 */
export interface ConversationMemory {
  userFacts: MemoryEntry[]
  projectContext: MemoryEntry[]
  importantDecisions: MemoryEntry[]
  preferences: MemoryEntry[]
  goals: MemoryEntry[]
  unresolvedTasks: MemoryEntry[]
  summaries: MemorySummary[]
  /** What the user is trying to accomplish right now, in one line. */
  currentTask?: string | null
}

/** An empty, fully-populated memory record. */
export function emptyConversationMemory(): ConversationMemory {
  return {
    userFacts: [],
    projectContext: [],
    importantDecisions: [],
    preferences: [],
    goals: [],
    unresolvedTasks: [],
    summaries: [],
    currentTask: null
  }
}

/**
 * Long-term memory that outlives any single conversation — the facts and
 * preferences the user expects SyncPaws to still know in a brand new chat.
 */
export interface GlobalMemoryEntry extends MemoryEntry {
  category: MemoryCategory
  /** Which conversation the entry was learned in, for provenance in the UI. */
  learnedInConversationId?: string | null
}

/** The categories memory is presented in, with their user-facing labels. */
export const MEMORY_CATEGORY_LABELS: Record<MemoryCategory, string> = {
  userFacts: 'User Facts',
  projectContext: 'Project Context',
  importantDecisions: 'Important Decisions',
  preferences: 'Preferences',
  goals: 'Goals',
  unresolvedTasks: 'Unresolved Tasks'
}

export const MEMORY_CATEGORIES = Object.keys(MEMORY_CATEGORY_LABELS) as MemoryCategory[]

// ---------------------------------------------------------------------------
// Conversations
// ---------------------------------------------------------------------------

/**
 * The provider-side conversation a SyncPaws conversation is currently mapped to.
 *
 * Web-session providers keep their own thread on their own website; remembering
 * its id lets SyncPaws resume that thread instead of opening a fresh one on
 * every message. The SyncPaws conversation stays authoritative either way.
 */
export interface ProviderSessionLink {
  providerId: string
  /** The provider's own conversation id/URL fragment, when it exposes one. */
  externalConversationId?: string | null
  lastUsedAt: number
  /** How many turns this provider has contributed to the conversation. */
  messageCount: number
}

/** A SyncPaws conversation: the durable identity the user actually owns. */
export interface AiConversation {
  id: string
  title: string
  createdAt: number
  updatedAt: number
  /** User-authored standing instructions for this conversation. */
  systemInstructions?: string | null
  /** The provider currently powering the conversation. */
  activeProviderId?: string | null
  /** The active provider's model, when the provider exposes model selection. */
  activeModelId?: string | null
  /** Every provider that has contributed at least one turn, in first-use order. */
  participants: string[]
  memory: ConversationMemory
  providerSessions: ProviderSessionLink[]
  /** Optional backward-compatibility convenience projection of memory.summaries[0].text */
  summary?: string | null
  /** Optional backward-compatibility convenience projection of memory.importantDecisions */
  decisions?: string[]
}

/** Conversation plus the counters the sidebar needs, without loading messages. */
export interface AiConversationSummary extends AiConversation {
  messageCount: number
  lastProviderId?: string | null
  lastModelId?: string | null
  lastMessageSnippet?: string | null
}

/** A conversation with its full message history. */
export interface AiConversationDetail extends AiConversation {
  messages: AiMessage[]
}

// ---------------------------------------------------------------------------
// Context handoff
// ---------------------------------------------------------------------------

/**
 * The neutral hand-over package built when a provider takes over a conversation.
 *
 * Adapters receive this and render it into whatever their transport wants — a
 * system prompt for an API, a preamble message for a web session. The core
 * format stays provider-agnostic so adding a provider never means reshaping
 * memory.
 */
export interface ContextPackage {
  conversationId: string
  conversationTitle: string
  /** Which provider this package was built for. */
  targetProviderId: string
  /** The provider that spoke last, when it differs from the target. */
  previousProviderId?: string | null
  /** True when this is the target provider's first turn in the conversation. */
  isHandoff: boolean
  /** Standing instructions the user set on the conversation. */
  systemInstructions?: string | null
  currentObjective?: string | null
  currentTask?: string | null
  importantDecisions: string[]
  longTermMemory: string[]
  projectContext: string[]
  preferences: string[]
  goals: string[]
  unresolvedQuestions: string[]
  summaries: string[]
  /** The recent raw turns that survived the token budget, oldest first. */
  recentMessages: AiChatMessage[]
  /** The message the user is sending right now. */
  userMessage: string
  /** Rough token cost of the assembled package, for diagnostics. */
  estimatedTokens: number
}

// ---------------------------------------------------------------------------
// Provider sessions & status
// ---------------------------------------------------------------------------

/**
 * Health of a provider connection.
 *
 * `expired` is deliberately distinct from `disconnected`: the user was logged in
 * and can get back with one click, which is a very different message from "you
 * have never connected this".
 */
export type AiSessionState =
  | 'disconnected'
  | 'connecting'
  | 'connected'
  | 'expired'
  | 'unavailable'
  | 'error'

/** Normalised provider failure codes. The UI translates these, never raw errors. */
export type AiProviderErrorCode =
  | 'SESSION_EXPIRED'
  | 'NOT_AUTHENTICATED'
  | 'RATE_LIMITED'
  | 'PROVIDER_UNAVAILABLE'
  | 'NETWORK_ERROR'
  | 'PROVIDER_CHANGED'
  | 'UNSUPPORTED_FEATURE'
  | 'UNKNOWN_ERROR'

/** A provider failure, safe to send to the renderer (never carries session data). */
export interface AiProviderErrorInfo {
  code: AiProviderErrorCode
  providerId: string
  /** A sentence the UI can show as-is. */
  message: string
  /** True when retrying the same request could plausibly succeed. */
  retryable: boolean
  /** True when the fix is for the user to reconnect this provider. */
  needsReconnect: boolean
}

/**
 * Runtime status of one provider, as shown in the connections manager.
 *
 * Note what is absent: no cookies, no tokens, no session payload of any kind.
 * The renderer is told *whether* a session works, never what it contains.
 */
export interface AiProviderStatus {
  providerId: string
  displayName: string
  shortName: string
  color: string
  transport: AiTransportKind
  state: AiSessionState
  /** Convenience mirror of `state === 'connected'`. */
  connected: boolean
  capabilities: ProviderCapabilities
  /** Epoch ms the session was last confirmed working. */
  lastVerifiedAt?: number
  /** Epoch ms of the first successful connection. */
  connectedAt?: number
  /** Last normalised failure, kept so the UI can offer the right recovery. */
  lastError?: AiProviderErrorInfo | null
  /** Models the provider offers, when it supports model selection. */
  models: AiModelOption[]
  /** The adapter version in force (bundled or updated). */
  adapterVersion: string
  /** True when a newer, compatible integration is available to install. */
  updateAvailable: boolean
  /** True when the adapter's own probes suggest the provider's UI changed. */
  integrationOutdated: boolean
  /** For API providers: whether a key is stored. */
  hasStoredKey?: boolean
}

/** One selectable model within a provider. */
export interface AiModelOption {
  modelId: string
  displayName: string
  /** Provider-reported context window when known, else the provider default. */
  approxContextWindow?: number
}

/** Backward-compatibility alias for AiModelOption */
export type ModelInfo = AiModelOption

// ---------------------------------------------------------------------------
// Legacy API-key migration
// ---------------------------------------------------------------------------

/**
 * What SyncPaws found when it looked for the previous release's API keys.
 *
 * Surfaced verbatim in settings: the user is told exactly what happened to their
 * keys and given both choices (keep as an optional transport, or remove), rather
 * than having credentials silently deleted or silently retained.
 */
export interface LegacyCredentialNotice {
  /** Canonical provider ids that still have a stored key. */
  providerIds: string[]
  /** True once the user has acknowledged the notice. */
  acknowledged: boolean
  /** Epoch ms the migration ran. */
  migratedAt: number
}

// ---------------------------------------------------------------------------
// Integration (adapter) updates
// ---------------------------------------------------------------------------

/** Where a provider's DOM knowledge currently comes from. */
export type IntegrationSource = 'bundled' | 'updated' | 'rolled-back'

/** The state of one provider's integration definition. */
export interface IntegrationStatus {
  providerId: string
  /** Version in force right now. */
  version: string
  source: IntegrationSource
  /** Version available from the update channel, when newer than `version`. */
  availableVersion?: string | null
  /** Epoch ms of the last successful update check, or `undefined` if never. */
  lastCheckedAt?: number
  /** Why the last check or install failed, if it did. */
  lastError?: string | null
}
