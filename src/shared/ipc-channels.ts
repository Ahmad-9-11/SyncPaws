/**
 * The single source of truth for every IPC channel and its payload shapes.
 *
 * Nothing in the app should ever pass a raw channel string to `ipcRenderer` or
 * `ipcMain`. Instead:
 *   - channel names live in `Channels`;
 *   - request/response shapes live in `InvokeContract`;
 *   - main→renderer push payloads live in `EventContract`.
 *
 * The typed `SyncPawsApi` (exposed by the preload bridges) and the typed
 * `registerHandler` helper on the main side both derive from these contracts,
 * so a mismatch between caller and handler is a compile error, not a runtime
 * surprise.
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
  AiMessage,
  AiProviderStatus,
  AiModelOption,
  ConversationMemory,
  IntegrationStatus,
  MemoryCategory
} from './types'

// ---------------------------------------------------------------------------
// Channel names
// ---------------------------------------------------------------------------

/** Request/response channels (renderer → main via `invoke`/`handle`). */
export const Invoke = {
  // Search & contacts
  Search: 'sp:search',
  RecentContacts: 'sp:recent-contacts',
  ListContacts: 'sp:contacts:list',
  GetChatMessages: 'sp:chat:messages',
  SendTyping: 'sp:chat:typing',
  OpenChat: 'sp:open-chat',
  SendClipboard: 'sp:send-clipboard',
  SendText: 'sp:send-text',
  SendVoiceNote: 'sp:send-voicenote',
  /** Retract a message on the platform behind the popup (delete for me / everyone). */
  DeleteMessage: 'sp:chat:delete',
  /** Rewrite an already-sent message, using the platform's own edit flow. */
  EditMessage: 'sp:chat:edit',
  PlayVoiceNote: 'sp:play-voicenote',
  GetClipboardImage: 'sp:clipboard:get',
  /** Open the OS file chooser and read what the user picked, in the main process. */
  PickMedia: 'sp:media:pick',
  SendMedia: 'sp:send-media',

  // Platform lifecycle
  PlatformMeta: 'sp:platform:meta',
  PlatformStatuses: 'sp:platform:statuses',
  ConnectPlatform: 'sp:platform:connect',
  DisconnectPlatform: 'sp:platform:disconnect',
  ReconnectPlatform: 'sp:platform:reconnect',
  ShowPlatform: 'sp:platform:show',
  ClearPlatformSession: 'sp:platform:clear-session',

  // Config & history
  GetConfig: 'sp:config:get',
  SetConfig: 'sp:config:set',
  GetSendHistory: 'sp:history:get',
  ClearSendHistory: 'sp:history:clear',

  // Window control
  OpenPopup: 'sp:popup:open',
  OpenAiWorkspace: 'sp:ai:open-workspace',
  ClosePopup: 'sp:popup:close',
  ResizePopup: 'sp:popup:resize',
  MovePopup: 'sp:popup:move',
  OpenSettings: 'sp:settings:open',
  GetResolvedTheme: 'sp:theme:get',

  // Mascot
  MascotClicked: 'sp:mascot:clicked',
  MascotSetIgnoreMouse: 'sp:mascot:set-ignore-mouse',
  MascotMove: 'sp:mascot:move',
  MascotSavePosition: 'sp:mascot:save-position',

  // AI Workspace & Engine
  AiConversationsList: 'sp:ai:conversations:list',
  AiConversationsCreate: 'sp:ai:conversations:create',
  AiConversationsGet: 'sp:ai:conversations:get',
  AiConversationsDelete: 'sp:ai:conversations:delete',
  AiProvidersConnect: 'sp:ai:providers:connect',
  AiProvidersDisconnect: 'sp:ai:providers:disconnect',
  AiProvidersList: 'sp:ai:providers:list',
  AiProvidersRevealLogin: 'sp:ai:providers:reveal-login',
  AiProvidersClearSessionData: 'sp:ai:providers:clear-session-data',
  AiProvidersCheckUpdates: 'sp:ai:providers:check-updates',
  AiProvidersApplyUpdate: 'sp:ai:providers:apply-update',
  AiMemoryGet: 'sp:ai:memory:get',
  AiMemoryClearConversation: 'sp:ai:memory:clear-conversation',
  AiMemoryClearAll: 'sp:ai:memory:clear-all',
  AiMemoryDeleteEntry: 'sp:ai:memory:delete-entry',
  AiMessageSend: 'sp:ai:message:send',
  AiFileDownload: 'sp:ai:file:download'
} as const

