/**
 * Shared domain types — the vocabulary spoken by the main process, the preload
 * bridges and every renderer. This file must remain free of any Electron or
 * Node import so it can be consumed by pure unit tests and by browser code
 * alike.
 */

// ---------------------------------------------------------------------------
// Platforms
// ---------------------------------------------------------------------------

/** Stable identifiers for every messaging platform SyncPaws can talk to. */
export type PlatformId = 'instagram' | 'whatsapp' | 'telegram' | 'discord' | 'slack'

/** All known platform ids, in canonical display order. */
export const PLATFORM_IDS: readonly PlatformId[] = [
  'whatsapp',
  'instagram',
  'telegram',
  'discord',
  'slack'
] as const

/**
 * How complete an adapter's implementation is. `full` adapters drive real DOM
 * search + send; `stub` adapters expose the interface but intentionally defer
 * their search/send strategy (Discord, Slack) — the popup renders them as
 * "coming soon" rather than broken.
 */
export type AdapterMaturity = 'full' | 'stub'

/** Static, compile-time metadata about a platform. Safe to send to renderers. */
export interface PlatformMeta {
  id: PlatformId
  displayName: string
  /** The web app URL loaded inside the platform's isolated view. */
  webUrl: string
  /** Brand colour used for badges/accents in the UI (hex). */
  color: string
  /** Electron partition string, e.g. `persist:whatsapp`. */
  sessionPartition: string
  maturity: AdapterMaturity
  /**
   * Whether this platform's adapter can drive its own delete UI. False means the
   * popup draws no delete affordance at all — a menu that cannot act is worse
   * than no menu. See `BasePlatformAdapter.deleteMessage`.
   */
  canDeleteMessages: boolean
  /** Whether this platform's adapter can drive its own edit UI. */
  canEditMessages: boolean
}

/** Login / health of a platform session at runtime. */
export type PlatformConnectionState =
  | 'disconnected' // no session / logged out
  | 'connecting' // view is loading / awaiting login
  | 'connected' // logged in and ready
  | 'degraded' // logged in but selectors failing (graceful-degradation hint)
  | 'error' // failed to initialise

/** Runtime status of a platform, streamed to the UI. */
export interface PlatformRuntimeStatus {
  id: PlatformId
  connection: PlatformConnectionState
  /** True when the user has explicitly enabled this platform in settings. */
  enabled: boolean
  /** Human-readable hint surfaced on `degraded`/`error` (e.g. "tap to reconnect"). */
  message?: string
  /** Epoch ms of the last successful search/interaction, for diagnostics. */
  lastActiveAt?: number
}

// ---------------------------------------------------------------------------
// Chat messages & Mini-Chat
// ---------------------------------------------------------------------------

/** Kind of message content for rich rendering (text, audio/vn, image, sticker, etc.). */
export type MessageKind = 'text' | 'image' | 'voice' | 'video' | 'sticker' | 'document' | 'audio'

/** Quoted/replied-to message preview attached to a chat bubble. */
export interface QuotedMessage {
  id?: string
  senderName?: string
  text: string
  isOutgoing?: boolean
  mediaType?: MessageKind
}

/** Emoji reaction attached to a message. */
export interface MessageReaction {
  emoji: string
  count?: number
  isMine?: boolean
}

/** A single chat message in a conversation thread. */
export interface ChatMessage {
  id: string
  text: string
  /** True when sent by the current user, false when received from the contact. */
  isOutgoing: boolean
  /** Kind of message for specialized presentation (voice note, image, sticker). */
  type?: MessageKind
  /** Epoch ms when known. Left undefined when the platform did not report a real time. */
  timestamp?: number
  /** Formatted time string extracted directly from the platform (e.g. "3:36 PM"). */
  timeString?: string
  /**
   * Authoritative top-to-bottom position as reported by the platform DOM.
   * This — not `timestamp` — defines render order; scraped times are often absent.
   */
  order?: number
  /** Name of the sender when reported by the platform. */
  senderName?: string
  /** Image or media thumbnail URL if attached. */
  mediaUrl?: string
  /** Quoted/replied-to parent message. */
  replyTo?: QuotedMessage
  /** Duration string for voice notes (e.g. "0:14", "1:02"). */
  audioDuration?: string
  /** Waveform audio bar height samples (0..1) for rendering the voice note visualizer. */
  audioWaveform?: number[]
  /** Reactions attached to this bubble. */
  reactions?: MessageReaction[]
  /** Delivery status for optimistic sending & read receipts in the UI. */
  status?: 'sending' | 'sent' | 'delivered' | 'read' | 'failed'
  /**
   * True once the message has been rewritten. Set from the platform's own edited
   * marker when it reports one, or locally right after a successful edit, so the
   * "edited" label is part of the message rather than a transient UI state.
   */
  edited?: boolean
  /** True when the sender is currently actively typing in this thread. */
  isTyping?: boolean
}

