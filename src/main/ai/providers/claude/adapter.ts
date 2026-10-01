/**
 * The Claude adapter.
 *
 * Binds Claude's identity, capabilities and URL parsing to the shared
 * web-session driver. The one Claude-specific behaviour: its ProseMirror composer
 * turns a literal newline into a submit under some builds, so multi-line prompts
 * are normalised before they are typed.
 */
import type { Logger } from '@main/logger'
import type { AiSessionHost } from '@main/ai/session/ai-session-host'
import { BaseWebSessionProvider } from '../BaseWebSessionProvider'
import type { ProviderDefinition, ProviderSendRequest } from '../types'
import { CLAUDE_CAPABILITIES } from './capabilities'
import { CLAUDE_DEFINITION } from './definition'
import { parseClaudeConversationId } from './parser'

/** Bumped whenever this adapter's handling of Claude changes. */
export const CLAUDE_ADAPTER_VERSION = '1.0.0'

export class ClaudeProvider extends BaseWebSessionProvider {
  constructor(host: AiSessionHost, log: Logger, getDefinition?: () => ProviderDefinition) {
    super({
      id: 'claude',
      displayName: 'Claude',
      adapterVersion: CLAUDE_ADAPTER_VERSION,
      capabilities: CLAUDE_CAPABILITIES,
      host,
      log,
      getDefinition: getDefinition ?? ((): ProviderDefinition => CLAUDE_DEFINITION)
    })
  }

  protected override extractConversationId(url: string): string | null {
    return parseClaudeConversationId(url)
  }

  /**
   * Normalise blank runs in the prompt.
   *
   * The rendered context block is long and paragraph-heavy; collapsing runs of
   * empty lines keeps ProseMirror from producing a wall of empty nodes without
   * changing a single word of the content.
   */
  protected override renderPrompt(req: ProviderSendRequest): string {
    return super.renderPrompt(req).replace(/\n{3,}/g, '\n\n')
  }

  override async listModels(): Promise<import('../types').AiModelOption[]> {
    return [
      {
        modelId: 'claude-3-7-sonnet',
        displayName: 'Claude 3.7 Sonnet',
        approxContextWindow: 200_000
      },
      {
        modelId: 'claude-3-5-sonnet',
        displayName: 'Claude 3.5 Sonnet',
        approxContextWindow: 200_000
      },
      {
        modelId: 'claude-3-5-haiku',
        displayName: 'Claude 3.5 Haiku',
        approxContextWindow: 200_000
      }
    ]
  }
}

export { CLAUDE_CAPABILITIES, CLAUDE_DEFINITION }
