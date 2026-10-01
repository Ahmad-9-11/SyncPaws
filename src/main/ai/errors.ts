/**
 * Normalised provider errors.
 *
 * Every failure that crosses out of a provider adapter becomes a
 * {@link ProviderError} with one of a small, fixed set of codes. The engine and
 * the UI branch on those codes; they never parse a provider's error string, and
 * they never see a raw HTTP body.
 *
 * Two rules this file exists to enforce:
 *
 *  1. **A provider failure must never lose the conversation.** Errors carry
 *     enough structure (`needsReconnect`, `retryable`) for the UI to offer the
 *     right recovery — reconnect, or continue with a different provider — with
 *     the SyncPaws conversation left untouched either way.
 *  2. **Restrictions are reported, never bypassed.** Rate limits, quotas,
 *     subscription walls and anti-automation checks all map to honest codes.
 *     There is deliberately no retry-with-evasion path anywhere in SyncPaws:
 *     when a provider says no, the user is told so.
 */
import type { AiProviderErrorCode, AiProviderErrorInfo } from '@shared/types'
import { providerPresentation } from '@shared/types'

/** Per-code defaults: is retrying sane, and is reconnecting the actual fix. */
const CODE_TRAITS: Record<AiProviderErrorCode, { retryable: boolean; needsReconnect: boolean }> = {
  SESSION_EXPIRED: { retryable: false, needsReconnect: true },
  NOT_AUTHENTICATED: { retryable: false, needsReconnect: true },
  RATE_LIMITED: { retryable: false, needsReconnect: false },
  PROVIDER_UNAVAILABLE: { retryable: true, needsReconnect: false },
  NETWORK_ERROR: { retryable: true, needsReconnect: false },
  PROVIDER_CHANGED: { retryable: false, needsReconnect: false },
  UNSUPPORTED_FEATURE: { retryable: false, needsReconnect: false },
  UNKNOWN_ERROR: { retryable: true, needsReconnect: false }
}

/**
 * Default user-facing sentences, phrased so the conversation's safety is never
 * in doubt. `{provider}` is substituted with the provider's display name.
 */
const CODE_MESSAGES: Record<AiProviderErrorCode, string> = {
  SESSION_EXPIRED:
    '{provider} session expired. Your conversation is safe — reconnect {provider} or continue with another AI.',
  NOT_AUTHENTICATED:
    '{provider} is not connected yet. Connect it to continue, or pick another AI for this conversation.',
  RATE_LIMITED:
    '{provider} has reached its usage limit for now. Your conversation is safe — try again later or continue with another AI.',
  PROVIDER_UNAVAILABLE:
    '{provider} is currently unavailable. Your conversation is safe — continue with another AI or try again shortly.',
  NETWORK_ERROR:
    'Could not reach {provider}. Check your connection — your conversation and memory are stored locally and unaffected.',
  PROVIDER_CHANGED:
    "{provider}'s interface has changed and this integration could not read the reply. Check for a {provider} integration update, or continue with another AI.",
  UNSUPPORTED_FEATURE: '{provider} does not support that in SyncPaws yet.',
  UNKNOWN_ERROR:
    'Something went wrong talking to {provider}. Your conversation is safe — try again or continue with another AI.'
}

export class ProviderError extends Error {
  readonly code: AiProviderErrorCode
  readonly providerId: string
  readonly retryable: boolean
  readonly needsReconnect: boolean
  /** The sentence shown to the user. Never contains provider response bodies. */
  readonly userMessage: string

  constructor(
    code: AiProviderErrorCode,
    providerId: string,
    opts: {
      /** Overrides the default sentence for this code. */
      userMessage?: string
      /** Kept for logs only — never surfaced to the renderer. */
      cause?: unknown
      retryable?: boolean
      needsReconnect?: boolean
    } = {}
  ) {
    const traits = CODE_TRAITS[code] ?? CODE_TRAITS.UNKNOWN_ERROR
    const displayName = providerPresentation(providerId).displayName
    const userMessage =
      opts.userMessage ?? CODE_MESSAGES[code].replace(/\{provider\}/g, displayName)

    super(`[${code}] ${providerId}: ${userMessage}`)
    this.name = 'ProviderError'
    this.code = code
    this.providerId = providerId
    this.retryable = opts.retryable ?? traits.retryable
    this.needsReconnect = opts.needsReconnect ?? traits.needsReconnect
    this.userMessage = userMessage
    if (opts.cause !== undefined) this.cause = opts.cause
  }

