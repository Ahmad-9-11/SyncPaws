/**
 * OpenAI Provider Adapter.
 *
 * Implements the API transport contract against OpenAI's official REST API with
 * SSE streaming. Entirely optional: SyncPaws' default path is the user's own
 * logged-in web session, and this exists so pre-existing API keys keep working.
 */
import type { ApiModelInfo, ApiSendParams, ApiSendResult, ApiTransportAdapter } from './types'
import { logger } from '@main/logger'

const log = logger.scoped('openai-adapter')

export const OPENAI_DEFAULT_MODELS: ApiModelInfo[] = [
  {
    providerId: 'openai',
    modelId: 'gpt-4o',
    displayName: 'GPT-4o',
    capabilities: {
      vision: true,
      toolCalling: true,
      imageGeneration: true,
      reasoning: false,
      longContext: true,
      contextWindow: 128000
    }
  },
  {
    providerId: 'openai',
    modelId: 'gpt-4o-mini',
    displayName: 'GPT-4o mini',
    capabilities: {
      vision: true,
      toolCalling: true,
      imageGeneration: false,
      reasoning: false,
      longContext: true,
      contextWindow: 128000
    }
  },
  {
    providerId: 'openai',
    modelId: 'o1',
    displayName: 'o1',
    capabilities: {
      vision: true,
      toolCalling: true,
      imageGeneration: false,
      reasoning: true,
      longContext: true,
      contextWindow: 200000
    }
  },
  {
    providerId: 'openai',
    modelId: 'o3-mini',
    displayName: 'o3-mini',
    capabilities: {
      vision: false,
      toolCalling: true,
      imageGeneration: false,
      reasoning: true,
      longContext: true,
      contextWindow: 200000
    }
  },
  {
    providerId: 'openai',
    modelId: 'gpt-4-turbo',
    displayName: 'GPT-4 Turbo',
    capabilities: {
      vision: true,
      toolCalling: true,
      imageGeneration: false,
      reasoning: false,
      longContext: true,
      contextWindow: 128000
    }
  }
]

function formatOpenAIError(status: number, errorText: string): string {
  try {
    const parsed = JSON.parse(errorText) as {
      error?: { message?: string; code?: string; type?: string }
    }
    if (parsed?.error) {
      const code = parsed.error.code || parsed.error.type
      const msg = parsed.error.message || ''
      if (code === 'insufficient_quota' || msg.includes('quota') || msg.includes('billing')) {
        return `You exceeded your current OpenAI API quota. Please check your credit balance at platform.openai.com/billing, or switch models (e.g. Gemini, Claude, or OpenRouter).`
      }
      if (status === 401 || code === 'invalid_api_key') {
        return `Invalid OpenAI API key. Please verify your API key in Settings.`
      }
      if (status === 429) {
        return `OpenAI rate limit reached: ${msg}`
      }
      if (msg) return msg
    }
  } catch {
    // raw string
  }
  return `OpenAI API error (${status}): ${errorText}`
}

export class OpenAiApiTransport implements ApiTransportAdapter {
  readonly id = 'openai'
  readonly displayName = 'OpenAI API'

  async validateKey(apiKey: string): Promise<boolean> {
    try {
      const res = await fetch('https://api.openai.com/v1/models', {
        headers: {
          Authorization: `Bearer ${apiKey.trim()}`
        }
      })
      return res.ok
    } catch (err) {
      log.warn('OpenAI key validation error', { err: String(err) })
      return false
    }
  }

  async listModels(apiKey: string): Promise<ApiModelInfo[]> {
    if (!apiKey?.trim()) return OPENAI_DEFAULT_MODELS
    try {
      const res = await fetch('https://api.openai.com/v1/models', {
        headers: {
          Authorization: `Bearer ${apiKey.trim()}`
        }
      })
      if (!res.ok) return OPENAI_DEFAULT_MODELS

      const data = (await res.json()) as { data?: { id: string }[] }
      if (!data.data || !Array.isArray(data.data)) return OPENAI_DEFAULT_MODELS

      // Surface official flagship web models rather than dozens of dated API snapshots
      const flagshipIds = new Set(['gpt-4o', 'gpt-4o-mini', 'o1', 'o1-mini', 'o3-mini', 'chatgpt-4o-latest'])
      const chatModels = data.data
        .filter((m) => flagshipIds.has(m.id))
        .map((m) => ({
          providerId: 'openai',
          modelId: m.id,
          displayName: m.id === 'gpt-4o' ? 'GPT-4o' : m.id === 'gpt-4o-mini' ? 'GPT-4o mini' : m.id === 'o1' ? 'o1' : m.id,
          capabilities: {
            vision: true,
            toolCalling: true,
            imageGeneration: false,
            reasoning: m.id.startsWith('o1') || m.id.startsWith('o3'),
            longContext: true,
            contextWindow: m.id.startsWith('o') ? 200000 : 128000
          }
        }))

      return chatModels.length > 0 ? chatModels : OPENAI_DEFAULT_MODELS
    } catch (err) {
      log.warn('Error fetching OpenAI models, using defaults', { err: String(err) })
      return OPENAI_DEFAULT_MODELS
    }
  }

