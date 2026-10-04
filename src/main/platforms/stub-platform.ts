/**
 * Shared base for not-yet-implemented platforms.
 *
 * Per the build spec, Discord and Slack are stubbed: the adapter *contract* is
 * fully implemented so they slot into the registry, IPC and UI exactly like a
 * real platform, but the data-bearing methods are deliberate no-ops. This keeps
 * the app honest — a stub reports a clear "coming soon" hint rather than looking
 * like a broken integration — and reduces finishing one to overriding the three
 * TODO methods below.
 *
 * Why stubbed rather than DOM-scraped like WhatsApp/Instagram/Telegram: both
 * Discord and Slack have far more robust *API* paths worth doing properly
 * instead of scraping heavily-obfuscated, virtualised message lists. See each
 * subclass for its recommended approach.
 */
import type { PlatformSurface, AdapterContext } from './base-platform'
import type { SearchResult, OutgoingMedia } from '@shared/types'
import { BasePlatformAdapter } from './base-platform'

export abstract class StubPlatformAdapter extends BasePlatformAdapter {
  /** Short, user-facing reason shown while this platform remains a stub. */
  protected abstract readonly comingSoonHint: string

  /**
   * Unlike a full adapter, a stub does not eagerly load its (heavy) web app —
   * there's nothing to scrape yet. It just registers and reports its status.
   */
  async initialize(surface: PlatformSurface, ctx: AdapterContext): Promise<void> {
    this.surface = surface
    this.ctx = ctx
    this.log = ctx.logger.scoped(this.meta.id)
    this.log.info(`stub adapter active — ${this.comingSoonHint}`)
    ctx.onStatusChange('degraded', this.comingSoonHint)
  }

  async isLoggedIn(): Promise<boolean> {
    // A stub can't assert a working session; report not-connected so the UI
    // never implies a functioning integration.
    return false
  }

  async search(_query: string): Promise<SearchResult[]> {
    // TODO(stub): implement via the platform API — see subclass notes.
    return []
  }

  async getRecentChats(_limit: number): Promise<SearchResult[]> {
    // TODO(stub): implement via the platform API — see subclass notes.
    return []
  }

  protected async navigateToChat(_chatId: string): Promise<void> {
    // Best-effort: load the real web app so the base `openChat` (reveal +
    // navigate) still takes the user there. There's no per-chat routing yet.
    if (this.surface && !this.surface.getURL().startsWith('http')) {
      await this.surface.loadURL(this.meta.webUrl)
    }
  }

  /**
   * Both send paths **throw**: resolving would make the popup show a success tick
   * and the history record a message that was never sent. Failing loudly with the
   * coming-soon hint is the honest answer, and it's what the per-target error row
   * in the popup is for.
   */
  async sendClipboardContent(_chatId: string): Promise<void> {
    // TODO(stub): implement send once the API/automation path is chosen.
    this.ctx?.onStatusChange('degraded', this.comingSoonHint)
    throw new Error(`${this.meta.displayName}: ${this.comingSoonHint}`)
  }

  async sendText(_chatId: string, _text: string): Promise<void> {
    // TODO(stub): implement send once the API/automation path is chosen.
    this.ctx?.onStatusChange('degraded', this.comingSoonHint)
    throw new Error(`${this.meta.displayName}: ${this.comingSoonHint}`)
  }

  /**
   * Present so the message names the *actual* reason, not the generic one.
   *
   * Omitting it would still fail honestly — the controller refuses any adapter
   * without `sendMedia` and says the platform "cannot receive attachments yet" —
   * but every other action on a stub answers with the coming-soon hint, and an
   * attachment is not a missing feature in the same sense. It is the same
   * missing platform.
   */
  async sendMedia(_chatId: string, _media: OutgoingMedia): Promise<void> {
    this.ctx?.onStatusChange('degraded', this.comingSoonHint)
    throw new Error(`${this.meta.displayName}: ${this.comingSoonHint}`)
  }
}
