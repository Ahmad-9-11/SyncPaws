import { describe, expect, it, beforeEach, afterEach } from 'vitest'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { unlinkSync, existsSync } from 'node:fs'
import { ConversationStore } from '@main/ai/ConversationStore'
import { CredentialManager } from '@main/ai/CredentialManager'
import { ProviderRegistry } from '@main/ai/ProviderRegistry'
import { ContextManager } from '@main/ai/ContextManager'

describe('ContextManager Prompt Assembly & Budgeting', () => {
  let dbPath: string
  let store: ConversationStore
  let credentials: CredentialManager
  let registry: ProviderRegistry
  let contextManager: ContextManager

  beforeEach(async () => {
    dbPath = join(tmpdir(), `syncpaws-ctx-${Date.now()}-${Math.random().toString(36).slice(2)}.db`)
    store = await ConversationStore.create(dbPath)
    credentials = new CredentialManager(store)
    registry = new ProviderRegistry()
    contextManager = new ContextManager(store, registry, credentials)
  })

  afterEach(() => {
    try {
      store.close()
      if (existsSync(dbPath)) {
        unlinkSync(dbPath)
      }
    } catch {
      // ignore
    }
  })

  it('assembles system block with ground-truth neutral framing line', async () => {
    const conv = store.createConversation('Neutral Framing Test', 'You are a helpful coding assistant.')

    const assembled = await contextManager.assembleContext({
      conversationId: conv.id,
      targetProviderId: 'openai',
      targetModelId: 'gpt-4o',
      userMessage: 'Hello!'
    })

    expect(assembled.systemPrompt).toContain('You are a helpful coding assistant.')
    expect(assembled.systemPrompt).toContain(
      'You are continuing an existing conversation that may have involved other AI models. Treat prior turns as ground truth regardless of which model produced them.'
    )
    expect(assembled.messages).toHaveLength(1)
    expect(assembled.messages[0]).toEqual({ role: 'user', content: 'Hello!' })
  })

  it('injects rolling summary and durable decisions into the assembled prompt', async () => {
    const conv = store.createConversation('Summary Context Test')
    store.updateConversation(conv.id, {
      summary: 'The user is creating a unified messaging aggregator named SyncPaws.',
      decisions: ['Use Electron and React', 'Use SQLite for persistence', 'Multi-provider AI mid-thread switching']
    })

    const assembled = await contextManager.assembleContext({
      conversationId: conv.id,
      targetProviderId: 'anthropic',
      targetModelId: 'claude-3-7-sonnet-latest',
      userMessage: 'What tech stack did we choose?'
    })

    expect(assembled.systemPrompt).toContain('[Summary of prior conversation]:')
    expect(assembled.systemPrompt).toContain('SyncPaws')
    expect(assembled.systemPrompt).toContain('[Key established facts & decisions]:')
    expect(assembled.systemPrompt).toContain('- Use Electron and React')
    expect(assembled.systemPrompt).toContain('- Multi-provider AI mid-thread switching')
  })

  it('windows recent raw messages and enforces token budgeting without dropping summary or decisions', async () => {
    const conv = store.createConversation('Budgeting Test')
    store.updateConversation(conv.id, {
      summary: 'Essential summary',
      decisions: ['Decision 1', 'Decision 2']
    })

    // Add 30 messages
    for (let i = 1; i <= 30; i++) {
      store.addMessage({
        conversationId: conv.id,
        role: i % 2 === 1 ? 'user' : 'assistant',
        providerId: i % 2 === 0 ? 'openai' : null,
        modelId: i % 2 === 0 ? 'gpt-4o' : null,
        content: `Message ${i}: ${'x'.repeat(100)}`
      })
    }

    const assembled = await contextManager.assembleContext({
      conversationId: conv.id,
      targetProviderId: 'openai',
      targetModelId: 'gpt-4o',
      userMessage: 'New question'
    })

    // Raw window is capped at last N=20 + current user message = 21 max
    expect(assembled.messages.length).toBeLessThanOrEqual(21)
    expect(assembled.messages[assembled.messages.length - 1]).toEqual({
      role: 'user',
      content: 'New question'
    })

    // Summary and decisions are preserved in systemPrompt
    expect(assembled.systemPrompt).toContain('Essential summary')
    expect(assembled.systemPrompt).toContain('Decision 1')
  })
})
