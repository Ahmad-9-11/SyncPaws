/**
 * Google AI (Gemini) API transport.
 *
 * Implements the API transport contract against Google's Gemini REST API with SSE
 * streaming. Entirely optional: SyncPaws' default path is the user's own
 * logged-in gemini.google.com session, and this exists so pre-existing API keys
 * keep working. Its provider id is `google` precisely so it cannot be confused
 * with the `gemini` web-session provider.
 */
import type { ApiModelInfo, ApiSendParams, ApiSendResult, ApiTransportAdapter } from './types'
import { logger } from '@main/logger'

const log = logger.scoped('gemini-adapter')

export const GEMINI_DEFAULT_MODELS: ApiModelInfo[] = [
  {
    providerId: 'google',
    modelId: 'gemini-2.0-flash',
    displayName: 'Gemini 2.0 Flash',
    capabilities: {
      vision: true,
      toolCalling: true,
      imageGeneration: false,
      reasoning: false,
      longContext: true,
      contextWindow: 1048576
    }
  },
  {
    providerId: 'google',
    modelId: 'gemini-2.0-flash-lite',
    displayName: 'Gemini 2.0 Flash-Lite',
    capabilities: {
      vision: true,
      toolCalling: true,
      imageGeneration: false,
      reasoning: false,
      longContext: true,
      contextWindow: 1048576
    }
  },
  {
    providerId: 'google',
    modelId: 'gemini-1.5-pro',
    displayName: 'Gemini 1.5 Pro',
    capabilities: {
      vision: true,
      toolCalling: true,
      imageGeneration: false,
      reasoning: true,
      longContext: true,
      contextWindow: 2097152
    }
  },
  {
    providerId: 'google',
    modelId: 'gemini-1.5-flash',
    displayName: 'Gemini 1.5 Flash',
    capabilities: {
      vision: true,
      toolCalling: true,
      imageGeneration: false,
      reasoning: false,
      longContext: true,
      contextWindow: 1048576
    }
  },
  {
    providerId: 'google',
    modelId: 'gemini-2.0-pro-exp-02-05',
    displayName: 'Gemini 2.0 Pro (Exp)',
    capabilities: {
      vision: true,
      toolCalling: true,
      imageGeneration: false,
      reasoning: true,
      longContext: true,
      contextWindow: 2097152
    }
  }
]

export class GoogleApiTransport implements ApiTransportAdapter {
  readonly id = 'google'
  readonly displayName = 'Google AI API'

  async validateKey(apiKey: string): Promise<boolean> {
    try {
      const res = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models?key=${apiKey.trim()}`
      )
      return res.ok
    } catch (err) {
      log.warn('Gemini key validation error', { err: String(err) })
      return false
    }
  }

  async listModels(apiKey: string): Promise<ApiModelInfo[]> {
    if (!apiKey?.trim()) return GEMINI_DEFAULT_MODELS
    try {
      const res = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models?key=${apiKey.trim()}`
      )
      if (!res.ok) return GEMINI_DEFAULT_MODELS

      const data = (await res.json()) as {
        models?: {
          name: string
          displayName?: string
          inputTokenLimit?: number
          supportedGenerationMethods?: string[]
        }[]
      }
      if (!data.models || !Array.isArray(data.models)) return GEMINI_DEFAULT_MODELS

      // Filter and map models that support generateContent and are chat models
      const geminiModels = data.models
        .filter((m) => {
          if (!m.supportedGenerationMethods?.includes('generateContent')) return false
          const id = m.name.toLowerCase()
          if (
            id.includes('embedding') ||
            id.includes('aqa') ||
            id.includes('imagen') ||
            id.includes('bison') ||
            id.includes('learnlm') ||
            id.includes('2.5')
          ) {
            return false
          }
          return true
        })
        .map((m) => {
          const modelId = m.name.replace(/^models\//, '')
          return {
            providerId: 'google',
            modelId,
            displayName: m.displayName || modelId,
            capabilities: {
              vision: true,
              toolCalling: true,
              imageGeneration: false,
              reasoning: modelId.includes('pro') || modelId.includes('exp'),
              longContext: (m.inputTokenLimit ?? 0) > 100000,
              contextWindow: m.inputTokenLimit ?? 1048576
            }
          }
        })

      return geminiModels.length > 0 ? geminiModels : GEMINI_DEFAULT_MODELS
    } catch (err) {
      log.warn('Error fetching Gemini models, using defaults', { err: String(err) })
      return GEMINI_DEFAULT_MODELS
    }
  }

