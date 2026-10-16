/**
 * The renderer-facing API surface — the ergonomic, fully-typed shape that the
 * preload bridges expose on `window` and that every React app programs against.
 *
 * Where {@link './ipc-channels'} is the low-level wire contract (channel strings
 * + request/response maps), this file is the *friendly* projection of it: named
 * methods (`search(query)`, `getConfig()`) and `on<Event>(cb)` subscription
 * helpers that return an {@link Unsubscribe}. Keeping it in `@shared` means the
 * preload implementation and the renderer consumers derive from one definition,
 * so the two can never drift.
 *
 * Pure types only — no Electron/Node imports — so it type-checks under both the
 * node (preload) and web (renderer) tsconfigs.
 */
import type {
  AppConfig,
  ChatMessage,
  ClipboardImage,
  ContactPage,
  MascotCursorSample,
  OutgoingMedia,
  PlatformId,
  PlatformMeta,
  PlatformRuntimeStatus,
  ResolvedTheme,
  SearchResult,
  SendHistoryEntry,
  SendResult,
  SendTarget,
  AiConversation,
  AiConversationSummary,
  AiProviderStatus,
  ConversationMemory,
  IntegrationStatus,
  MemoryCategory
} from './types'
import type {
  ClipboardArmedEvent,
  ContactsChangedEvent,
  DeleteMessageRequest,
  EditMessageRequest,
  GetChatMessagesRequest,
  ListContactsRequest,
  MessageActionResult,
  PickMediaResponse,
  SearchResultsLiveEvent,
  SendTypingRequest,
  OpenChatRequest,
  PlayVoiceNoteRequest,
  Unsubscribe,
  AiCreateConversationRequest,
  AiSendMessageRequest,
  AiConnectProviderRequest,
  AiConnectProviderResponse,
  AiFileDownloadRequest,
  AiFileDownloadResponse,
  AiConversationDetail,
  AiMessageStreamEvent,
  AiMessageDoneEvent,
  AiMessageErrorEvent
} from './ipc-channels'

export type { Unsubscribe } from './ipc-channels'

/**
 * Dedicated API surface for the AI Multi-Provider Workspace.
 */
export interface AiApi {
  listConversations(): Promise<AiConversationSummary[]>
  createConversation(req?: AiCreateConversationRequest): Promise<AiConversation>
  getConversation(conversationId: string): Promise<AiConversationDetail | null>
  deleteConversation(conversationId: string): Promise<void>
  connectProvider(req: AiConnectProviderRequest): Promise<AiConnectProviderResponse>
  disconnectProvider(providerId: string): Promise<void>
  listProviders(): Promise<AiProviderStatus[]>
  revealLogin(providerId: string, options?: { externalBrowser?: boolean }): Promise<void>
  clearSessionData(providerId: string): Promise<void>
  checkUpdates(): Promise<IntegrationStatus[]>
  applyUpdate(providerId: string): Promise<boolean>
  getMemory(conversationId: string): Promise<ConversationMemory | null>
  clearConversationMemory(conversationId: string): Promise<void>
  clearAllMemory(): Promise<void>
  deleteMemoryEntry(conversationId: string, category: MemoryCategory, entryId: string): Promise<void>
  sendMessage(req: AiSendMessageRequest): Promise<{ ok: boolean; requestId: string }>
  /**
   * Save a file an AI reply offered, from the attachment handle it carried.
   *
   * Resolves with where it landed, or with a reason it did not — never with a
   * bare success, so the UI always has something true to tell the user.
   */
  downloadFile(req: AiFileDownloadRequest): Promise<AiFileDownloadResponse>

  onMessageStream(cb: (event: AiMessageStreamEvent) => void): Unsubscribe
  onMessageDone(cb: (event: AiMessageDoneEvent) => void): Unsubscribe
  onMessageError(cb: (event: AiMessageErrorEvent) => void): Unsubscribe
  onProvidersChanged(cb: (providers: AiProviderStatus[]) => void): Unsubscribe
  onOpenAiWorkspace(cb: (event: { providerId: string }) => void): Unsubscribe
}

