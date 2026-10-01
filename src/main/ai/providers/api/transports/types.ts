/**
 * The low-level REST transport contract.
 *
 * These are the *optional* API-key adapters, kept so users who already had keys
 * configured before SyncPaws moved to local web sessions lose nothing. They sit
 * one level below the {@link AIProvider} abstraction: `ApiTransportProvider`
 * wraps one of these and presents it to the app exactly like any other provider,
 * which is why an API key appears in this file and nowhere above it.
 *
 * Keys reaching these functions come from the OS credential store via
 * `CredentialManager`, decrypted for the duration of one request. They are never
 * logged, never returned to a renderer, and never sent anywhere but the vendor's
 * own endpoint.
 */
import type { AiChatMessage } from '@shared/types'

/** What a specific model can do, as advertised by its vendor. */
export interface ApiModelCapabilities {
  vision: boolean
  toolCalling: boolean
  imageGeneration: boolean
  reasoning: boolean
  longContext: boolean
  contextWindow: number
}

/** A model offered by a REST provider. */
export interface ApiModelInfo {
  providerId: string
  modelId: string
  displayName: string
  capabilities: ApiModelCapabilities
}

/** One request to a REST provider. */
export interface ApiSendParams {
  /** Decrypted for this call only. Never persisted or logged by the transport. */
  apiKey: string
  modelId: string
  systemPrompt: string
  /** Already assembled and budgeted by the context builder. */
  messages: AiChatMessage[]
  /** Streaming callback used by `sendMessage`; `streamMessage` yields instead. */
  onToken?: (chunk: string) => void
}

/** One completed REST response. */
export interface ApiSendResult {
  content: string
  usage?: { inputTokens: number; outputTokens: number }
  toolCalls?: unknown[]
}

/** What every REST transport implements. */
export interface ApiTransportAdapter {
  readonly id: string
  readonly displayName: string
  listModels(apiKey: string): Promise<ApiModelInfo[]>
  /** A cheap authenticated call, used to tell a bad key from a network problem. */
  validateKey(apiKey: string): Promise<boolean>
  sendMessage(params: ApiSendParams): Promise<ApiSendResult>
  streamMessage(params: ApiSendParams): AsyncIterable<string>
}
