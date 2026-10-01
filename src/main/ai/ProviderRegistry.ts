/**
 * ProviderRegistry — Registers and manages all AI Provider adapters.
 *
 * Provides a unified registry for both Web-Session providers (ChatGPT, Claude, Gemini)
 * and optional API-key providers (OpenAI, Anthropic, Google, OpenRouter).
 */
import { logger } from '@main/logger'
import {
  BASE_CAPABILITIES,
  providerPresentation,
  type AiModelOption,
  type AiProviderStatus,
  type ProviderCapabilities
} from '@shared/types'
import type { CredentialManager } from './CredentialManager'
import type { AIProvider } from './providers/types'
import { ChatGptProvider } from './providers/chatgpt/adapter'
import { CHATGPT_DEFINITION } from './providers/chatgpt/definition'
import { ClaudeProvider } from './providers/claude/adapter'
import { CLAUDE_DEFINITION } from './providers/claude/definition'
import { GeminiProvider } from './providers/gemini/adapter'
import { GEMINI_DEFINITION } from './providers/gemini/definition'
import { ApiTransportProvider } from './providers/api/ApiTransportProvider'
import { API_PROVIDER_DEFINITIONS } from './providers/api/definitions'
import { OpenAiApiTransport } from './providers/api/transports/openai'
import { AnthropicApiTransport } from './providers/api/transports/anthropic'
import { GoogleApiTransport } from './providers/api/transports/google'
import { OpenRouterApiTransport } from './providers/api/transports/openrouter'
import type { AiSessionHost } from './session/ai-session-host'
import type { IntegrationManager } from './updates/IntegrationManager'

const log = logger.scoped('provider-registry')

export interface ProviderRegistryOptions {
  host?: AiSessionHost
  credentials?: CredentialManager
  updates?: IntegrationManager
}

export class ProviderRegistry {
  private readonly providers = new Map<string, AIProvider>()
  private host?: AiSessionHost
  private credentials?: CredentialManager
  private updates?: IntegrationManager

  constructor(options: ProviderRegistryOptions = {}) {
    this.host = options.host
    this.credentials = options.credentials
    this.updates = options.updates
    this.initProviders()
  }

  /**
   * (Re-)initialize providers when dependencies become available or change.
   */
  init(options: ProviderRegistryOptions): void {
    if (options.host) this.host = options.host
    if (options.credentials) this.credentials = options.credentials
    if (options.updates) this.updates = options.updates
    this.initProviders()
  }

  private initProviders(): void {
    this.providers.clear()

    // Register bundled definitions with IntegrationManager so active/updated resolutions work
    if (this.updates) {
      try {
        this.updates.register(CHATGPT_DEFINITION)
        this.updates.register(CLAUDE_DEFINITION)
        this.updates.register(GEMINI_DEFINITION)
      } catch (err) {
        log.warn('Failed to register bundled definitions with integration manager', err)
      }
    }

    // 1. Web-Session Providers (Primary)
    if (this.host) {
      const gptDef = (): import('./providers/types').ProviderDefinition => {
        try {
          return this.updates ? this.updates.getDefinition('chatgpt') : CHATGPT_DEFINITION
        } catch {
          return CHATGPT_DEFINITION
        }
      }
      const claudeDef = (): import('./providers/types').ProviderDefinition => {
        try {
          return this.updates ? this.updates.getDefinition('claude') : CLAUDE_DEFINITION
        } catch {
          return CLAUDE_DEFINITION
        }
      }
      const geminiDef = (): import('./providers/types').ProviderDefinition => {
        try {
          return this.updates ? this.updates.getDefinition('gemini') : GEMINI_DEFINITION
        } catch {
          return GEMINI_DEFINITION
        }
      }

      this.register(new ChatGptProvider(this.host, logger.scoped('chatgpt'), gptDef))
      this.register(new ClaudeProvider(this.host, logger.scoped('claude'), claudeDef))
      this.register(new GeminiProvider(this.host, logger.scoped('gemini'), geminiDef))
    }

    // 2. Optional API Transport Providers
    if (this.credentials) {
      const openAiDef = API_PROVIDER_DEFINITIONS.openai
      this.register(
        new ApiTransportProvider({
          transport: new OpenAiApiTransport(),
          credentials: this.credentials,
          capabilities: openAiDef.capabilities,
          defaultModelId: openAiDef.defaultModelId,
          adapterVersion: openAiDef.adapterVersion,
          log: logger.scoped('openai-provider')
        })
      )

      const anthropicDef = API_PROVIDER_DEFINITIONS.anthropic
      this.register(
        new ApiTransportProvider({
          transport: new AnthropicApiTransport(),
          credentials: this.credentials,
          capabilities: anthropicDef.capabilities,
          defaultModelId: anthropicDef.defaultModelId,
          adapterVersion: anthropicDef.adapterVersion,
          log: logger.scoped('anthropic-provider')
        })
      )

      const googleDef = API_PROVIDER_DEFINITIONS.google
      this.register(
        new ApiTransportProvider({
          transport: new GoogleApiTransport(),
          credentials: this.credentials,
          capabilities: googleDef.capabilities,
          defaultModelId: googleDef.defaultModelId,
          adapterVersion: googleDef.adapterVersion,
          log: logger.scoped('google-provider')
        })
      )

      const openrouterDef = API_PROVIDER_DEFINITIONS.openrouter
      this.register(
        new ApiTransportProvider({
          transport: new OpenRouterApiTransport(),
          credentials: this.credentials,
          capabilities: openrouterDef.capabilities,
          defaultModelId: openrouterDef.defaultModelId,
          adapterVersion: openrouterDef.adapterVersion,
          log: logger.scoped('openrouter-provider')
        })
      )
    }
  }