/**
 * The complete SyncPaws bridge, exposed to the popup and settings renderers as
 * `window.syncpaws`. Every method is a thin, typed wrapper over an `invoke`
 * channel; every `on*` method subscribes to a push channel and hands back an
 * unsubscribe function to call on unmount.
 */
export interface SyncPawsApi {
  // --- AI Workspace --------------------------------------------------------
  ai: AiApi

  // --- search & contacts ---------------------------------------------------
  /** Fuzzy/nickname search across all enabled platforms. Empty query ⇒ recents. */
  search(query: string): Promise<SearchResult[]>
  /** The most-recent, cross-platform-merged contacts for the idle popup view. */
  recentContacts(limit: number): Promise<SearchResult[]>
  /**
   * One page of the full cross-platform contact index — every chat the user has
   * on every connected platform, merged into people and ordered most-recent
   * first. This is what backs the scrollable contact list.
   *
   * Resolves with whatever the index holds *now* and keeps building in the
   * background, so a cold start shows a partial list immediately and fills in via
   * {@link onContactsChanged} rather than blocking on a full walk.
   */
  listContacts(req: ListContactsRequest): Promise<ContactPage>
  /** Fetch recent messages from a conversation thread for the Mini-Chat view. */
  getChatMessages(req: GetChatMessagesRequest): Promise<ChatMessage[]>
  /** Dispatch typing indicator to the platform composer. */
  sendTyping(req: SendTypingRequest): Promise<void>
  /** Reveal a specific chat in its platform view (used before/instead of send). */
  openChat(req: OpenChatRequest): Promise<void>
  /** Fan out the staged clipboard image to every chosen target, in order. */
  sendClipboard(targets: SendTarget[], image?: ClipboardImage | null): Promise<SendResult[]>
  /** Fan out a typed message to every chosen target, in the background. */
  sendText(targets: SendTarget[], text: string): Promise<SendResult[]>
  /** Fan out a recorded voice note (data URL) to every chosen target. */
  sendVoiceNote(targets: SendTarget[], dataUrl: string, duration?: string): Promise<SendResult[]>
  /**
   * Retract one message inside an open conversation.
   *
   * A refusal (`ok: false`) is a normal answer, not an error: an adapter that
   * cannot positively identify the message's row refuses rather than guessing,
   * because a mis-targeted delete cannot be undone.
   */
  deleteMessage(req: DeleteMessageRequest): Promise<MessageActionResult>
  /** Rewrite an already-sent message through the platform's own edit flow. */
  editMessage(req: EditMessageRequest): Promise<MessageActionResult>
  /** Trigger native audio playback of a voice note on the platform. */
  playVoiceNote(req: PlayVoiceNoteRequest): Promise<boolean>
  /** The image currently on the OS clipboard (for the popup thumbnail), or null. */
  getClipboardImage(): Promise<ClipboardImage | null>
  /**
   * Open the OS file chooser and read what the user picked — image, video or any
   * other file — ready to attach to a message.
   *
   * Main reads the bytes; the renderer only ever receives a data URL and a safe
   * basename, so there is no way to name a path from here.
   */
  pickMedia(): Promise<PickMediaResponse>
  /** Fan out one picked file to every chosen target, in the background. */
  sendMedia(targets: SendTarget[], media: OutgoingMedia): Promise<SendResult[]>

  // --- platform lifecycle --------------------------------------------------
  /** Static metadata (name, colour, maturity) for every known platform. */
  getPlatformMeta(): Promise<PlatformMeta[]>
  /** Current connection/enabled status for every platform. */
  getPlatformStatuses(): Promise<PlatformRuntimeStatus[]>
  /** Enable a platform and kick off its background login. */
  connectPlatform(platformId: PlatformId): Promise<void>
  /** Disable a platform and tear down its view/session handle. */
  disconnectPlatform(platformId: PlatformId): Promise<void>
  /** Tear down and re-initialise a platform (the "reconnect" affordance). */
  reconnectPlatform(platformId: PlatformId): Promise<void>
  /** Reveal a platform's own web view so the user can log in / scan its QR code. */
  showPlatform(platformId: PlatformId): Promise<void>
  /** Clear all session data (cookies, storage) for a platform. */
  clearPlatformSession(platformId: PlatformId): Promise<void>

