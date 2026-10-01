/**
 * Claude-specific parsing.
 */

/**
 * Pull the thread id out of a claude.ai URL.
 *
 * `https://claude.ai/chat/9f1e…` → `9f1e…`. Returns null for `/new`, `/login`
 * and anything else that is not an existing thread.
 */
export function parseClaudeConversationId(url: string): string | null {
  try {
    const parsed = new URL(url)
    if (!/(^|\.)claude\.ai$/.test(parsed.hostname)) return null
    const match = /^\/chat\/([A-Za-z0-9-]{8,})/.exec(parsed.pathname)
    return match ? match[1] : null
  } catch {
    return null
  }
}
