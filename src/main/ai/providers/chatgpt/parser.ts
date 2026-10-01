/**
 * ChatGPT-specific parsing.
 *
 * Isolated from the driver so URL-shape changes stay a one-file concern.
 */

/**
 * Pull the thread id out of a ChatGPT URL.
 *
 * `https://chatgpt.com/c/6712ab34-…` → `6712ab34-…`. Returns null on the home
 * page, on `/auth/*`, and on anything else that is not a thread — callers treat
 * null as "no provider-side thread yet".
 */
export function parseChatGptConversationId(url: string): string | null {
  try {
    const parsed = new URL(url)
    if (!/(^|\.)chatgpt\.com$|(^|\.)openai\.com$/.test(parsed.hostname)) return null
    const match = /^\/(?:c|share)\/([A-Za-z0-9-]{8,})/.exec(parsed.pathname)
    return match ? match[1] : null
  } catch {
    return null
  }
}