  // --- config & history ----------------------------------------------------
  getConfig(): Promise<AppConfig>
  /** Persist a partial config patch; resolves to the merged, saved config. */
  setConfig(patch: Partial<AppConfig>): Promise<AppConfig>
  /** Local-only audit log (who/when/that-something-was-sent — never content). */
  getSendHistory(): Promise<SendHistoryEntry[]>
  clearSendHistory(): Promise<void>

  // --- window control ------------------------------------------------------
  openPopup(): Promise<void>
  openAiWorkspace(providerId?: string): Promise<void>
  closePopup(): Promise<void>
  /** Ask main to resize the popup to the renderer's measured content box. */
  resizePopup(width: number, height: number): Promise<void>
  /** Move the popup window by delta dx, dy. */
  movePopup(dx: number, dy: number): Promise<{ x: number; y: number }>
  openSettings(): Promise<void>
  /** The concrete light/dark theme after resolving `auto` against the OS. */
  getResolvedTheme(): Promise<ResolvedTheme>

  // --- mascot control ------------------------------------------------------
  mascotClicked(): Promise<void>
  /** Toggle mascot window click-through (true ⇒ clicks pass to apps behind). */
  mascotSetIgnoreMouse(ignore: boolean): Promise<void>

  // --- event subscriptions (main → renderer) -------------------------------
  /** Clipboard armed/disarmed (an image became available or was cleared). */
  onClipboardArmed(cb: (event: ClipboardArmedEvent) => void): Unsubscribe
  /** A platform's connection status changed. */
  onPlatformStatus(cb: (statuses: PlatformRuntimeStatus[]) => void): Unsubscribe
  /** The persisted config changed (from any window or the tray). */
  onConfigChanged(cb: (config: AppConfig) => void): Unsubscribe
  /** The popup was shown; payload notes whether an image is already armed. */
  onPopupShown(cb: (event: { hasClipboardImage: boolean }) => void): Unsubscribe
  /**
   * Platform results that arrived after an instant cached answer was already
   * rendered. Compare `event.query` against the live query before applying —
   * the user may have typed on.
   */
  onSearchResultsLive(cb: (event: SearchResultsLiveEvent) => void): Unsubscribe
  /**
   * The contact index changed — a platform finished its walk, or activity moved
   * someone up it. Re-read the pages currently loaded; `total` grows during a
   * cold start and stops changing once `complete` is true.
   */
  onContactsChanged(cb: (event: ContactsChangedEvent) => void): Unsubscribe
  /** The resolved OS/explicit theme changed. */
  onThemeChanged(cb: (theme: ResolvedTheme) => void): Unsubscribe
}

/**
 * The narrow surface exposed to the mascot renderer as `window.mascot`. The
 * mascot only ever reacts to cursor/armed/visibility pushes and reports its own
 * clicks + hover-driven click-through — it has no business searching or sending.
 */
export interface MascotApi {
  /** The user clicked the cat: run the pounce, then main opens the popup. */
  mascotClicked(): Promise<void>
  /** Capture the mouse while the pointer is over the cat art; release on out. */
  mascotSetIgnoreMouse(ignore: boolean): Promise<void>
  /** Move the mascot window by delta (dx, dy). */
  mascotMove(dx: number, dy: number): Promise<{ x: number; y: number }>
  /** Save the current position of the mascot to persistent config. */
  mascotSavePosition(): Promise<void>
  /** Current resolved theme (the cat tunes its shadow/eyeshine to it). */
  getResolvedTheme(): Promise<ResolvedTheme>

  /** Live cursor + mascot-centre geometry for face/eye tracking. */
  onMascotCursor(cb: (sample: MascotCursorSample) => void): Unsubscribe
  /** Clipboard armed/disarmed (the cat shows a little "ready" reaction). */
  onMascotArmed(cb: (event: { armed: boolean }) => void): Unsubscribe
  /** Visibility/liveness toggles (pause animation loops when hidden/locked). */
  onMascotVisibility(cb: (event: { visible: boolean }) => void): Unsubscribe
  /** Theme changes, so the cat can re-tint without a reload. */
  onThemeChanged(cb: (theme: ResolvedTheme) => void): Unsubscribe
}
