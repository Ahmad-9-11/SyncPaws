/**
 * ChatGPT's integration definition.
 *
 * Pure data: every URL and CSS selector SyncPaws needs to drive chatgpt.com in
 * the user's own logged-in session. Nothing else in the codebase knows these
 * strings, so when ChatGPT reships its front end this file — or a signed update
 * to it — is the entire fix.
 *
 * Selectors are ordered most-specific first and are matched by "first visible
 * hit wins", which is what lets one definition cover the current UI and the
 * previous one at the same time.
 */
import type { ProviderDefinition } from '../types'

export const CHATGPT_DEFINITION: ProviderDefinition = {
  providerId: 'chatgpt',
  version: '1.1.0',
  schemaVersion: 1,
  urls: {
    home: 'https://chatgpt.com/',
    conversation: 'https://chatgpt.com/c/{id}',
    allowedHosts: [
      'chatgpt.com',
      'chat.openai.com',
      'openai.com',
      'auth.openai.com',
      'auth0.openai.com',
      'google.com',
      'accounts.google.com',
      'apple.com',
      'appleid.apple.com',
      'live.com',
      'login.microsoftonline.com'
    ]
  },
  selectors: {
    composer: [
      '#prompt-textarea',
      'div#prompt-textarea',
      'div[contenteditable="true"][data-virtualkeyboard="true"]',
      'div[contenteditable="true"][id*="prompt"]',
      'form div[contenteditable="true"]',
      'div[contenteditable="true"]',
      'textarea[data-id="root"]',
      'form textarea'
    ],
    sendButton: [
      'button[data-testid="send-button"]',
      'button[aria-label="Send prompt"]',
      'button[aria-label="Send message"]',
      'button[aria-label*="Send"]',
      'button[data-testid="fruitjuice-send-button"]'
    ],
    assistantMessage: [
      'article[data-testid^="conversation-turn"] div.markdown',
      'article[data-testid^="conversation-turn"]',
      'div[data-message-author-role="assistant"] div.markdown',
      'div[data-message-author-role="assistant"]',
      '[data-message-author-role="assistant"]',
      'div[data-testid^="conversation-turn"] div.markdown',
      'div.markdown.prose'
    ],
    loggedIn: [
      '[data-testid="profile-button"]',
      'button[data-testid="user-menu-button"]',
      'button[aria-label="User menu"]',
      'nav[aria-label="Chat history"]',
      'div[data-testid="personal-workspace-tab"]',
      '[aria-label*="Account" i]'
    ],
    loggedOut: [
      '[data-testid="login-button"]',
      'button[data-testid="login-button"]',
      '[data-testid="welcome-login-button"]',
      'a[href^="/auth/login"]',
      'a[href*="/login"]',
      'a[href*="auth.openai.com"]'
    ],
    generating: ['button[data-testid="stop-button"]', 'div.result-streaming', 'button[aria-label="Stop streaming"]'],
    stopButton: ['button[data-testid="stop-button"]', 'button[aria-label="Stop streaming"]'],
    // ChatGPT attaches its copy / thumbs row to a turn only once that turn has
    // finished, which makes it the one honest "this answer is whole" signal the
    // page offers. Used as an accelerator, not a gate: if ChatGPT renames these,
    // a reply settles on the longer patience window instead of being truncated.
    turnComplete: [
      'button[data-testid="copy-turn-action-button"]',
      'button[data-testid="good-response-turn-action-button"]',
      'button[data-testid="bad-response-turn-action-button"]'
    ],
    // Narrow on purpose: a false positive here would block sending for no
    // reason, which is worse than reporting the limit one turn later.
    rateLimited: ['[data-testid="rate-limit-notice"]', 'div[class*="rate-limit"]']
  }
}