/** A full conversation thread with a contact. */
export interface ChatThread {
  platformId: PlatformId
  chatId: string
  name: string
  username?: string
  avatarUrl?: string
  isTyping?: boolean
  messages: ChatMessage[]
}

// ---------------------------------------------------------------------------
// Search & contacts
// ---------------------------------------------------------------------------

/** Presence, where a platform exposes it. `unknown` = platform gave us nothing. */
export type PresenceState = 'online' | 'away' | 'offline' | 'unknown'

/**
 * A single searchable/among-recent conversation surfaced by an adapter.
 *
 * `id` is scoped to the platform (the adapter alone knows how to interpret it).
 * The composite `resultKey` (platform + id) is what the renderer uses as a
 * stable React key and selection token.
 */
export interface SearchResult {
  platformId: PlatformId
  /** Platform-scoped chat/contact identifier used by `openChat`/`sendClipboardContent`. */
  chatId: string
  /** Display name as the platform shows it. */
  name: string
  /**
   * The platform's own handle for this contact when it has one (`nomiherex00`,
   * a phone number, a Telegram @name). Searched alongside the display name, so
   * "find them by username" works even when the display name looks nothing
   * like it.
   */
  username?: string
  /** Optional secondary line (handle, phone, "you:" preview snippet, etc.). */
  subtitle?: string
  /** Avatar as a data URL or remote URL the renderer may display. */
  avatarUrl?: string
  presence: PresenceState
  /**
   * Recency signal used for cross-platform ranking. Epoch ms of the last
   * activity in this chat, when the platform exposes it; otherwise undefined.
   */
  lastActivityAt?: number
  /**
   * 0..1 relevance of this result to the query as judged by the adapter's own
   * matcher (or SyncPaws' fuzzy matcher for name matches). Higher = better.
   */
  matchScore: number
  /** True when the match came from message content rather than the name. */
  matchedInMessage?: boolean
  /**
   * True when the *platform's own* search returned this row for the query.
   * Ranking must never discard these: WhatsApp knows "Basitt" means "Basit"
   * even though no local string metric does, and its answer is authoritative.
   */
  matchedByPlatform?: boolean
  /** True if this is an unread conversation (used as a minor ranking boost). */
  unread?: boolean
}

/**
 * A page of the cross-platform contact index.
 *
 * The contact list is far too long to ship whole — a real account can hold
 * thousands of chats — so it is paged rather than truncated. `nextOffset` is
 * `null` once the end is reached, which is the UI's signal to stop asking: an
 * empty page and an exhausted list are different states, and a scroll handler
 * needs to tell them apart.
 */
export interface ContactPage {
  items: SearchResult[]
  /** Where this page started, echoed back so a late response can be ignored. */
  offset: number
  /** Total contacts in the index, after hidden contacts are removed. */
  total: number
  /** Offset to request next, or `null` when the list is exhausted. */
  nextOffset: number | null
}

/**
 * A de-duplicated person merged across platforms for the "recent contacts"
 * view. Groups the same human's chats on different platforms by matching
 * display name / alias.
 */
export interface MergedContact {
  /** Normalised identity key (lowercased, alias-folded display name). */
  identityKey: string
  displayName: string
  avatarUrl?: string
  /** One entry per platform this person is reachable on. */
  reachableOn: SearchResult[]
  /** The platform to surface first (learned preference, else most-recent). */
  preferredPlatform: PlatformId
  /** Best (most recent) activity timestamp across platforms. */
  lastActivityAt?: number
}

// ---------------------------------------------------------------------------
// Clipboard & sending
// ---------------------------------------------------------------------------

/** An image currently sitting on the OS clipboard, ready to be sent. */
export interface ClipboardImage {
  /** PNG data URL for preview + injection into a platform composer. */
  dataUrl: string
  width: number
  height: number
  /** Approximate byte size of the PNG, for the UI. */
  byteLength: number
}

/** A single recipient chosen in the popup for a fan-out send. */
export interface SendTarget {
  platformId: PlatformId
  chatId: string
  /** Carried through only so history/UX can show who was messaged. */
  name: string
}

/** Outcome of attempting to send to one target. */
export interface SendResult {
  target: SendTarget
  ok: boolean
  error?: string
}

// ---------------------------------------------------------------------------
// History (local-only, never message content)
// ---------------------------------------------------------------------------

/**
 * A local audit entry. Deliberately records only *that* something was sent —
 * contact, platform, timestamp — never the content itself.
 */
export interface SendHistoryEntry {
  id: string
  platformId: PlatformId
  contactName: string
  /** What was sent — a text message, image, voice note, video or other file. */
  kind: 'image' | 'text' | 'voice' | 'video' | 'file'
  timestamp: number
}

