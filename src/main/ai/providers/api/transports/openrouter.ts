/**
 * OpenRouter Provider Adapter.
 *
 * Implements the API transport contract against OpenRouter's unified multi-model
 * API. Entirely optional: SyncPaws' default path is the user's own logged-in web
 * session, and this exists so pre-existing API keys keep working.
 */
import type { ApiModelInfo, ApiSendParams, ApiSendResult, ApiTransportAdapter } from './types'
import { logger } from '@main/logger'

const log = logger.scoped('openrouter-adapter')

const DEFAULT_MODELS: ApiModelInfo[] = [
  {
    providerId: 'openrouter',
    modelId: 'meta-llama/llama-3.3-70b-instruct',
    displayName: 'Llama 3.3 70B',
    capabilities: {
      vision: false,
      toolCalling: true,
      imageGeneration: false,
      reasoning: false,
      longContext: true,
      contextWindow: 128000
    }
  },
  {
    providerId: 'openrouter',
    modelId: 'deepseek/deepseek-r1',
    displayName: 'DeepSeek R1',
    capabilities: {
      vision: false,
      toolCalling: false,
      imageGeneration: false,
      reasoning: true,
      longContext: true,
      contextWindow: 64000
    }
  },
  {
    providerId: 'openrouter',
    modelId: 'deepseek/deepseek-chat',
    displayName: 'DeepSeek V3',
    capabilities: {
      vision: false,
      toolCalling: true,
      imageGeneration: false,
      reasoning: false,
      longContext: true,
      contextWindow: 64000
    }
  },
  {
    providerId: 'openrouter',
    modelId: 'anthropic/claude-3.5-sonnet',
    displayName: 'Claude 3.5 Sonnet (OpenRouter)',
    capabilities: {
      vision: true,
      toolCalling: true,
      imageGeneration: false,
      reasoning: false,
      longContext: true,
      contextWindow: 200000
    }
  },
  {
    providerId: 'openrouter',
    modelId: 'openai/gpt-4o',
    displayName: 'GPT-4o (OpenRouter)',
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
    providerId: 'openrouter',
    modelId: 'mistralai/mistral-large-2407',
    displayName: 'Mistral Large',
    capabilities: {
      vision: false,
      toolCalling: true,
      imageGeneration: false,
      reasoning: false,
      longContext: true,
      contextWindow: 128000
    }
  }
]

function formatOpenRouterError(status: number, errorText: string): string {
  try {
    const parsed = JSON.parse(errorText) as {
      error?: { message?: string; code?: number }
    }
    if (parsed?.error?.message) {
      if (status === 401) {
        return `Invalid OpenRouter API key. Please check your key in Settings.`
      }
      if (status === 402 || parsed.error.message.includes('credits') || parsed.error.message.includes('balance')) {
        return `Insufficient OpenRouter balance. Please add credits at openrouter.ai/credits.`
      }
      return parsed.error.message
    }
  } catch {
    // raw
  }
  return `OpenRouter API error (${status}): ${errorText}`
}

export class OpenRouterApiTransport implements ApiTransportAdapter {
  readonly id = 'openrouter'
  readonly displayName = 'OpenRouter'

  async validateKey(apiKey: string): Promise<boolean> {
    try {
      const res = await fetch('https://openrouter.ai/api/v1/auth/key', {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${apiKey.trim()}`
        }
      })
      return res.ok
    } catch (err) {
      log.warn('OpenRouter key validation error', { err: String(err) })
      return false
    }
  }

  async listModels(apiKey: string): Promise<ApiModelInfo[]> {
    if (!apiKey?.trim()) return DEFAULT_MODELS
    try {
      const res = await fetch('https://openrouter.ai/api/v1/models', {
        headers: { Authorization: `Bearer ${apiKey.trim()}` }
      })
      if (!res.ok) return DEFAULT_MODELS

      const data = (await res.json()) as {
        data?: {
          id: string
          name?: string
          context_length?: number
        }[]
      }
      if (!data.data || !Array.isArray(data.data)) return DEFAULT_MODELS

      // Build model map from API
      const apiModels: ApiModelInfo[] = []
      const defaultIds = new Set(DEFAULT_MODELS.map((m) => m.modelId))

      // Always include curated defaults first with their metadata
      for (const def of DEFAULT_MODELS) {
        apiModels.push(def)
      }

      // Add top other popular models if available
      for (const m of data.data) {
        if (!defaultIds.has(m.id) && apiModels.length < 20) {
          apiModels.push({
            providerId: 'openrouter',
            modelId: m.id,
            displayName: m.name || m.id,
            capabilities: {
              vision: m.id.includes('vision') || m.id.includes('vl'),
              toolCalling: true,
              imageGeneration: false,
              reasoning: m.id.includes('r1') || m.id.includes('reasoning'),
              longContext: (m.context_length ?? 4000) > 32000,
              contextWindow: m.context_length ?? 128000
            }
          })
        }
      }

      return apiModels
    } catch (err) {
      log.warn('Error fetching OpenRouter models, using defaults', { err: String(err) })
      return DEFAULT_MODELS
    }
  }

  async sendMessage(params: ApiSendParams): Promise<ApiSendResult> {
    const messages = [
      { role: 'system', content: params.systemPrompt },
      ...params.messages.map((m) => ({ role: m.role, content: m.content }))
    ]

    const res = await fetch('https://openrouter.ai/api/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${params.apiKey.trim()}`,
        'HTTP-Referer': 'https://syncpaws.app',
        'X-Title': 'SyncPaws'
      },
      body: JSON.stringify({
        model: params.modelId,
        messages
      })
    })

    if (!res.ok) {
      const errorText = await res.text()
      log.error('OpenRouter sendMessage failed', { status: res.status, errorText })
      throw new Error(formatOpenRouterError(res.status, errorText))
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
    const messages = [
      { role: 'system', content: params.systemPrompt },
      ...params.messages.map((m) => ({ role: m.role, content: m.content }))
    ]

    const res = await fetch('https://openrouter.ai/api/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${params.apiKey.trim()}`,
        'HTTP-Referer': 'https://syncpaws.app',
        'X-Title': 'SyncPaws'
      },
      body: JSON.stringify({
        model: params.modelId,
        messages,
        stream: true
      })
    })

    if (!res.ok) {
      const errorText = await res.text()
      log.error('OpenRouter streamMessage failed', { status: res.status, errorText })
      throw new Error(formatOpenRouterError(res.status, errorText))
    }

    if (!res.body) {
      throw new Error('OpenRouter returned empty response body')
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