  async sendMessage(params: ApiSendParams): Promise<ApiSendResult> {
    const isReasoning = params.modelId.startsWith('o1') || params.modelId.startsWith('o3')

    const messages = isReasoning
      ? [
          { role: 'user', content: `[System Instructions]: ${params.systemPrompt}` },
          ...params.messages.map((m) => ({ role: m.role, content: m.content }))
        ]
      : [
          { role: 'system', content: params.systemPrompt },
          ...params.messages.map((m) => ({ role: m.role, content: m.content }))
        ]

    const body: Record<string, unknown> = {
      model: params.modelId,
      messages
    }

    if (!isReasoning) {
      body.temperature = 0.7
    }

    const res = await fetch('https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${params.apiKey.trim()}`
      },
      body: JSON.stringify(body)
    })

    if (!res.ok) {
      const errorText = await res.text()
      log.error('OpenAI sendMessage failed', { status: res.status, errorText })
      throw new Error(formatOpenAIError(res.status, errorText))
    }

    const json = (await res.json()) as {
      choices?: { message?: { content?: string } }[]
      usage?: { prompt_tokens?: number; completion_tokens?: number }
    }

    const content = json.choices?.[0]?.message?.content ?? ''
    const usage = json.usage
      ? {
          inputTokens: json.usage.prompt_tokens ?? 0,
          outputTokens: json.usage.completion_tokens ?? 0
        }
      : undefined

    return { content, usage }
  }

  async *streamMessage(params: ApiSendParams): AsyncIterable<string> {
    const isReasoning = params.modelId.startsWith('o1') || params.modelId.startsWith('o3')

    const messages = isReasoning
      ? [
          { role: 'user', content: `[System Instructions]: ${params.systemPrompt}` },
          ...params.messages.map((m) => ({ role: m.role, content: m.content }))
        ]
      : [
          { role: 'system', content: params.systemPrompt },
          ...params.messages.map((m) => ({ role: m.role, content: m.content }))
        ]

    const body: Record<string, unknown> = {
      model: params.modelId,
      messages,
      stream: true
    }

    if (!isReasoning) {
      body.temperature = 0.7
    }

    const res = await fetch('https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${params.apiKey.trim()}`
      },
      body: JSON.stringify(body)
    })

    if (!res.ok) {
      const errorText = await res.text()
      log.error('OpenAI streamMessage failed', { status: res.status, errorText })
      throw new Error(formatOpenAIError(res.status, errorText))
    }

    if (!res.body) {
      throw new Error('OpenAI returned empty response body')
    }

    const reader = res.body.getReader()
    const decoder = new TextDecoder('utf-8')
    let buffer = ''

    try {
      while (true) {
        const { done, value } = await reader.read()
        if (done) break

        buffer += decoder.decode(value, { stream: true })
        const lines = buffer.split('\n')
        buffer = lines.pop() ?? ''

        for (const line of lines) {
          const trimmed = line.trim()
          if (!trimmed || trimmed.startsWith(':')) continue
          if (trimmed === 'data: [DONE]') return

          if (trimmed.startsWith('data: ')) {
            const dataStr = trimmed.slice(6)
            try {
              const parsed = JSON.parse(dataStr) as {
                choices?: { delta?: { content?: string } }[]
              }
              const chunk = parsed.choices?.[0]?.delta?.content
              if (chunk) {
                params.onToken?.(chunk)
                yield chunk
              }
            } catch {
              // ignore malformed SSE line
            }
          }
        }
      }
    } finally {
      reader.releaseLock()
    }
  }
}
