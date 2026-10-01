/**
 * AI Module IPC Handlers.
 *
 * Implements the IPC contract for:
 *   - ai:conversations:list, create, get, delete
 *   - ai:providers:list, connect, disconnect, revealLogin, clearSessionData, checkUpdates, applyUpdate
 *   - ai:memory:get, clearConversation, clearAll, deleteEntry
 *   - ai:message:send (streamed token chunks + multi-provider handoff persistence)
 */
import { ipcMain } from 'electron'
import {
  Invoke,
  Events,
  type InvokeRequest,
  type InvokeResponse,
  type InvokeChannel,
  type AiConnectProviderRequest,
  type AiConnectProviderResponse,
  type AiSendMessageRequest
} from '@shared/ipc-channels'
import type { ConversationStore } from './ConversationStore'
import type { CredentialManager } from './CredentialManager'
import type { ContextManager } from './ContextManager'
import type { ProviderRegistry } from './ProviderRegistry'
import type { AiSessionHost } from './session/ai-session-host'
import type { AiAuthBridge } from './session/ai-auth-bridge'
import type { IntegrationManager } from './updates/IntegrationManager'
import { toProviderError } from './errors'
import { logger } from '@main/logger'

const log = logger.scoped('ai-ipc')

export interface AiIpcDeps {
  store: ConversationStore
  credentials: CredentialManager
  context: ContextManager
  registry: ProviderRegistry
  host?: AiSessionHost
  authBridge?: AiAuthBridge
  updates?: IntegrationManager
  broadcast: <T>(channel: string, payload: T) => void
}

function handle<C extends InvokeChannel>(
  channel: C,
  fn: (req: InvokeRequest<C>) => InvokeResponse<C> | Promise<InvokeResponse<C>>
): void {
  ipcMain.handle(channel, (_event, req) => fn(req as InvokeRequest<C>))
}

