/**
 * Gemini-specific parsing.
 */

/**
 * Pull the thread id out of a Gemini URL.
 *
 * `https://gemini.google.com/app/2f9c1b…` → `2f9c1b…`. Returns null for the bare
 * `/app` entry point, which is what a brand-new chat looks like.
 */
export function parseGeminiConversationId(url: string): string | null {
  try {
    const parsed = new URL(url)
    if (!/(^|\.)gemini\.google\.com$/.test(parsed.hostname)) return null
    const match = /^\/app\/([A-Za-z0-9_-]{8,})/.exec(parsed.pathname)
    return match ? match[1] : null
  } catch {
    return null
  }
}
