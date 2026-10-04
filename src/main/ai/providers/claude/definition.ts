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
  version: '1.1.0',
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
    assistantMessage: [
      'div[data-testid="assistant-message"]',
      'div[data-message-author-role="assistant"]',
      'div.font-claude-message',
      'div.font-claude-response',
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