/** Fire-and-forget push channels (main → renderer via `webContents.send`). */
export const Events = {
  ClipboardArmed: 'sp:evt:clipboard-armed',
  PlatformStatus: 'sp:evt:platform-status',
  ConfigChanged: 'sp:evt:config-changed',
  PopupShown: 'sp:evt:popup-shown',
  ThemeChanged: 'sp:evt:theme-changed',
  MascotCursor: 'sp:evt:mascot-cursor',
  MascotArmed: 'sp:evt:mascot-armed',
  MascotVisibility: 'sp:evt:mascot-visibility',
  /**
   * Late-arriving platform results for a query the popup already answered from
   * cache. Pushed so a search can render instantly *and* still be enriched by
   * the platforms a moment later, instead of making the user wait for the
   * slower of the two.
   */
  SearchResultsLive: 'sp:evt:search-results-live',
  /**
   * The cross-platform contact index changed — a platform finished its
   * all-contacts walk, or the user's own activity moved someone up it. The popup
   * re-reads the pages it has loaded, which is also how it fills in progressively
   * during a first, cold walk.
   */
  ContactsChanged: 'sp:evt:contacts-changed',

  // AI Streaming & Status events
  AiMessageStream: 'sp:evt:ai-message-stream',
  AiMessageDone: 'sp:evt:ai-message-done',
  AiMessageError: 'sp:evt:ai-message-error',
  AiProvidersChanged: 'sp:evt:ai-providers-changed',
  AiOpenWorkspace: 'sp:evt:ai-workspace-open'
} as const

export type InvokeChannel = (typeof Invoke)[keyof typeof Invoke]
export type EventChannel = (typeof Events)[keyof typeof Events]

// ---------------------------------------------------------------------------
// Request / response contract
// ---------------------------------------------------------------------------

/** Request payload to fetch recent conversation messages. */
export interface GetChatMessagesRequest {
  platformId: PlatformId
  chatId: string
  limit?: number
}

/** Request payload to dispatch typing status to platform composer. */
export interface SendTypingRequest {
  platformId: PlatformId
  chatId: string
  isTyping: boolean
}

/** Payload the popup sends when firing a fan-out send. */
export interface SendClipboardRequest {
  targets: SendTarget[]
  /**
   * The image the popup is showing, carried as bytes rather than re-read from the
   * OS clipboard on arrival.
   *
   * The popup already holds these exact bytes — it got them from the same
   * `getCurrentImage()` the watcher emits — and sending them is what makes "the
   * picture I can see" and "the picture being sent" the same picture. Re-reading
   * the clipboard instead made every send a race against whatever the user copied
   * next: the thumbnail stayed on screen while the clipboard underneath it moved
   * on, so the send arrived with nothing to attach and failed. Optional because a
   * caller with no image in hand (an older renderer, a test) still gets the old
   * read-the-clipboard behaviour.
   */
  image?: ClipboardImage
}

/** Payload the popup sends to deliver a typed message to every chosen target. */
export interface SendTextRequest {
  targets: SendTarget[]
  text: string
}

/** Payload the popup sends to deliver a voice note to every chosen target. */
export interface SendVoiceNoteRequest {
  targets: SendTarget[]
  dataUrl: string
  duration?: string
}

/**
 * Payload to retract one message.
 *
 * `forEveryone` is the *intent*; whether the platform honours it is the
 * platform's call, and the adapter reports what actually happened rather than
 * assuming. Own messages offer it, someone else's never do.
 */
export interface DeleteMessageRequest {
  platformId: PlatformId
  chatId: string
  messageId: string
  forEveryone: boolean
}

/** Payload to rewrite one already-sent message. */
export interface EditMessageRequest {
  platformId: PlatformId
  chatId: string
  messageId: string
  text: string
}

/**
 * Outcome of a single-message mutation.
 *
 * Deliberately not `SendResult[]`: that describes a fan-out across chats, and
 * its `target` is a `SendTarget` — the wrong shape for an action on one message
 * inside one already-open chat.
 */
export interface MessageActionResult {
  ok: boolean
  /**
   * Why it did not happen, phrased for the person who asked. A refusal is a
   * normal outcome here — a message whose row cannot be positively identified is
   * refused rather than guessed at, because a mis-targeted delete is permanent.
   */
  error?: string
}

/** Payload for triggering native platform playback of a voice note. */
export interface PlayVoiceNoteRequest {
  platformId: PlatformId
  chatId: string
  messageId?: string
  text?: string
}

/**
 * Result of the file chooser.
 *
 * `cancelled` is distinct from `files: []`: the popup must not clear an
 * already-armed attachment because the user dismissed the dialog, and the two
 * cases are otherwise indistinguishable.
 */
export interface PickMediaResponse {
  cancelled: boolean
  files: OutgoingMedia[]
  /** Why a chosen file was refused (too large, unreadable) — shown, never silent. */
  error?: string
}

/** Payload to deliver one picked file to every chosen target. */
export interface SendMediaRequest {
  targets: SendTarget[]
  media: OutgoingMedia
}

