/**
 * Claude's integration definition.
 *
 * Pure data: every URL and CSS selector SyncPaws needs to drive claude.ai in the
 * user's own logged-in session. Claude's composer is a ProseMirror editor, which
 * is why the composer selectors target `.ProseMirror` rather than a `textarea`.
 */
import type { ProviderDefinition } from '../types'

export const CLAUDE_DEFINITION: ProviderDefinition = {
  providerId: 'claude',
  // 1.2.0: the assistant-turn selector list was shadowed by an entry that matched
  // a stable element, which pinned the turn count and failed every send. The
  // bundled definition outweighs any installed update of an older version, so
  // bumping this is also what retires a cached 1.1.0.
  version: '1.2.0',
  schemaVersion: 1,
  urls: {
    home: 'https://claude.ai/new',
    conversation: 'https://claude.ai/chat/{id}',
    allowedHosts: ['claude.ai', 'anthropic.com', 'google.com', 'accounts.google.com']
  },
  selectors: {
    composer: [
      'div[contenteditable="true"].ProseMirror',
      'div.ProseMirror[contenteditable="true"]',
      'div[contenteditable="true"][data-placeholder]',
      '[data-testid="chat-input"] div[contenteditable="true"]',
      'fieldset div[contenteditable="true"]',
      'div[contenteditable="true"]',
      'div[role="textbox"]'
    ],
    sendButton: [
      'button[aria-label="Send message"]',
      'button[aria-label="Send Message"]',
      'button[data-testid="send-button"]',
      'button[aria-label*="Send"]',
      'fieldset button:last-of-type'
    ],
    /**
     * Order here is load-bearing, not cosmetic: `__sp.pickAll` returns the matches
     * of the *first selector that matches anything*, so any entry that matches a
     * stable piece of the page shadows every entry below it.
     *
     * That is exactly what this list used to do. It carried ChatGPT's
     * `data-message-author-role` (which cannot match claude.ai at all) and an
     * undocumented `div.font-claude-message` ahead of the real class. The moment
     * that third entry matched anything — and it matches something that does not
     * change when a reply arrives — the correct selector below it was never
     * consulted, the turn count stayed pinned at its baseline forever, and every
     * Claude send ended in "Claude did not respond" after the full 45s budget.
     *
     * So: the assistant turn body first, then the streaming wrapper (which is
     * present for the whole life of a response — mid-stream *and* after it
     * settles — making it the honest fallback), then the markdown body as a last
     * resort. Nothing ambiguous is allowed ahead of the real answer.
     */
    assistantMessage: [
      '.font-claude-response',
      'div.font-claude-response',
      '[data-is-streaming]',
      'div.standard-markdown'
    ],
    loggedIn: [
      'div[contenteditable="true"].ProseMirror',
      'div.ProseMirror[contenteditable="true"]',
      '[data-testid="chat-input"]',
      '[data-testid="user-menu-button"]',
      'button[aria-label="User menu"]',
      'a[href="/new"]',
      'a[href="/chats"]',
      'button[aria-label="New chat"]'
    ],
    loggedOut: [
      'input[type="email"]',
      'input#email',
      'input[autocomplete="email"]',
      'input[name="email"]',
      'button[data-testid="login-with-google"]',
      'a[href*="/login"]',
      'form[action*="/login"]'
    ],
    generating: ['button[aria-label="Stop response"]', 'div[data-is-streaming="true"]'],
    stopButton: ['button[aria-label="Stop response"]', 'button[aria-label*="Stop"]'],
    // Claude's per-message action bar mounts when the response finishes. Used as
    // an accelerator, not a gate — see the field's contract in `types.ts`.
    turnComplete: [
      '[data-testid="action-bar-copy"]',
      '[data-testid="action-bar-retry"]',
      'div[data-testid="assistant-message"] [data-testid="action-bar"]'
    ],
    // Narrow on purpose: a false positive here would block sending for no reason.
    rateLimited: ['[data-testid="rate-limit-banner"]', 'div[class*="rate-limit"]']
  }
}
