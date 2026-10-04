/**
 * The optional API-key provider.
 *
 * Wraps a low-level {@link ApiTransportAdapter} (OpenAI, Anthropic, Google,
 * OpenRouter) and presents it through the same {@link AIProvider} contract as a
 * web-session provider. That symmetry is what lets SyncPaws keep supporting users
 * who already had API keys configured *without* the rest of the app knowing that
 * two different kinds of transport exist.
 *
 * Key handling, in one place and nowhere else:
 *
 *  - Keys live encrypted in the OS credential store via `CredentialManager`.
 *  - A key is decrypted for the duration of one outbound request and then
 *    dropped; it is never cached on this object.
 *  - Nothing here returns, logs or otherwise surfaces a key. The renderer learns
 *    only whether *a* key is stored.
 */
import type {
  AiModelOption,
  AiSessionState,
  ProviderCapabilities,
  AiTransportKind
} from '@shared/types'
import type { Logger } from '@main/logger'
import { ProviderError, toProviderError } from '@main/ai/errors'
import type { CredentialManager } from '@main/ai/CredentialManager'
import { renderApiTranscript, renderSystemPrompt } from '@main/ai/ContextBuilder'
import type {
  AIProvider,
  ProviderConnectOptions,
  ProviderSendRequest,
  ProviderSendResult,
  ProviderSessionStatus,
  ProviderStreamEvent
} from '../types'
import type { ApiModelInfo, ApiTransportAdapter } from './transports/types'

export interface ApiTransportProviderOptions {
  transport: ApiTransportAdapter
  credentials: CredentialManager
  capabilities: ProviderCapabilities
  /** Used when a conversation has no model recorded for this provider yet. */
  defaultModelId: string
  adapterVersion: string
  log: Logger
}

export class ApiTransportProvider implements AIProvider {
  readonly transport: AiTransportKind = 'api'
  readonly id: string
  readonly displayName: string
  readonly adapterVersion: string

  private readonly api: ApiTransportAdapter
  private readonly credentials: CredentialManager
  private readonly capabilities: ProviderCapabilities
  private readonly defaultModelId: string
  private readonly log: Logger

  private state: AiSessionState = 'disconnected'
  private checkedAt = 0
  private cachedModels: AiModelOption[] | null = null

  constructor(options: ApiTransportProviderOptions) {
    this.api = options.transport
    this.id = options.transport.id
    this.displayName = options.transport.displayName
    this.credentials = options.credentials
    this.capabilities = options.capabilities
    this.defaultModelId = options.defaultModelId
    this.adapterVersion = options.adapterVersion
    this.log = options.log
  }

  getCapabilities(): ProviderCapabilities {
    return this.capabilities
  }

  // --- session lifecycle ----------------------------------------------------

  /**
   * "Connecting" an API provider means confirming its stored key still works.
   *
   * There is no interactive path here by design: a key is entered in Settings,
   * deliberately, and SyncPaws never prompts for credentials mid-conversation.
   */
  async connect(_opts: ProviderConnectOptions = {}): Promise<ProviderSessionStatus> {
    const key = await this.credentials.getKey(this.id)
    if (!key) return this.settle('disconnected', 'No API key stored.')
    try {
      const ok = await this.api.validateKey(key)
      return ok
        ? this.settle('connected')
        : this.settle('expired', 'The stored API key was rejected.')
    } catch (err) {
      const error = toProviderError(err, this.id)
      return this.settle(error.code === 'NETWORK_ERROR' ? 'unavailable' : 'error', error.userMessage)
    }
  }

  async disconnect(): Promise<void> {
    // Marks the provider inactive. The key is untouched — removing it is the
    // separate, explicit `clearSessionData` action.
    this.state = 'disconnected'
    this.checkedAt = Date.now()
    this.cachedModels = null
  }

  isConnected(): boolean {
    return this.state === 'connected'
  }

  async getSessionStatus(): Promise<ProviderSessionStatus> {
    if (!this.credentials.hasKey(this.id)) return this.settle('disconnected')
    // Don't spend a network round trip on every status read; the last verified
    // result stands until something actually fails.
    if (this.state === 'connected') return this.settle('connected')
    return this.connect()
  }

  /** Whether a key is stored. Deliberately the only key fact exposed upward. */
  hasStoredKey(): boolean {
    return this.credentials.hasKey(this.id)
  }