/** Payload for opening a specific chat. */
export interface OpenChatRequest {
  platformId: PlatformId
  chatId: string
}

/**
 * Payload for one page of the contact index. `offset` is where the caller got to
 * — the popup asks for the next page with the `nextOffset` it was last given, so
 * the two can never disagree about where a page begins.
 */
export interface ListContactsRequest {
  offset: number
  limit: number
}

export interface AiCreateConversationRequest {
  title?: string
  systemInstructions?: string
}

export interface AiSendMessageRequest {
  conversationId: string
  providerId: string
  modelId: string
  text: string
  requestId: string
}

/**
 * Ask for a file a provider offered alongside one of its replies.
 *
 * The bytes are never held by the popup: it passes back the handle it was given
 * and the main process resolves it against the provider's own page, which is the
 * only thing that can still reach a `blob:` URL it minted.
 */
export interface AiFileDownloadRequest {
  providerId: string
  /** The attachment's `url` — a page URL, or `sp:control:<n>`. */
  url: string
  /** What to save it as; sanitised in main before it touches the filesystem. */
  name: string
}

export interface AiFileDownloadResponse {
  ok: boolean
  /** Where it landed, when it landed somewhere we chose. */
  path?: string
  /** True when the provider's own save flow took over and chose the location. */
  viaProvider?: boolean
  /** Why it did not work, phrased for the person who asked for the file. */
  error?: string
}

export interface AiConnectProviderRequest {
  providerId: string
  apiKey?: string
  interactive?: boolean
  label?: string
  sessionToken?: string
  cookieString?: string
}

export interface AiConnectProviderResponse {
  ok: boolean
  error?: string
  models?: AiModelOption[]
  status?: AiProviderStatus
}

export interface AiConversationDetail extends AiConversation {
  messages: AiMessage[]
}

/** Maps each invoke channel to its `{ request, response }` shape. `void` request
 *  means the method takes no argument. */
export interface InvokeContract {
  [Invoke.Search]: { request: { query: string }; response: SearchResult[] }
  [Invoke.RecentContacts]: { request: { limit: number }; response: SearchResult[] }
  [Invoke.ListContacts]: { request: ListContactsRequest; response: ContactPage }
  [Invoke.GetChatMessages]: { request: GetChatMessagesRequest; response: ChatMessage[] }
  [Invoke.SendTyping]: { request: SendTypingRequest; response: void }
  [Invoke.OpenChat]: { request: OpenChatRequest; response: void }
  [Invoke.SendClipboard]: { request: SendClipboardRequest; response: SendResult[] }
  [Invoke.SendText]: { request: SendTextRequest; response: SendResult[] }
  [Invoke.SendVoiceNote]: { request: SendVoiceNoteRequest; response: SendResult[] }
  [Invoke.DeleteMessage]: { request: DeleteMessageRequest; response: MessageActionResult }
  [Invoke.EditMessage]: { request: EditMessageRequest; response: MessageActionResult }
  [Invoke.PlayVoiceNote]: { request: PlayVoiceNoteRequest; response: boolean }
  [Invoke.GetClipboardImage]: { request: void; response: ClipboardImage | null }
  [Invoke.PickMedia]: { request: void; response: PickMediaResponse }
  [Invoke.SendMedia]: { request: SendMediaRequest; response: SendResult[] }

  [Invoke.PlatformMeta]: { request: void; response: PlatformMeta[] }
  [Invoke.PlatformStatuses]: { request: void; response: PlatformRuntimeStatus[] }
  [Invoke.ConnectPlatform]: { request: { platformId: PlatformId }; response: void }
  [Invoke.DisconnectPlatform]: { request: { platformId: PlatformId }; response: void }
  [Invoke.ReconnectPlatform]: { request: { platformId: PlatformId }; response: void }
  [Invoke.ShowPlatform]: { request: { platformId: PlatformId }; response: void }
  [Invoke.ClearPlatformSession]: { request: { platformId: PlatformId }; response: void }

  [Invoke.GetConfig]: { request: void; response: AppConfig }
  [Invoke.SetConfig]: { request: Partial<AppConfig>; response: AppConfig }
  [Invoke.GetSendHistory]: { request: void; response: SendHistoryEntry[] }
  [Invoke.ClearSendHistory]: { request: void; response: void }

  [Invoke.OpenPopup]: { request: void; response: void }
  [Invoke.OpenAiWorkspace]: { request: { providerId?: string }; response: void }
  [Invoke.ClosePopup]: { request: void; response: void }
  [Invoke.ResizePopup]: { request: { width: number; height: number }; response: void }
  [Invoke.MovePopup]: { request: { dx: number; dy: number }; response: { x: number; y: number } }
  [Invoke.OpenSettings]: { request: void; response: void }
  [Invoke.GetResolvedTheme]: { request: void; response: ResolvedTheme }

