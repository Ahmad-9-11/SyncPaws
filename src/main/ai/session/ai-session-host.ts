/**
 * The AI provider session host.
 *
 * Gives every AI provider its own isolated, persistent browser session on the
 * user's machine — `persist:ai-chatgpt`, `persist:ai-claude`, `persist:ai-gemini`
 * — inside a hidden window that is only revealed when the user needs to sign in.
 *
 * The privacy model this file implements, stated plainly:
 *
 *  - **Sessions are local.** They live in Chromium's own partition storage in the
 *    user's app-data directory. There is no SyncPaws server involved, no remote
 *    browser, and nothing about a session ever leaves the device.
 *  - **SyncPaws never handles provider passwords.** Sign-in happens on the
 *    provider's own page, in its own session. SyncPaws observes only whether a
 *    session works.
 *  - **Nothing sensitive is read, logged or forwarded.** The one cookie-adjacent
 *    query below deliberately reduces to a boolean before it returns; cookie
 *    values are never touched, and no session data is exposed to any renderer.
 */
import { session } from 'electron'
import { aiSessionPartition } from '@shared/types'
import type { Logger } from '@main/logger'
import { SurfaceHost, type BrowserSurface } from '@main/views/browser-surface'

/** The isolated surface an AI provider adapter drives. */
export type AiSurface = BrowserSurface<string>

export class AiSessionHost {
  private readonly host: SurfaceHost<string>
  private onLoginDetected?: (providerId: string) => void
  private loginPollTimer: NodeJS.Timeout | null = null

  constructor(private readonly log: Logger) {
    this.host = new SurfaceHost<string>(log, {
      title: 'SyncPaws — AI Sign-in',
      label: '[ai-session]',
      width: 1120,
      height: 780
    })
  }

  setOnLoginDetected(cb: (providerId: string) => void): void {
    this.onLoginDetected = cb
  }

  /** Get (creating if needed) the isolated session surface for a provider. */
  ensureSurface(providerId: string): AiSurface {
    return this.host.ensureSurface(providerId, aiSessionPartition(providerId))
  }

  /** The provider's surface if one exists, without creating a view. */
  peekSurface(providerId: string): AiSurface | undefined {
    return this.host.getSurface(providerId)
  }

  /**
   * Show the provider's own page so the user can sign in.
   *
   * This is the *only* authentication path: the user types their credentials into
   * the provider's real login form, exactly as they would in a browser.
   */
  revealForLogin(providerId: string): void {
    const surface = this.ensureSurface(providerId)
    const current = surface.getURL()
    if (!current || current === 'about:blank' || current.includes('/login') || current.includes('reauth=1')) {
      const defaultUrls: Record<string, string> = {
        chatgpt: 'https://chatgpt.com/',
        claude: 'https://claude.ai/login',
        gemini: 'https://gemini.google.com/app'
      }
      const url = defaultUrls[providerId] || `https://${providerId}.com/`
      void surface.loadURL(url)
    }
    this.host.reveal(providerId)
    this.startLoginWatcher(providerId)
  }

  private startLoginWatcher(providerId: string): void {
    if (this.loginPollTimer) clearInterval(this.loginPollTimer)
    this.loginPollTimer = setInterval(async () => {
      if (!this.isVisible()) {
        if (this.loginPollTimer) clearInterval(this.loginPollTimer)
        this.loginPollTimer = null
        return
      }

      const surface = this.peekSurface(providerId)
      if (!surface || surface.isDestroyed()) return

      const url = surface.getURL() || ''
      const urlLower = url.toLowerCase()
      const hasStored = await this.hasStoredSession(providerId)

      const isLoginUrl =
        urlLower.includes('/login') ||
        urlLower.includes('/signin') ||
        urlLower.includes('/auth/login') ||
        urlLower.includes('reauth=1') ||
        urlLower.includes('accounts.google.com')

      if (hasStored && url.length > 0 && !isLoginUrl) {
        this.log.info(`[ai-session] detected successful login for ${providerId}: ${url}`)
        if (this.loginPollTimer) clearInterval(this.loginPollTimer)
        this.loginPollTimer = null
        this.onLoginDetected?.(providerId)
        setTimeout(() => {
          this.hide()
        }, 1500)
      }
    }, 1500)
  }

  /** Hide the sign-in window again; background sessions keep working. */
  hide(): void {
    if (this.loginPollTimer) {
      clearInterval(this.loginPollTimer)
      this.loginPollTimer = null
    }
    this.host.hideHost()
  }

  isVisible(): boolean {
    return this.host.isHostVisible()
  }

  /** Drop a provider's view without touching its stored session. */
  destroySurface(providerId: string): void {
    this.host.destroySurface(providerId)
  }

  /**
   * Erase everything stored locally for a provider — cookies, local storage,
   * caches, service workers. This is the "remove local session data" action, and
   * it is a genuine, irreversible local logout.
   */
  async clearSessionData(providerId: string): Promise<void> {
    this.host.destroySurface(providerId)
    await this.host.clearPartition(aiSessionPartition(providerId))
  }

  /**
   * Whether *any* session state is stored for a provider, used to decide whether
   * a silent reconnect is worth attempting on startup.
   *
   * Returns a boolean and nothing else: cookie names and values are never read
   * into a variable that outlives this call, never logged, and never sent to a
   * renderer.
   */
  async hasStoredSession(providerId: string): Promise<boolean> {
    try {
      const cookies = await session.fromPartition(aiSessionPartition(providerId)).cookies.get({})
      return cookies.length > 0
    } catch (err) {
      this.log.warn(`[ai-session] could not inspect stored session for ${providerId}: ${String(err)}`)
      return false
    }
  }

  dispose(): void {
    this.host.dispose()
  }
}
