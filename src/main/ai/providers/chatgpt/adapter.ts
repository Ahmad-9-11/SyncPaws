/**
 * The ChatGPT adapter.
 *
 * Everything general — sign-in, typing, submitting, streaming the reply back —
 * comes from {@link BaseWebSessionProvider}. This class exists only to bind
 * ChatGPT's identity, capabilities and URL parsing together, which is the whole
 * point of the architecture: adding a provider is a small file, not a project.
 */
import type { Logger } from '@main/logger'
import type { AiSessionHost } from '@main/ai/session/ai-session-host'
import { BaseWebSessionProvider } from '../BaseWebSessionProvider'
import type { ProviderDefinition } from '../types'
import { CHATGPT_CAPABILITIES } from './capabilities'
import { CHATGPT_DEFINITION } from './definition'
import { parseChatGptConversationId } from './parser'

/** Bumped whenever this adapter's handling of ChatGPT changes. */
export const CHATGPT_ADAPTER_VERSION = '1.0.0'

export class ChatGptProvider extends BaseWebSessionProvider {
  constructor(host: AiSessionHost, log: Logger, getDefinition?: () => ProviderDefinition) {
    super({
      id: 'chatgpt',
      displayName: 'ChatGPT',
      adapterVersion: CHATGPT_ADAPTER_VERSION,
      capabilities: CHATGPT_CAPABILITIES,
      host,
      log,
      getDefinition: getDefinition ?? ((): ProviderDefinition => CHATGPT_DEFINITION)
    })
  }

  protected override extractConversationId(url: string): string | null {
    return parseChatGptConversationId(url)
  }

  override async listModels(): Promise<import('../types').AiModelOption[]> {
    return [
      {
        modelId: 'auto',
        displayName: 'ChatGPT (Auto)',
        approxContextWindow: 128_000
      },
      {
        modelId: 'gpt-4o',
        displayName: 'GPT-4o',
        approxContextWindow: 128_000
      },
      {
        modelId: 'o1',
        displayName: 'o1 (Reasoning)',
        approxContextWindow: 200_000
      },
      {
        modelId: 'gpt-4o-mini',
        displayName: 'GPT-4o mini',
        approxContextWindow: 128_000
      }
    ]
  }
}

export { CHATGPT_CAPABILITIES, CHATGPT_DEFINITION }
