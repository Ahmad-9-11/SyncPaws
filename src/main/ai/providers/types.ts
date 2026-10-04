/**
 * The unified AI provider contract.
 *
 * This interface is the seam that makes providers replaceable. Everything above
 * it — the conversation engine, memory, the UI — talks only in terms of
 * `AIProvider`, a {@link ContextPackage} and {@link ProviderError}. Nothing above
 * it knows that ChatGPT is a website and OpenAI is an HTTP API, or that Claude's
 * composer is a ProseMirror node.
 *
 * Consequences worth stating explicitly, because they are the point:
 *
 *  - There is **no API key** in any signature here. A key, where one is used at
 *    all, is an implementation detail of one adapter's own transport.
 *  - Provider-specific URLs, CSS selectors and parsing live under
 *    `providers/<id>/`. If a provider redesigns its site, exactly one directory
 *    changes.
 *  - Every method either succeeds or throws a `ProviderError` with a normalised
 *    code. Adapters never surface raw HTTP bodies or DOM errors.
 *  - Adapters must not attempt to defeat provider restrictions. CAPTCHAs, rate
 *    limits and login walls are *detected and reported* (`RATE_LIMITED`,
 *    `NOT_AUTHENTICATED`), never worked around.
 */
import type {
  AiModelOption,
  AiSessionState,
  ContextPackage,
  ProviderCapabilities,
  AiTransportKind
} from '@shared/types'

export type {
  AiModelOption,
  AiSessionState,
  ContextPackage,
  ProviderCapabilities,
  AiTransportKind
}

/** What an adapter reports about its session, without exposing any of it. */
export interface ProviderSessionStatus {
  state: AiSessionState
  /** Epoch ms this state was last confirmed by an actual probe. */
  checkedAt: number
  /**
   * True when the adapter's structural probes failed in a way that suggests the
   * provider's interface changed rather than the session being at fault.
   */
  integrationOutdated?: boolean
  /** A short diagnostic for logs and the connections list. Never sensitive. */
  detail?: string
}

/** A request for one assistant turn. */
export interface ProviderSendRequest {
  /** The neutral context SyncPaws built. The adapter renders it its own way. */
  context: ContextPackage
  /** Selected model id, when the provider supports model selection. */
  modelId?: string | null
  /**
   * The provider's own thread id for this conversation, when one is known, so a
   * web-session provider can resume its existing thread instead of starting over.
   */
  externalConversationId?: string | null
  /** Cooperative cancellation for stop-generation. */
  signal?: AbortSignal
}

/** A file a provider offered alongside its reply, as the provider's page reports it. */
export interface ProviderFile {
  name: string
  /** Lowercase extension without the dot, when known. */
  ext?: string | null
  /** Page URL, or `sp:control:<n>` for a download control that is not a link. */
  url: string
}

/** Incremental output from a streaming turn. */
export type ProviderStreamEvent =
  | { type: 'delta'; text: string }
  | { type: 'model'; modelId: string }
  | { type: 'conversation'; externalConversationId: string }
  | { type: 'files'; files: ProviderFile[] }
  | { type: 'done'; content: string }

/** The completed turn. */
export interface ProviderSendResult {
  content: string
  /** The model the provider actually used, when it says. */
  modelId?: string | null
  /** The provider's thread id, so the next turn can resume it. */
  externalConversationId?: string | null
  /** Files the turn offered for download, when it offered any. */
  files?: ProviderFile[]
  usage?: { inputTokens: number; outputTokens: number } | null
}

/**
 * The outcome of resolving a file a provider offered.
 *
 * `dataUrl` and `clicked` are the two successes: the first is bytes we can save
 * ourselves, the second means the provider's own download flow took over.
 */
export interface ProviderFileResult {
  ok: boolean
  /** The file's bytes, when the provider's page could reach them itself. */
  dataUrl?: string
  /** The type the page reported for those bytes. */
  type?: string
  /** True when the provider's own download control was pressed instead. */
  clicked?: boolean
  /**
   * `gone` — the attachment is no longer in the page, so its bytes cannot be
   * reached again. `failed` — it is there but produced nothing.
   */
  reason?: 'gone' | 'failed'
}

/** Options for {@link AIProvider.connect}. */
export interface ProviderConnectOptions {
  /**
   * Show the provider's own login page and wait for the user to sign in.
   *
   * SyncPaws never asks for provider passwords: authentication happens in the
   * provider's own page, in an isolated session partition, and SyncPaws only
   * observes whether a session exists afterwards.
   */
  interactive?: boolean
  /** How long to wait for an interactive login before giving up. */
  timeoutMs?: number
}

