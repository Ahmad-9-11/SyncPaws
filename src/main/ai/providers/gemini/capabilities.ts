/**
 * What Gemini-via-web-session can do.
 *
 * The context window is Gemini's headline figure; SyncPaws still budgets against
 * a fraction of it, because a provider's advertised maximum is not a promise
 * about any particular account's tier.
 */
import { BASE_CAPABILITIES, type ProviderCapabilities } from '@shared/types'

export const GEMINI_CAPABILITIES: ProviderCapabilities = {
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
  approxContextWindow: 1_000_000
}
