import { describe, expect, it, beforeEach, afterEach } from 'vitest'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { unlinkSync, existsSync } from 'node:fs'
import { ConversationStore } from '@main/ai/ConversationStore'

describe('ConversationStore SQLite Persistence', () => {
  let dbPath: string
  let store: ConversationStore

  beforeEach(async () => {
    dbPath = join(tmpdir(), `syncpaws-test-${Date.now()}-${Math.random().toString(36).slice(2)}.db`)
    store = await ConversationStore.create(dbPath)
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

  it('creates and lists conversations with correct defaults', () => {
    const conv1 = store.createConversation('First Chat', 'Custom instructions')
    expect(conv1.id).toBeDefined()
    expect(conv1.title).toBe('First Chat')
    expect(conv1.systemInstructions).toBe('Custom instructions')

    const list = store.listConversations()
    expect(list).toHaveLength(1)
    expect(list[0].id).toBe(conv1.id)
    expect(list[0].messageCount).toBe(0)
  })

  it('adds messages from multiple providers in the same unbroken thread', () => {
    const conv = store.createConversation('Multi-Provider Thread')

    // Message 1: User message
    const msg1 = store.addMessage({
      conversationId: conv.id,
      role: 'user',
      content: 'Hello, what is your name?'
    })
    expect(msg1.role).toBe('user')

    // Message 2: OpenAI GPT-4o reply
    const msg2 = store.addMessage({
      conversationId: conv.id,
      role: 'assistant',
      providerId: 'openai',
      modelId: 'gpt-4o',
      content: 'I am GPT-4o from OpenAI.'
    })
    expect(msg2.providerId).toBe('openai')
    expect(msg2.modelId).toBe('gpt-4o')

    // Message 3: User follow-up
    store.addMessage({
      conversationId: conv.id,
      role: 'user',
      content: 'Can Claude summarize this?'
    })

    // Message 4: Anthropic Claude 3.7 Sonnet reply
    const msg4 = store.addMessage({
      conversationId: conv.id,
      role: 'assistant',
      providerId: 'anthropic',
      modelId: 'claude-3-7-sonnet-latest',
      content: 'I am Claude 3.7 Sonnet from Anthropic.'
    })
    expect(msg4.providerId).toBe('anthropic')
    expect(msg4.modelId).toBe('claude-3-7-sonnet-latest')

    // Message 5: Google Gemini reply
    const msg5 = store.addMessage({
      conversationId: conv.id,
      role: 'assistant',
      providerId: 'gemini',
      modelId: 'gemini-2.0-flash',
      content: 'I am Gemini 2.0 Flash from Google.'
    })
    expect(msg5.providerId).toBe('gemini')

    // Verify entire continuous thread is returned in exact chronological order
    const detail = store.getConversation(conv.id)
    expect(detail).not.toBeNull()
    expect(detail!.messages).toHaveLength(5)
    expect(detail!.messages[0].content).toBe('Hello, what is your name?')
    expect(detail!.messages[1].providerId).toBe('openai')
    expect(detail!.messages[3].providerId).toBe('anthropic')
    expect(detail!.messages[4].providerId).toBe('gemini')

    // Verify summary reflects last model and provider
    const summaries = store.listConversations()
    expect(summaries[0].messageCount).toBe(5)
    expect(summaries[0].lastProviderId).toBe('gemini')
    expect(summaries[0].lastModelId).toBe('gemini-2.0-flash')
  })

  it('persists data across store close and re-open (app restart)', async () => {
    const conv = store.createConversation('Restart Test')
    store.addMessage({
      conversationId: conv.id,
      role: 'user',
      content: 'Persisted before close'
    })
    store.addMessage({
      conversationId: conv.id,
      role: 'assistant',
      providerId: 'openrouter',
      modelId: 'meta-llama/llama-3.3-70b-instruct',
      content: 'Saved in SQLite database.'
    })

    // Store credential
    store.saveCredential('openai', Buffer.from('secret-key-bytes'), 'Main Key')

    // Close database connection
    store.close()

    // Reopen database with new instance pointing to same file
    const reopenedStore = await ConversationStore.create(dbPath)
    const list = reopenedStore.listConversations()
    expect(list).toHaveLength(1)
    expect(list[0].title).toBe('Restart Test')
    expect(list[0].messageCount).toBe(2)

    const detail = reopenedStore.getConversation(conv.id)
    expect(detail).not.toBeNull()
    expect(detail!.messages).toHaveLength(2)
    expect(detail!.messages[1].providerId).toBe('openrouter')
    expect(detail!.messages[1].content).toBe('Saved in SQLite database.')

    // Credential persisted
    const cred = reopenedStore.getCredential('openai')
    expect(cred).not.toBeNull()
    expect(cred!.encryptedKey.toString()).toBe('secret-key-bytes')
    expect(cred!.label).toBe('Main Key')

    reopenedStore.close()
  })

  it('deletes conversation and cascades delete to all child messages', () => {
    const conv = store.createConversation('To Delete')
    store.addMessage({
      conversationId: conv.id,
      role: 'user',
      content: 'Msg 1'
    })
    store.addMessage({
      conversationId: conv.id,
      role: 'assistant',
      content: 'Msg 2'
    })

    expect(store.getMessageCount(conv.id)).toBe(2)

    store.deleteConversation(conv.id)

    expect(store.getConversation(conv.id)).toBeNull()
    expect(store.listConversations()).toHaveLength(0)
    expect(store.getMessageCount(conv.id)).toBe(0)
  })

  it('updates rolling summary and decision facts', () => {
    const conv = store.createConversation('Summary Test')
    store.updateConversation(conv.id, {
      summary: 'User is developing a React Native app.',
      decisions: ['Use TypeScript', 'Target iOS and Android']
    })

    const detail = store.getConversation(conv.id)
    expect(detail!.summary).toBe('User is developing a React Native app.')
    expect(detail!.decisions).toEqual(['Use TypeScript', 'Target iOS and Android'])
  })
})
