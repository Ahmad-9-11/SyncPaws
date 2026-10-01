import { describe, expect, it } from 'vitest'
import { ProviderRegistry } from '@main/ai/ProviderRegistry'
import { CHATGPT_CAPABILITIES, CHATGPT_ADAPTER_VERSION } from '@main/ai/providers/chatgpt/adapter'
import { CLAUDE_CAPABILITIES, CLAUDE_ADAPTER_VERSION } from '@main/ai/providers/claude/adapter'
import { GEMINI_CAPABILITIES, GEMINI_ADAPTER_VERSION } from '@main/ai/providers/gemini/adapter'
import { OpenAiApiTransport, OPENAI_DEFAULT_MODELS } from '@main/ai/providers/api/transports/openai'
import { AnthropicApiTransport } from '@main/ai/providers/api/transports/anthropic'
import { GoogleApiTransport, GEMINI_DEFAULT_MODELS } from '@main/ai/providers/api/transports/google'
import { OpenRouterApiTransport } from '@main/ai/providers/api/transports/openrouter'

describe('AI Provider Registry and Adapters', () => {
  it('declares capability metadata and versions for web session providers', () => {
    expect(CHATGPT_CAPABILITIES.supportsStreaming).toBe(true)
    expect(CHATGPT_CAPABILITIES.approxContextWindow).toBeGreaterThan(0)
    expect(CHATGPT_ADAPTER_VERSION).toBe('1.0.0')

    expect(CLAUDE_CAPABILITIES.supportsStreaming).toBe(true)
    expect(CLAUDE_CAPABILITIES.approxContextWindow).toBeGreaterThan(0)
    expect(CLAUDE_ADAPTER_VERSION).toBe('1.0.0')

    expect(GEMINI_CAPABILITIES.supportsStreaming).toBe(true)
    expect(GEMINI_CAPABILITIES.approxContextWindow).toBeGreaterThan(0)
    expect(GEMINI_ADAPTER_VERSION).toBe('1.0.0')
  })

  it('lists default models for each API transport', async () => {
    const openai = new OpenAiApiTransport()
    const openaiModels = await openai.listModels('')
    expect(openaiModels.length).toBeGreaterThan(0)
    expect(openaiModels.some((m) => m.modelId === 'gpt-4o')).toBe(true)
    expect(OPENAI_DEFAULT_MODELS.length).toBeGreaterThan(0)

    const anthropic = new AnthropicApiTransport()
    const anthropicModels = await anthropic.listModels('')
    expect(anthropicModels.length).toBeGreaterThan(0)
    expect(anthropicModels.some((m) => m.modelId === 'claude-3-7-sonnet-latest')).toBe(true)

    const google = new GoogleApiTransport()
    const googleModels = await google.listModels('')
    expect(googleModels.length).toBeGreaterThan(0)
    expect(googleModels.some((m) => m.modelId === 'gemini-2.0-flash')).toBe(true)
    expect(GEMINI_DEFAULT_MODELS.length).toBeGreaterThan(0)

    const openrouter = new OpenRouterApiTransport()
    const openrouterModels = await openrouter.listModels('')
    expect(openrouterModels.length).toBeGreaterThan(0)
    expect(openrouterModels.some((m) => m.modelId.includes('claude') || m.modelId.includes('llama'))).toBe(true)
  })

  it('provides capability metadata via registry', () => {
    const registry = new ProviderRegistry()
    const caps = registry.getCapabilities('chatgpt')
    expect(caps.supportsStreaming).toBe(true)
  })
})
