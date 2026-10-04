/**
 * Gemini's integration definition.
 *
 * Pure data: every URL and CSS selector SyncPaws needs to drive
 * gemini.google.com in the user's own logged-in session. Gemini's UI is Angular,
 * so its selectors lean on custom element names (`rich-textarea`,
 * `message-content`) which have proven far more stable than its class names.
 */
import type { ProviderDefinition } from '../types'

export const GEMINI_DEFINITION: ProviderDefinition = {
  providerId: 'gemini',
  version: '1.1.0',
  schemaVersion: 1,
  urls: {
    home: 'https://gemini.google.com/app',
    conversation: 'https://gemini.google.com/app/{id}',
    allowedHosts: ['gemini.google.com', 'google.com', 'accounts.google.com', 'gstatic.com']
  },
  selectors: {
    composer: [
      'rich-textarea div[contenteditable="true"]',
      'div.ql-editor[contenteditable="true"]',
      'div[contenteditable="true"][role="textbox"]',
      'div[contenteditable="true"][aria-label*="prompt"]',
      'div[contenteditable="true"][aria-label*="Ask"]',
      'div[contenteditable="true"]',
      'textarea.textarea'
    ],
    sendButton: [
      'button.send-button',
      'button[aria-label="Send message"]',
      'button[aria-label="Send prompt"]',
      'button[aria-label*="Send"]',
      'button.send-button-container'
    ],
    assistantMessage: [
      'model-response message-content',
      'message-content.model-response-text',
      'div.model-response-text',
      'div.response-container-content',
      'message-content',
      'div.markdown'
    ],
    loggedIn: [
      'rich-textarea div[contenteditable="true"]',
      'div.ql-editor[contenteditable="true"]',
      'div[contenteditable="true"][role="textbox"]',
      'a[aria-label*="Google Account"]',
      'button[aria-label*="Google Account"]',
      'img[alt*="Google Account"]',
      'side-nav'
    ],
    loggedOut: [
      'a[href*="accounts.google.com/ServiceLogin"]',
      'a[href*="accounts.google.com/AccountChooser"]',
      'a[data-action="sign in"]',
      'a[aria-label*="Sign in"]',
      'button[aria-label*="Sign in"]',
      'a[href*="accounts.google.com"]',
      '.sign-in-button'
    ],
    generating: ['button[aria-label*="Stop"]', 'div.response-container.streaming'],
    stopButton: ['button[aria-label*="Stop"]', 'button.stop-icon'],
    // Gemini renders a <message-actions> row under a response once it is done.
    // Used as an accelerator, not a gate — see the field's contract in `types.ts`.
    turnComplete: ['message-actions', 'message-actions button', '.response-container-actions'],
    // Narrow on purpose: a false positive here would block sending for no reason.
    rateLimited: ['div.limit-reached', 'div[class*="quota-exceeded"]']
  }
}