  register(provider: AIProvider): void {
    this.providers.set(provider.id, provider)
    log.info('Registered AI Provider', {
      id: provider.id,
      name: provider.displayName,
      transport: provider.transport
    })
  }

  get(providerId: string): AIProvider | undefined {
    return this.providers.get(providerId)
  }

  getOrThrow(providerId: string): AIProvider {
    const provider = this.get(providerId)
    if (!provider) {
      throw new Error(`AI Provider '${providerId}' is not registered.`)
    }
    return provider
  }

  list(): AIProvider[] {
    return Array.from(this.providers.values())
  }

  getCapabilities(providerId: string): ProviderCapabilities {
    const provider = this.get(providerId)
    return provider ? provider.getCapabilities() : BASE_CAPABILITIES
  }

  getModelCapabilities(providerId: string, _modelId?: string): ProviderCapabilities {
    return this.getCapabilities(providerId)
  }

  async getModels(providerId: string): Promise<AiModelOption[]> {
    const provider = this.get(providerId)
    if (!provider) return []
    try {
      return await provider.listModels()
    } catch {
      return []
    }
  }

  async getProviderStatus(providerId: string): Promise<AiProviderStatus | null> {
    const provider = this.get(providerId)
    if (!provider) return null

    const pres = providerPresentation(provider.id)
    const caps = provider.getCapabilities()
    let models: AiModelOption[] = []
    try {
      models = await provider.listModels()
    } catch {
      // ignore
    }

    let sessionStatus
    try {
      sessionStatus = await provider.getSessionStatus()
    } catch {
      sessionStatus = {
        state: (provider.isConnected() ? 'connected' : 'disconnected') as any,
        checkedAt: Date.now()
      }
    }

    const updateStatus = this.updates?.getStatus(provider.id)
    const hasStoredKey =
      provider.transport === 'api' && this.credentials
        ? await this.credentials.hasKey(provider.id)
        : undefined

    return {
      providerId: provider.id,
      displayName: provider.displayName,
      shortName: pres.shortName,
      color: pres.color,
      transport: provider.transport,
      state: sessionStatus.state,
      connected: sessionStatus.state === 'connected',
      capabilities: caps,
      lastVerifiedAt: sessionStatus.checkedAt,
      models,
      adapterVersion: provider.adapterVersion,
      updateAvailable: Boolean(updateStatus?.availableVersion),
      integrationOutdated: Boolean(sessionStatus.integrationOutdated),
      hasStoredKey
    }
  }

  async getAllStatuses(): Promise<AiProviderStatus[]> {
    const statuses: AiProviderStatus[] = []
    for (const provider of this.providers.values()) {
      const s = await this.getProviderStatus(provider.id)
      if (s) statuses.push(s)
    }
    return statuses
  }

  dispose(): void {
    for (const provider of this.providers.values()) {
      try {
        provider.dispose()
      } catch (err) {
        log.warn('Error disposing provider', { id: provider.id, err: String(err) })
      }
    }
    this.providers.clear()
  }
}