/**
 * A file the user picked to send as an attachment.
 *
 * The bytes travel as a data URL and the name as a plain basename — the only
 * shape the renderer is ever allowed to hold. It has no filesystem access and
 * cannot name a path; the file chooser runs in the main process, which reads the
 * bytes and hands back this. Adapters rebuild a real `File` from it inside the
 * platform's own page, so a file chosen for a DM is never written to disk.
 */
export interface OutgoingMedia {
  /** Basename only, reduced to a safe filename before it leaves the main process. */
  name: string
  /** MIME type, e.g. `image/png`, `video/mp4`. */
  mime: string
  /** base64 data URL carrying the bytes. */
  dataUrl: string
  /**
   * How the platform should be handed the file. Decides *how* it is attached,
   * not how it is treated: images go in as a paste (what a real Ctrl+V does, and
   * the only mechanism that can't land in a sticker picker), while video and
   * documents have no clipboard form and must be dropped.
   */
  kind: 'image' | 'video' | 'document'
  byteLength: number
}

/**
 * Largest attachment SyncPaws will carry, in bytes.
 *
 * The bytes ride to the platform as a base64 data URL, so this is also a bound
 * on the string that crosses IPC and sits in the renderer's memory: base64 costs
 * about a third more than the file, and the IPC payload is a structured clone of
 * the whole thing. 25 MB comfortably covers a screenshot, a photo and a short
 * video clip, and refuses the case this path is bad at — a file large enough that
 * carrying it in memory would stall the app. The picker says so plainly rather
 * than truncating.
 */
export const MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024

// ---------------------------------------------------------------------------
// Config / settings
// ---------------------------------------------------------------------------

export type ThemePreference = 'auto' | 'light' | 'dark'

/** Per-platform user preferences persisted in the config store. */
export interface PlatformConfig {
  enabled: boolean
}

/** Learned "who do I usually message on which platform" preference. */
export type ContactPlatformPreferences = Record<string, PlatformId>

/** The full persisted application config. Serialisable, no functions. */
export interface AppConfig {
  /** Global show/hide accelerator, Electron syntax. */
  shortcut: string
  launchOnStartup: boolean
  theme: ThemePreference
  /** Manual do-not-disturb: while on, the popup is suppressed entirely. Toggled
   *  from the tray menu or Settings. */
  focusMode: boolean
  /** Show the floating animated mascot widget. */
  mascotEnabled: boolean
  /** Stored coordinates of the floating mascot widget. Null = default corner. */
  mascotPosition?: { x: number; y: number } | null
  /** Priority contacts that trigger live desktop notifications on incoming messages. */
  priorityContacts?: string[]
  /** Whether desktop notifications for priority contacts are active. */
  notificationsEnabled?: boolean
  /** 3-way notification mode: all incoming messages, priority contacts only, or completely off. */
  notificationMode?: 'all' | 'priority' | 'off'
  /** Sensitive contacts to hide from search results and recent lists (e.g. for screen recording / privacy). */
  hiddenContacts?: string[]
  /** Toggle whether hidden contacts filtering is actively enabled. */
  hideSensitiveContacts?: boolean
  platforms: Record<PlatformId, PlatformConfig>
  /** identityKey → preferred platform, learned over time. */
  contactPreferences: ContactPlatformPreferences
}

// ---------------------------------------------------------------------------
// Mascot
// ---------------------------------------------------------------------------

/** Face direction buckets driven by cursor tracking. */
export type MascotDirection = 'center' | 'left' | 'right' | 'up' | 'down'

/** Top-level mascot states (the blinking sub-state layers on top of these). */
export type MascotStatus = 'idle' | 'tracking' | 'clicked'

/** Geometry pushed from main (which owns the screen API) to the mascot renderer. */
export interface MascotCursorSample {
  /** Global cursor position in screen coordinates. */
  cursor: { x: number; y: number }
  /** Centre of the mascot window in the same screen coordinate space. */
  center: { x: number; y: number }
}

// ---------------------------------------------------------------------------
// Theme resolution (main → renderers)
// ---------------------------------------------------------------------------

/** The concrete light/dark value after resolving `auto` against the OS. */
export type ResolvedTheme = 'light' | 'dark'

// ---------------------------------------------------------------------------
// AI Conversation Engine
// ---------------------------------------------------------------------------
//
// The AI vocabulary lives in two dedicated modules and is re-exported here so
// `@shared/types` remains the single import site for domain types:
//   - `./ai-providers` — which providers exist, how they are reached, capabilities.
//   - `./ai-types`     — conversations, structured memory, context handoff, status.

export * from './ai-providers'
export * from './ai-types'
