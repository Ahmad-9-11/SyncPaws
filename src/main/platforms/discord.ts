/**
 * Discord adapter — STUB.
 *
 * Not yet implemented. Scraping Discord's web client is a poor foundation: the
 * message list is heavily virtualised, class names are hashed and rotated, and
 * the client aggressively guards automation. A robust implementation should go
 * through Discord's API rather than the DOM:
 *
 *   Recommended path
 *   ────────────────
 *   • Contacts/DMs: the Discord API exposes DM channels
 *     (`GET /users/@me/channels`) and guild members; a user-token or a proper
 *     OAuth2 bot/app flow gives stable ids to address chats by, instead of
 *     name-clicking a virtualised list.
 *   • Sending: `POST /channels/{id}/messages` with a multipart attachment is a
 *     first-class, documented way to send an image — no clipboard paste needed.
 *   • Auth: prefer OAuth2 where the use-case allows; user-token automation
 *     against Discord's API is against their ToS and should be avoided for
 *     anything shipped.
 *
 * Until that lands this adapter reports a "coming soon" status and returns no
 * results, so the rest of the app treats Discord uniformly without special-
 * casing. Everything platform-specific will live in THIS file when built.
 */
import { PLATFORM_META } from '@shared/defaults'
import { StubPlatformAdapter } from './stub-platform'

export class DiscordAdapter extends StubPlatformAdapter {
  protected readonly comingSoonHint = 'Discord support is planned (via the Discord API).'

  constructor() {
    super(PLATFORM_META.discord)
  }
}