  /** The renderer-safe projection: structure and a sentence, nothing else. */
  toInfo(): AiProviderErrorInfo {
    return {
      code: this.code,
      providerId: this.providerId,
      message: this.userMessage,
      retryable: this.retryable,
      needsReconnect: this.needsReconnect
    }
  }
}

/**
 * Coerce anything thrown into a `ProviderError`.
 *
 * Used at every adapter boundary so a stray `TypeError` from a DOM probe or a
 * `fetch` rejection can never reach the UI as a raw message.
 */
export function toProviderError(err: unknown, providerId: string): ProviderError {
  if (err instanceof ProviderError) return err
  if (
    err &&
    typeof err === 'object' &&
    'code' in err &&
    'userMessage' in err &&
    typeof (err as any).userMessage === 'string'
  ) {
    return err as ProviderError
  }
  if (err && typeof err === 'object' && (err as any).name === 'ProviderError') {
    return err as ProviderError
  }

  const raw = err instanceof Error ? err.message : String(err ?? '')
  const code = classifyMessage(raw)
  const customMessage =
    err && typeof err === 'object' && typeof (err as any).userMessage === 'string'
      ? (err as any).userMessage
      : undefined

  return new ProviderError(code, providerId, {
    cause: err,
    userMessage: customMessage
  })
}

/**
 * Best-effort classification of an unstructured error message.
 *
 * A fallback, not a strategy: adapters are expected to throw well-formed
 * `ProviderError`s from the places where they actually know what went wrong.
 */
export function classifyMessage(raw: string): AiProviderErrorCode {
  const text = raw.toLowerCase()

  if (/\[session_expired\]/.test(text)) return 'SESSION_EXPIRED'
  if (/\[not_authenticated\]/.test(text)) return 'NOT_AUTHENTICATED'
  if (/\[rate_limited\]/.test(text)) return 'RATE_LIMITED'
  if (/\[provider_unavailable\]/.test(text)) return 'PROVIDER_UNAVAILABLE'
  if (/\[network_error\]/.test(text)) return 'NETWORK_ERROR'
  if (/\[provider_changed\]/.test(text)) return 'PROVIDER_CHANGED'
  if (/\[unsupported_feature\]/.test(text)) return 'UNSUPPORTED_FEATURE'

  if (/net::|enotfound|econnrefused|etimedout|failed to fetch|network|offline|dns/.test(text)) {
    return 'NETWORK_ERROR'
  }
  if (/\b429\b|rate limit|too many requests|quota|usage limit|message limit/.test(text)) {
    return 'RATE_LIMITED'
  }
  if (/\b401\b|\b403\b|unauthor|forbidden|invalid api key|api key|not logged in|sign in|signin|\/login|reauth/.test(text)) {
    return 'NOT_AUTHENTICATED'
  }
  if (/session expired|logged out|re-?authenticat/.test(text)) {
    return 'SESSION_EXPIRED'
  }
  if (/\b50[0234]\b|unavailable|overloaded|maintenance|bad gateway|input unavailable|target closed|context was destroyed/.test(text)) {
    return 'PROVIDER_UNAVAILABLE'
  }
  if (/selector|not found in page|could not find|composer|parse|unexpected page/.test(text)) {
    return 'PROVIDER_CHANGED'
  }
  return 'UNKNOWN_ERROR'
}

/**
 * Map an HTTP status onto a code. Shared by every API-transport adapter so a 429
 * means the same thing whichever vendor returned it.
 */
export function codeForHttpStatus(status: number): AiProviderErrorCode {
  if (status === 401 || status === 403) return 'NOT_AUTHENTICATED'
  if (status === 429) return 'RATE_LIMITED'
  if (status >= 500) return 'PROVIDER_UNAVAILABLE'
  if (status === 404) return 'PROVIDER_CHANGED'
  return 'UNKNOWN_ERROR'
}