/**
 * The contract every provider adapter implements — web session or API alike.
 */
export interface AIProvider {
  readonly id: string
  readonly displayName: string
  readonly transport: AiTransportKind
  /** Bumped when this adapter's handling of the provider changes. */
  readonly adapterVersion: string

  /** What this provider can do. Drives the UI; never inferred from the id. */
  getCapabilities(): ProviderCapabilities

  /**
   * Establish a usable session. With `interactive`, reveals the provider's own
   * login page; otherwise only warms and verifies an existing local session.
   */
  connect(opts?: ProviderConnectOptions): Promise<ProviderSessionStatus>

  /** Release local resources. Does *not* delete the stored session. */
  disconnect(): Promise<void>

  /** Cheap cached answer for rendering; `getSessionStatus` does the real probe. */
  isConnected(): boolean

  /** Probe the live session and report its state. */
  getSessionStatus(): Promise<ProviderSessionStatus>

  /** Begin a fresh provider-side thread, returning its id when there is one. */
  createConversation(): Promise<string | null>
  /** Resume a provider-side thread by its id. */
  loadConversation(externalConversationId: string): Promise<void>

  /** One complete turn. Adapters without streaming implement only this. */
  sendMessage(req: ProviderSendRequest): Promise<ProviderSendResult>

  /**
   * Resolve a file a reply offered for download, from the handle it carried.
   *
   * Optional because only a transport that owns a live page can do it: a file
   * handle is meaningful only to the session that produced it, and an API
   * transport with no page of its own has nothing to resolve against.
   */
  downloadFile?(handle: string): Promise<ProviderFileResult>

  /**
   * One turn, streamed. Adapters that cannot stream may fall back to yielding a
   * single `done` event — callers must not assume more than one event.
   */
  streamResponse(req: ProviderSendRequest): AsyncIterable<ProviderStreamEvent>

  /** Selectable models, when `supportsModelSelection`. Empty otherwise. */
  listModels(): Promise<AiModelOption[]>

  /**
   * Erase this provider's local session data — cookies, storage, the lot. The
   * "remove local session data" action in the connections manager.
   */
  clearSessionData(): Promise<void>

  /** Tear down without touching stored state. Called on app shutdown. */
  dispose(): void
}

/**
 * A provider's DOM knowledge, held as *data* rather than code.
 *
 * This is what makes safe integration updates possible: when a provider changes
 * its markup, the fix is a new set of selectors, and a signed definition can be
 * shipped without shipping executable code. See `ai/updates/IntegrationManager.ts`.
 */
export interface ProviderDefinition {
  providerId: string
  /** Definition version, e.g. `1.2.0`. Compared against `minAppAdapterVersion`. */
  version: string
  /** The adapter API version this definition targets; mismatches are rejected. */
  schemaVersion: number
  /** Where the provider's chat UI lives. */
  urls: {
    /** The page loaded on connect, and where a new chat starts. */
    home: string
    /** Optional template for resuming a thread; `{id}` is substituted. */
    conversation?: string
    /** Host names this provider legitimately runs on, for navigation guards. */
    allowedHosts: string[]
  }
  /** Ordered candidate selectors — the first that matches wins. */
  selectors: {
    /** The prompt input. */
    composer: string[]
    /** The submit button, when the composer needs more than Enter. */
    sendButton: string[]
    /** Assistant message containers, in document order. */
    assistantMessage: string[]
    /** Anything that proves a signed-in session. */
    loggedIn: string[]
    /** Anything that proves a signed-out session (login form, etc.). */
    loggedOut: string[]
    /** The "generating" affordance — its absence means the turn finished. */
    generating: string[]
    /** The stop-generation control, when the provider offers one. */
    stopButton: string[]
    /**
     * Markup rendered *inside a turn* only once that turn has finished streaming
     * — the copy / regenerate / thumbs action row each of these front-ends
     * attaches to a completed answer.
     *
     * Read as a positive confirmation that the answer is whole, and deliberately
     * an *accelerator* rather than a gate: the caller settles quickly when it is
     * present and patiently when it is not. A stale entry against a redesigned
     * page therefore costs a few seconds of patience and never a truncated reply
     * — which is the only sane way round for a selector nobody can test until a
     * user hits it.
     */
    turnComplete?: string[]
    /** Rate-limit / quota notices the provider renders in-page. */
    rateLimited: string[]
  }
}
