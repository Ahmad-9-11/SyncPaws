/**
 * ContextManager — Provider-neutral prompt assembly and token budget manager.
 *
 * Coordinates neutral context assembly via ContextBuilder and handles
 * background distillation of conversation summaries and durable decisions.
 */
import { randomUUID } from 'node:crypto'
import type { ConversationStore } from './ConversationStore'
import type { ProviderRegistry } from './ProviderRegistry'
import type { CredentialManager } from './CredentialManager'
import type {
  AiChatMessage,
  ContextPackage,
  MemorySummary,
  MemoryEntry
} from '@shared/types'
import {
  buildContextPackage,
  renderApiTranscript,
  renderContextPackage
} from './ContextBuilder'
import { logger } from '@main/logger'

const log = logger.scoped('context-manager')

export const NEUTRAL_FRAMING =
  'You are continuing an existing conversation that may have involved other AI models. Treat prior turns as ground truth regardless of which model produced them.'

export interface AssembledContext {
  package: ContextPackage
  systemPrompt: string
  messages: AiChatMessage[]
  webSessionPrompt: string
}

export class ContextManager {
  private readonly store: ConversationStore
  private readonly registry: ProviderRegistry
  private readonly activeSummaries = new Set<string>()

  constructor(
    store: ConversationStore,
    registry: ProviderRegistry,
    _credentials?: CredentialManager
  ) {
    this.store = store
    this.registry = registry
  }

  /**
   * Estimates token count from string (rule of thumb: ~4 characters per token).
   */
  estimateTokens(text: string): number {
    return Math.ceil((text?.length ?? 0) / 4)
  }

  /**
   * Assembles the provider-neutral ContextPackage, system prompt and budgeted message array.
   */
  async assembleContext(params: {
    conversationId: string
    targetProviderId: string
    targetModelId?: string | null
    userMessage: string
  }): Promise<AssembledContext> {
    const conv = this.store.getConversation(params.conversationId)
    if (!conv) {
      throw new Error(`Conversation not found: ${params.conversationId}`)
    }

    const capabilities = this.registry.getCapabilities(params.targetProviderId)
    const globalMemory = this.store.listGlobalMemory()

    // 1. Build neutral ContextPackage
    const pkg = buildContextPackage({
      conversation: conv,
      messages: conv.messages,
      userMessage: params.userMessage,
      targetProviderId: params.targetProviderId,
      capabilities,
      globalMemory
    })

    // 2. Build system prompt (for API or reference) with neutral framing + memory
    const systemParts: string[] = []
    if (conv.systemInstructions?.trim()) {
      systemParts.push(conv.systemInstructions.trim())
    }
    systemParts.push(NEUTRAL_FRAMING)

    if (pkg.summaries.length > 0) {
      systemParts.push(`\n[Summary of prior conversation]:\n${pkg.summaries.join('\n')}`)
    }

    if (pkg.importantDecisions.length > 0) {
      const bullets = pkg.importantDecisions.map((d) => `- ${d}`).join('\n')
      systemParts.push(`\n[Key established facts & decisions]:\n${bullets}`)
    }

    const systemPrompt = systemParts.join('\n\n')

    // 3. API message turns with attribution
    const messages = renderApiTranscript(pkg)

    // 4. Web session single continuation prompt
    const webSessionPrompt = renderContextPackage(pkg)

    return {
      package: pkg,
      systemPrompt,
      messages,
      webSessionPrompt
    }
  }

  /**
   * Triggers asynchronous background summarization if conversation has accumulated > 20 messages.
   * Does NOT block user-facing responses.
   */
  async triggerBackgroundSummarization(conversationId: string): Promise<void> {
    if (this.activeSummaries.has(conversationId)) return

    const count = this.store.getMessageCount(conversationId)
    if (count <= 20) return

    this.activeSummaries.add(conversationId)

    setImmediate(async () => {
      try {
        await this.runSummarization(conversationId)
      } catch (err) {
        log.warn('Background summarization failed', { conversationId, err: String(err) })
      } finally {
        this.activeSummaries.delete(conversationId)
      }
    })
  }

  private async runSummarization(conversationId: string): Promise<void> {
    const conv = this.store.getConversation(conversationId)
    if (!conv || conv.messages.length <= 15) return

    const olderMessages = conv.messages.slice(0, -10)
    if (olderMessages.length === 0) return

    // Find any usable provider (web session or connected API)
    const providers = this.registry.list()
    const provider = providers.find((p) => p.isConnected())
    if (!provider) return

    const transcript = olderMessages
      .map((m) => `${m.role.toUpperCase()}: ${m.content}`)
      .join('\n\n')

    const existingSummary = conv.memory.summaries.map((s) => s.text).join('\n')

    const prompt = `You are a background conversation condenser for SyncPaws.
Analyze this past conversation thread:

${transcript}

${existingSummary ? `Existing summary:\n${existingSummary}\n` : ''}

Respond with valid JSON containing:
1. "summary": a single concise paragraph (3-5 sentences) summarizing the main topics, goals, and context.
2. "decisions": an array of 0 to 5 short bullet points (strings) capturing durable facts, chosen stack, agreed approaches, or key constraints.

JSON format:
{"summary": "...", "decisions": ["...", "..."]}`

    try {
      const result = await provider.sendMessage({
        context: {
          conversationId,
          conversationTitle: conv.title,
          targetProviderId: provider.id,
          isHandoff: false,
          userMessage: prompt,
          importantDecisions: [],
          longTermMemory: [],
          projectContext: [],
          preferences: [],
          goals: [],
          unresolvedQuestions: [],
          summaries: [],
          recentMessages: [],
          estimatedTokens: 500
        }
      })

      const cleanJson = result.content.replace(/```json\n?|\n?```/g, '').trim()
      const parsed = JSON.parse(cleanJson) as {
        summary?: string
        decisions?: string[]
      }

      if (parsed.summary?.trim()) {
        const mem = conv.memory
        const summaryEntry: MemorySummary = {
          id: randomUUID(),
          text: parsed.summary.trim(),
          createdAt: Date.now(),
          messageCount: olderMessages.length
        }
        mem.summaries = [summaryEntry]

        if (Array.isArray(parsed.decisions)) {
          const existingText = new Set(mem.importantDecisions.map((d) => d.text.toLowerCase()))
          for (const d of parsed.decisions) {
            if (typeof d === 'string' && d.trim() && !existingText.has(d.trim().toLowerCase())) {
              existingText.add(d.trim().toLowerCase())
              const entry: MemoryEntry = {
                id: randomUUID(),
                text: d.trim(),
                createdAt: Date.now(),
                sourceProviderId: provider.id
              }
              mem.importantDecisions.push(entry)
            }
          }
        }

        this.store.updateConversation(conversationId, {
          memory: mem,
          touch: false
        })
        log.info('Updated background summary and decisions', { conversationId })
      }
    } catch (err) {
      log.warn('Failed to parse summarization response', { err: String(err) })
    }
  }
}