export function registerAiIpc(deps: AiIpcDeps): void {
  const { store, credentials, context, registry, updates, broadcast } = deps

  const broadcastProvidersChanged = async (): Promise<void> => {
    try {
      const statuses = await registry.getAllStatuses()
      broadcast(Events.AiProvidersChanged, statuses)
    } catch (err) {
      log.warn('Failed to broadcast provider statuses', { err: String(err) })
    }
  }

  // --- Conversations CRUD ---------------------------------------------------

  handle(Invoke.AiConversationsList, () => {
    return store.listConversations()
  })

  handle(Invoke.AiConversationsCreate, (req) => {
    return store.createConversation(req?.title ?? 'New Conversation', req?.systemInstructions)
  })

  handle(Invoke.AiConversationsGet, (req) => {
    return store.getConversation(req.conversationId)
  })

  handle(Invoke.AiConversationsDelete, (req) => {
    store.deleteConversation(req.conversationId)
  })

  // --- Provider Credentials & Sessions --------------------------------------

  handle(Invoke.AiProvidersList, async () => {
    return await registry.getAllStatuses()
  })

  handle(
    Invoke.AiProvidersConnect,
    async (req: AiConnectProviderRequest): Promise<AiConnectProviderResponse> => {
      const provider = registry.get(req.providerId)
      if (!provider) {
        return { ok: false, error: `Unknown provider: ${req.providerId}` }
      }

      try {
        if (provider.transport === 'api') {
          const key = req.apiKey?.trim()
          if (!key) {
            return { ok: false, error: 'API key is required.' }
          }
          await credentials.setKey(req.providerId, key, req.label)
        } else if (req.sessionToken || req.cookieString) {
          if (deps.authBridge) {
            await deps.authBridge.applySession(req.providerId, {
              token: req.sessionToken?.trim(),
              cookieString: req.cookieString?.trim()
            })
          }
        }

        // Perform connection probe
        const sessionStatus = await provider.connect({ interactive: req.interactive ?? false })
        if (sessionStatus.state === 'connected') {
          store.recordProviderConnection(provider.id)
        }

        const models = await provider.listModels()
        const status = await registry.getProviderStatus(provider.id)

        void broadcastProvidersChanged()

        return {
          ok: sessionStatus.state === 'connected',
          error: sessionStatus.state !== 'connected' ? sessionStatus.detail : undefined,
          models,
          status: status ?? undefined
        }
      } catch (err) {
        const error = toProviderError(err, req.providerId)
        return { ok: false, error: error.userMessage }
      }
    }
  )

  handle(Invoke.AiProvidersDisconnect, async (req) => {
    const provider = registry.get(req.providerId)
    if (provider) {
      await provider.disconnect()
      if (provider.transport === 'api') {
        await credentials.deleteKey(req.providerId)
      }
      void broadcastProvidersChanged()
    }
  })

  handle(Invoke.AiProvidersRevealLogin, async (req) => {
    if (deps.host) {
      deps.host.revealForLogin(req.providerId)
    } else if (deps.authBridge) {
      await deps.authBridge.openInChrome(req.providerId)
    }
  })

  handle(Invoke.AiProvidersClearSessionData, async (req) => {
    const provider = registry.get(req.providerId)
    if (provider) {
      await provider.clearSessionData()
    }
    store.deleteProviderConnection(req.providerId)
    store.clearProviderThreads(req.providerId)
    void broadcastProvidersChanged()
  })

  handle(Invoke.AiProvidersCheckUpdates, async () => {
    if (updates) {
      return await updates.checkForUpdates()
    }
    return []
  })

  handle(Invoke.AiProvidersApplyUpdate, async (req) => {
    if (updates) {
      const status = await updates.install(req.providerId)
      void broadcastProvidersChanged()
      return status.source === 'updated'
    }
    return false
  })

  // --- Memory Controls ------------------------------------------------------

  handle(Invoke.AiMemoryGet, (req) => {
    const conv = store.getConversation(req.conversationId)
    return conv?.memory ?? null
  })

  handle(Invoke.AiMemoryClearConversation, (req) => {
    store.clearConversationMemory(req.conversationId)
  })

  handle(Invoke.AiMemoryClearAll, () => {
    store.clearAllConversationMemory()
    store.clearGlobalMemory()
  })

  handle(Invoke.AiMemoryDeleteEntry, (req) => {
    store.deleteConversationMemoryEntry(req.conversationId, req.category, req.entryId)
  })

  // --- Send & Streaming Message ---------------------------------------------

  handle(Invoke.AiMessageSend, async (req: AiSendMessageRequest) => {
    const { conversationId, providerId, modelId, text, requestId } = req

    if (!text?.trim()) {
      return { ok: false, requestId }
    }

    // 1. Immediately persist user message to SQLite DB
    store.addMessage({
      conversationId,
      role: 'user',
      content: text
    })

    // 2. Start streaming turn in background
    setImmediate(async () => {
      try {
        const provider = registry.get(providerId)
        if (!provider) {
          broadcast(Events.AiMessageError, {
            requestId,
            error: `Provider '${providerId}' not found.`
          })
          return
        }

        // Verify or warm session
        if (!provider.isConnected()) {
          const check = await provider.connect({ interactive: false })
          if (check.state !== 'connected') {
            broadcast(Events.AiMessageError, {
              requestId,
              error:
                check.detail ||
                `${provider.displayName} is not connected. Please connect or switch to another AI.`,
              code: 'NOT_AUTHENTICATED',
              providerId,
              needsReconnect: true
            })
            return
          }
        }

        // 3. Assemble neutral context package with structured memory & budgeting
        const assembled = await context.assembleContext({
          conversationId,
          targetProviderId: providerId,
          targetModelId: modelId,
          userMessage: text
        })

        // Find existing external conversation/thread ID if any
        const providerSessions = store.getProviderSessions(conversationId)
        const sessionLink = providerSessions.find((s) => s.providerId === providerId)
        const externalConversationId = sessionLink?.externalConversationId ?? null

        // 4. Stream response from provider
        let fullResponse = ''
        let reportedModelId: string | null = modelId || null
        let newExternalId: string | null = null

        const stream = provider.streamResponse({
          context: assembled.package,
          modelId,
          externalConversationId
        })

        for await (const event of stream) {
          if (event.type === 'delta') {
            fullResponse += event.text
            broadcast(Events.AiMessageStream, { requestId, chunk: event.text })
          } else if (event.type === 'model') {
            reportedModelId = event.modelId
          } else if (event.type === 'conversation') {
            newExternalId = event.externalConversationId
          } else if (event.type === 'done') {
            if (!fullResponse && event.content) {
              fullResponse = event.content
            }
          }
        }

        // 5. Persist assistant reply to SQLite store
        const isHandoff = assembled.package.isHandoff
        const handoffFrom = isHandoff ? assembled.package.previousProviderId : null

        const finalMessage = store.addMessage({
          conversationId,
          role: 'assistant',
          content: fullResponse,
          providerId,
          modelId: reportedModelId,
          handoffFrom
        })

        // 6. Record turn against conversation providers
        store.recordProviderTurn({
          conversationId,
          providerId,
          externalConversationId: newExternalId ?? externalConversationId
        })

        // Update active provider & model
        store.updateConversation(conversationId, {
          activeProviderId: providerId,
          activeModelId: reportedModelId
        })

        // 7. Broadcast done event with final message row
        broadcast(Events.AiMessageDone, {
          requestId,
          message: finalMessage
        })

        // 8. Trigger background summarizer if threshold reached
        void context.triggerBackgroundSummarization(conversationId)
      } catch (err: any) {
        log.error('AI message send streaming error', { requestId, err: String(err) })
        const error = toProviderError(err, providerId)
        broadcast(Events.AiMessageError, {
          requestId,
          error: error.userMessage,
          code: error.code,
          providerId,
          needsReconnect: error.needsReconnect
        })
      }
    })

    return { ok: true, requestId }
  })
}