  [Invoke.MascotClicked]: { request: void; response: void }
  [Invoke.MascotSetIgnoreMouse]: { request: { ignore: boolean }; response: void }
  [Invoke.MascotMove]: { request: { dx: number; dy: number }; response: { x: number; y: number } }
  [Invoke.MascotSavePosition]: { request: void; response: void }

  // AI Workspace
  [Invoke.AiConversationsList]: { request: void; response: AiConversationSummary[] }
  [Invoke.AiConversationsCreate]: { request: AiCreateConversationRequest; response: AiConversation }
  [Invoke.AiConversationsGet]: { request: { conversationId: string }; response: AiConversationDetail | null }
  [Invoke.AiConversationsDelete]: { request: { conversationId: string }; response: void }
  [Invoke.AiProvidersConnect]: { request: AiConnectProviderRequest; response: AiConnectProviderResponse }
  [Invoke.AiProvidersDisconnect]: { request: { providerId: string }; response: void }
  [Invoke.AiProvidersList]: { request: void; response: AiProviderStatus[] }
  [Invoke.AiProvidersRevealLogin]: { request: { providerId: string; externalBrowser?: boolean }; response: void }
  [Invoke.AiProvidersClearSessionData]: { request: { providerId: string }; response: void }
  [Invoke.AiProvidersCheckUpdates]: { request: void; response: IntegrationStatus[] }
  [Invoke.AiProvidersApplyUpdate]: { request: { providerId: string }; response: boolean }
  [Invoke.AiMemoryGet]: { request: { conversationId: string }; response: ConversationMemory | null }
  [Invoke.AiMemoryClearConversation]: { request: { conversationId: string }; response: void }
  [Invoke.AiMemoryClearAll]: { request: void; response: void }
  [Invoke.AiMemoryDeleteEntry]: {
    request: { conversationId: string; category: MemoryCategory; entryId: string }
    response: void
  }
  [Invoke.AiMessageSend]: { request: AiSendMessageRequest; response: { ok: boolean; requestId: string } }
  [Invoke.AiFileDownload]: {
    request: AiFileDownloadRequest
    response: AiFileDownloadResponse
  }
}

// ---------------------------------------------------------------------------
// Event contract
// ---------------------------------------------------------------------------

export interface ClipboardArmedEvent {
  armed: boolean
  image: ClipboardImage | null
}

/**
 * Platform results that arrived after the popup had already rendered an instant
 * cached answer. `query` is what the renderer must match against — by the time
 * this lands the user may have typed further, and results for a query they have
 * moved past must be dropped rather than flashed on screen.
 */
export interface SearchResultsLiveEvent {
  query: string
  results: SearchResult[]
}

/** The contact index changed; the popup re-reads the pages it has loaded. */
export interface ContactsChangedEvent {
  /** How many contacts the index holds now, so the UI can show progress. */
  total: number
  /** True once every platform has finished its walk. */
  complete: boolean
}

export interface AiMessageStreamEvent {
  requestId: string
  chunk: string}

export interface AiMessageDoneEvent {
  requestId: string
  message: AiMessage
}

export interface AiMessageErrorEvent {
  requestId: string
  error: string
  code?: string
  providerId?: string
  needsReconnect?: boolean
}

/** Maps each event channel to the payload main pushes on it. */
export interface EventContract {
  [Events.ClipboardArmed]: ClipboardArmedEvent
  [Events.PlatformStatus]: PlatformRuntimeStatus[]
  [Events.ConfigChanged]: AppConfig
  [Events.PopupShown]: { hasClipboardImage: boolean }
  [Events.ThemeChanged]: ResolvedTheme
  [Events.MascotCursor]: MascotCursorSample
  [Events.MascotArmed]: { armed: boolean }
  [Events.MascotVisibility]: { visible: boolean }
  [Events.SearchResultsLive]: SearchResultsLiveEvent
  [Events.ContactsChanged]: ContactsChangedEvent

  // AI Events
  [Events.AiMessageStream]: AiMessageStreamEvent
  [Events.AiMessageDone]: AiMessageDoneEvent
  [Events.AiMessageError]: AiMessageErrorEvent
  [Events.AiProvidersChanged]: AiProviderStatus[]
  [Events.AiOpenWorkspace]: { providerId: string }
}


// ---------------------------------------------------------------------------
// Derived helper types
// ---------------------------------------------------------------------------

export type InvokeRequest<C extends InvokeChannel> = InvokeContract[C]['request']
export type InvokeResponse<C extends InvokeChannel> = InvokeContract[C]['response']
export type EventPayload<C extends EventChannel> = EventContract[C]

/** Unsubscribe function returned by every event subscription. */
export type Unsubscribe = () => void