  /**
   * Remove the stored key.
   *
   * The API-transport equivalent of deleting a local session: after this,
   * SyncPaws holds nothing of the user's credentials for this provider.
   */
  async clearSessionData(): Promise<void> {
    await this.credentials.deleteKey(this.id)
    this.state = 'disconnected'
    this.cachedModels = null
    this.checkedAt = Date.now()
  }

  dispose(): void {
    this.cachedModels = null
  }

  // --- conversations --------------------------------------------------------

  /** REST APIs are stateless — SyncPaws holds the conversation, not the vendor. */
  async createConversation(): Promise<string | null> {
    return null
  }

  /** Nothing to load: the transcript is replayed from SyncPaws' own store. */
  async loadConversation(_externalConversationId: string): Promise<void> {
    // Intentionally a no-op rather than an error, so the engine can call it
    // uniformly for every provider.
  }

  async listModels(): Promise<AiModelOption[]> {
    if (this.cachedModels) return this.cachedModels
    const key = await this.credentials.getKey(this.id)
    if (!key) return []
    try {
      const models = await this.api.listModels(key)
      this.cachedModels = models.map(toModelOption)
      return this.cachedModels
    } catch (err) {
      this.log.warn(`[ai:${this.id}] could not list models: ${toProviderError(err, this.id).code}`)
      return []
    }
  }

  // --- sending --------------------------------------------------------------

  async sendMessage(req: ProviderSendRequest): Promise<ProviderSendResult> {
    const { key, modelId } = await this.prepare(req)
    try {
      const result = await this.api.sendMessage({
        apiKey: key,
        modelId,
        systemPrompt: renderSystemPrompt(req.context),
        messages: renderApiTranscript(req.context)
      })
      this.state = 'connected'
      return {
        content: result.content,
        modelId,
        externalConversationId: null,
        usage: result.usage ?? null
      }
    } catch (err) {
      throw this.classify(err)
    }
  }

  async *streamResponse(req: ProviderSendRequest): AsyncIterable<ProviderStreamEvent> {
    const { key, modelId } = await this.prepare(req)
    yield { type: 'model', modelId }

    let content = ''
    try {
      const stream = this.api.streamMessage({
        apiKey: key,
        modelId,
        systemPrompt: renderSystemPrompt(req.context),
        messages: renderApiTranscript(req.context)
      })
      for await (const chunk of stream) {
        if (req.signal?.aborted) break
        content += chunk
        yield { type: 'delta', text: chunk }
      }
      this.state = 'connected'
    } catch (err) {
      throw this.classify(err)
    }
    yield { type: 'done', content }
  }

  // --- internals ------------------------------------------------------------

  /** Fetch the key for exactly one request, and settle on a model id. */
  private async prepare(req: ProviderSendRequest): Promise<{ key: string; modelId: string }> {
    const key = await this.credentials.getKey(this.id)
    if (!key) {
      this.state = 'disconnected'
      throw new ProviderError('NOT_AUTHENTICATED', this.id, {
        userMessage: `No API key is stored for ${this.displayName}. Add one in Settings, or use a provider you are signed in to.`
      })
    }
    // `'current'` is the web-session picker's word for "whatever the site has
    // selected", and the renderer puts it in `selectedModelId` by default. It
    // means nothing to an HTTP API — it would be sent as a literal model name and
    // come back as a 404 on every request. Only a real id wins here; anything
    // else falls through to this provider's configured default.
    const requested = req.modelId && req.modelId !== 'current' ? req.modelId : null
    return { key, modelId: requested ?? this.defaultModelId }
  }

  /** Normalise a transport failure and keep the session state honest. */
  private classify(err: unknown): ProviderError {
    const error = toProviderError(err, this.id)
    if (error.code === 'NOT_AUTHENTICATED' || error.code === 'SESSION_EXPIRED') {
      this.state = 'expired'
    } else if (error.code === 'PROVIDER_UNAVAILABLE' || error.code === 'NETWORK_ERROR') {
      this.state = 'unavailable'
    }
    this.checkedAt = Date.now()
    return error
  }

  private settle(state: AiSessionState, detail?: string): ProviderSessionStatus {
    this.state = state
    this.checkedAt = Date.now()
    return { state, checkedAt: this.checkedAt, detail }
  }
}

/** Project a transport's model record onto the app's neutral model option. */
function toModelOption(model: ApiModelInfo): AiModelOption {
  return {
    modelId: model.modelId,
    displayName: model.displayName,
    approxContextWindow: model.capabilities.contextWindow
  }
}
