/**
 * The Gemini adapter.
 *
 * Binds Gemini's identity, capabilities and URL parsing to the shared web-session
 * driver. Signing in goes through Google's own account pages, which is why the
 * definition's `allowedHosts` covers only gemini.google.com: the OAuth detour is
 * expected and simply reads as "not on the provider's app yet".
 */
import type { Logger } from '@main/logger'
import type { AiSessionHost } from '@main/ai/session/ai-session-host'
import { BaseWebSessionProvider } from '../BaseWebSessionProvider'
import type { ProviderDefinition } from '../types'
import { GEMINI_CAPABILITIES } from './capabilities'
import { GEMINI_DEFINITION } from './definition'
import { parseGeminiConversationId } from './parser'

/** Bumped whenever this adapter's handling of Gemini changes. */
export const GEMINI_ADAPTER_VERSION = '1.0.0'

export class GeminiProvider extends BaseWebSessionProvider {
  constructor(host: AiSessionHost, log: Logger, getDefinition?: () => ProviderDefinition) {
    super({
      id: 'gemini',
      displayName: 'Gemini',
      adapterVersion: GEMINI_ADAPTER_VERSION,
      capabilities: GEMINI_CAPABILITIES,
      host,
      log,
      getDefinition: getDefinition ?? ((): ProviderDefinition => GEMINI_DEFINITION)
    })
  }

  protected override extractConversationId(url: string): string | null {
    return parseGeminiConversationId(url)
  }

  override async listModels(): Promise<import('../types').AiModelOption[]> {
    return [
      {
        modelId: 'gemini-2.0-flash',
        displayName: 'Gemini 2.0 Flash',
        approxContextWindow: 1_000_000
      },
      {
        modelId: 'gemini-1.5-pro',
        displayName: 'Gemini 1.5 Pro',
        approxContextWindow: 2_000_000
      }
    ]
  }
}

export { GEMINI_CAPABILITIES, GEMINI_DEFINITION }
