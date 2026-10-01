/**
 * What ChatGPT-via-web-session can do.
 *
 * Declared honestly rather than optimistically: the UI renders exactly these
 * affordances, so claiming a capability SyncPaws cannot actually drive would
 * produce buttons that silently do nothing.
 *
 * `supportsModelSelection` is false because SyncPaws does not drive ChatGPT's
 * model picker — whichever model the user has selected on the site is the one
 * that answers, and messages are recorded as `current` accordingly.
 */
import { BASE_CAPABILITIES, type ProviderCapabilities } from '@shared/types'

export const CHATGPT_CAPABILITIES: ProviderCapabilities = {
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
  approxContextWindow: 128_000
}
