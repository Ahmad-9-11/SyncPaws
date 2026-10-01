/**
 * Anthropic Provider Adapter.
 *
 * Implements the API transport contract against Anthropic's Messages API with
 * SSE streaming. Entirely optional: SyncPaws' default path is the user's own
 * logged-in web session, and this exists so pre-existing API keys keep working.
 */
import type { ApiModelInfo, ApiSendParams, ApiSendResult, ApiTransportAdapter } from './types'
import { logger } from '@main/logger'

const log = logger.scoped('anthropic-adapter')

const DEFAULT_MODELS: ApiModelInfo[] = [
  {
    providerId: 'anthropic',
    modelId: 'claude-3-7-sonnet-latest',
    displayName: 'Claude 3.7 Sonnet',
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
    providerId: 'anthropic',
    modelId: 'claude-3-5-sonnet-latest',
    displayName: 'Claude 3.5 Sonnet',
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
    providerId: 'anthropic',
    modelId: 'claude-3-5-haiku-latest',
    displayName: 'Claude 3.5 Haiku',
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
    providerId: 'anthropic',
    modelId: 'claude-3-opus-latest',
    displayName: 'Claude 3 Opus',
    capabilities: {
      vision: true,
      toolCalling: true,
      imageGeneration: false,
      reasoning: false,
      longContext: true,
      contextWindow: 200000
    }
  }
]

function formatAnthropicError(status: number, errorText: string): string {
  try {
    const parsed = JSON.parse(errorText) as {
      error?: { message?: string; type?: string }
    }
    if (parsed?.error?.message) {
      if (status === 401) {
        return `Invalid Anthropic API key. Please check your key in Settings.`
      }
      return parsed.error.message
    }
  } catch {
    // raw
  }
  return `Anthropic API error (${status}): ${errorText}`
}

export class AnthropicApiTransport implements ApiTransportAdapter {
  readonly id = 'anthropic'
  readonly displayName = 'Anthropic API'

  async validateKey(apiKey: string): Promise<boolean> {
    try {
      const res = await fetch('https://api.anthropic.com/v1/models', {
        method: 'GET',
        headers: {
          'x-api-key': apiKey.trim(),
          'anthropic-version': '2023-06-01'
        }
      })
      if (res.ok) return true
      // If /models requires newer permissions, test with minimal message validation
      if (res.status === 404 || res.status === 400) {
        const testRes = await fetch('https://api.anthropic.com/v1/messages', {
          method: 'POST',
          headers: {
            'x-api-key': apiKey.trim(),
            'anthropic-version': '2023-06-01',
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({
            model: 'claude-3-5-haiku-latest',
            max_tokens: 1,
            messages: [{ role: 'user', content: 'hi' }]
          })
        })
        return testRes.status !== 401 && testRes.status !== 403
      }
      return false
    } catch (err) {
      log.warn('Anthropic key validation error', { err: String(err) })
      return false
    }
  }

  async listModels(_apiKey: string): Promise<ApiModelInfo[]> {
    return DEFAULT_MODELS
  }

  private formatMessages(rawMessages: ApiSendParams['messages']): {
    role: 'user' | 'assistant'
    content: string
  }[] {
    const formatted: { role: 'user' | 'assistant'; content: string }[] = []

    for (const msg of rawMessages) {
      if (msg.role === 'system') continue // System prompt is passed top-level in Anthropic
      const role = msg.role === 'assistant' ? 'assistant' : 'user'

      if (formatted.length > 0 && formatted[formatted.length - 1].role === role) {
        // Merge consecutive messages with the same role (Anthropic requires strict alternation)
        formatted[formatted.length - 1].content += `\n\n${msg.content}`
      } else {
        formatted.push({ role, content: msg.content })
      }
    }

    // Anthropic requires the first message to be from the 'user'
    if (formatted.length === 0 || formatted[0].role !== 'user') {
      formatted.unshift({ role: 'user', content: 'Hello' })
    }

    return formatted
  }

  async sendMessage(params: ApiSendParams): Promise<ApiSendResult> {
    const messages = this.formatMessages(params.messages)

    const res = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': params.apiKey.trim(),
        'anthropic-version': '2023-06-01'
      },
      body: JSON.stringify({
        model: params.modelId,
        max_tokens: 4096,
        system: params.systemPrompt,
        messages
      })
    })

    if (!res.ok) {
      const errorText = await res.text()
      log.error('Anthropic sendMessage failed', { status: res.status, errorText })
      throw new Error(formatAnthropicError(res.status, errorText))
    }

    const json = (await res.json()) as {
      content?: { type: string; text?: string }[]
      usage?: { input_tokens?: number; output_tokens?: number }
    }

    const textBlocks = json.content?.filter((c) => c.type === 'text') ?? []
    const content = textBlocks.map((b) => b.text ?? '').join('')
    const usage = json.usage
      ? {
          inputTokens: json.usage.input_tokens ?? 0,
          outputTokens: json.usage.output_tokens ?? 0
        }
      : undefined

    return { content, usage }
  }

  async *streamMessage(params: ApiSendParams): AsyncIterable<string> {
    const messages = this.formatMessages(params.messages)

    const res = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': params.apiKey.trim(),
        'anthropic-version': '2023-06-01'
      },
      body: JSON.stringify({
        model: params.modelId,
        max_tokens: 4096,
        system: params.systemPrompt,
        messages,
        stream: true
      })
    })

    if (!res.ok) {
      const errorText = await res.text()
      log.error('Anthropic streamMessage failed', { status: res.status, errorText })
      throw new Error(formatAnthropicError(res.status, errorText))
    }

    if (!res.body) {
      throw new Error('Anthropic returned empty response body')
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

          if (trimmed.startsWith('data: ')) {
            const dataStr = trimmed.slice(6)
            try {
              const parsed = JSON.parse(dataStr) as {
                type?: string
                delta?: { type?: string; text?: string }
              }
              if (parsed.type === 'content_block_delta' && parsed.delta?.text) {
                const chunk = parsed.delta.text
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
