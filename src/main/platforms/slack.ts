/**
 * Slack adapter — STUB.
 *
 * Not yet implemented. Like Discord, Slack is a better fit for its API than for
 * DOM scraping: the web client is a virtualised React app and Slack offers a
 * mature, well-documented Web API that makes a scrape unnecessary.
 *
 *   Recommended path
 *   ────────────────
 *   • Auth: Slack OAuth2 ("Sign in with Slack") yielding a user token with
 *     scopes like `search:read`, `im:read`, `chat:write`, `files:write`.
 *   • Contacts/DMs: `conversations.list` (types=im,mpim) + `users.list` gives
 *     stable channel/user ids to address chats by; `search.messages` covers the
 *     message-content search the app wants.
 *   • Sending: `files.upload` (or the newer external-upload flow) posts an image
 *     to a channel/DM directly — no clipboard paste needed.
 *   • Multi-workspace: a token is per-workspace, so a full build should model a
 *     workspace switcher; the single embedded web session assumed here is a
 *     simplification to revisit.
 *
 * Until that lands this adapter reports a "coming soon" status and returns no
 * results. Everything platform-specific will live in THIS file when built.
 */
import { PLATFORM_META } from '@shared/defaults'
import { StubPlatformAdapter } from './stub-platform'

export class SlackAdapter extends StubPlatformAdapter {
  protected readonly comingSoonHint = 'Slack support is planned (via the Slack Web API).'

  constructor() {
    super(PLATFORM_META.slack)
  }
}
