/**
 * What Claude-via-web-session can do.
 *
 * `supportsModelSelection` is false because SyncPaws does not drive Claude's
 * model picker — whichever model the user has chosen on claude.ai answers, and
 * turns are recorded as `current`.
 */
import { BASE_CAPABILITIES, type ProviderCapabilities } from '@shared/types'

export const CLAUDE_CAPABILITIES: ProviderCapabilities = {
  ...BASE_CAPABILITIES,
  supportsStreaming: true,
  supportsFileUpload: false,
  supportsImages: false,
  supportsLongContext: true,
  supportsConversationHistory: true,
  supportsAttachments: false,
  supportsModelSelection: false,
  supportsRegeneration: false,
  supportsStopGeneration: true,
  approxContextWindow: 200_000
}