  private formatContents(messages: ApiSendParams['messages']): {
    role: 'user' | 'model'
    parts: { text: string }[]
  }[] {
    const formatted: { role: 'user' | 'model'; parts: { text: string }[] }[] = []

    for (const msg of messages) {
      if (msg.role === 'system') continue
      const role = msg.role === 'assistant' ? 'model' : 'user'

      if (formatted.length > 0 && formatted[formatted.length - 1].role === role) {
        formatted[formatted.length - 1].parts[0].text += `\n\n${msg.content}`
      } else {
        formatted.push({
          role,
          parts: [{ text: msg.content }]
        })
      }
    }

    if (formatted.length === 0 || formatted[0].role !== 'user') {
      formatted.unshift({ role: 'user', parts: [{ text: 'Hello' }] })
    }

    return formatted
  }

  async sendMessage(params: ApiSendParams): Promise<ApiSendResult> {
    const cleanModel = (params.modelId || 'gemini-2.0-flash').replace(/^models\//, '')
    const contents = this.formatContents(params.messages)
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${cleanModel}:generateContent?key=${params.apiKey.trim()}`

    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        systemInstruction: {
          parts: [{ text: params.systemPrompt }]
        },
        contents
      })
    })

    if (!res.ok) {
      const errorText = await res.text()
      log.error('Gemini sendMessage failed', { status: res.status, errorText })
      let msg = errorText
      try {
        const parsed = JSON.parse(errorText)
        if (parsed?.error?.message) msg = parsed.error.message
      } catch {
        // ignore
      }
      throw new Error(`Gemini API error (${res.status}): ${msg}`)
    }

    const json = (await res.json()) as {
      candidates?: { content?: { parts?: { text?: string }[] } }[]
      usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number }
    }

    const parts = json.candidates?.[0]?.content?.parts ?? []
    const content = parts.map((p) => p.text ?? '').join('')
    const usage = json.usageMetadata
      ? {
          inputTokens: json.usageMetadata.promptTokenCount ?? 0,
          outputTokens: json.usageMetadata.candidatesTokenCount ?? 0
        }
      : undefined

    return { content, usage }
  }

  async *streamMessage(params: ApiSendParams): AsyncIterable<string> {
    const cleanModel = (params.modelId || 'gemini-2.0-flash').replace(/^models\//, '')
    const contents = this.formatContents(params.messages)
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${cleanModel}:streamGenerateContent?alt=sse&key=${params.apiKey.trim()}`

    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        systemInstruction: {
          parts: [{ text: params.systemPrompt }]
        },
        contents
      })
    })

    if (!res.ok) {
      const errorText = await res.text()
      log.error('Gemini streamMessage failed', { status: res.status, errorText })
      let msg = errorText
      try {
        const parsed = JSON.parse(errorText)
        if (parsed?.error?.message) msg = parsed.error.message
      } catch {
        // ignore
      }
      throw new Error(`Gemini API error (${res.status}): ${msg}`)
    }

    if (!res.body) {
      throw new Error('Gemini returned empty response body')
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
                candidates?: { content?: { parts?: { text?: string }[] } }[]
              }
              const parts = parsed.candidates?.[0]?.content?.parts ?? []
              for (const part of parts) {
                if (part.text) {
                  params.onToken?.(part.text)
                  yield part.text
                }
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
