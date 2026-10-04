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
import { aiSessionPartition, WEB_SESSION_PROVIDER_IDS } from '@shared/types'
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
    const current = surface.getURL() || ''
    const loginUrls: Record<string, string> = {
      chatgpt: 'https://chatgpt.com/auth/login',
      claude: 'https://claude.ai/login',
      gemini: 'https://gemini.google.com/app'
    }
    const targetUrl = loginUrls[providerId] || `https://${providerId}.com/`

    if (
      !current ||
      current === 'about:blank' ||
      !current.includes(providerId)
    ) {
      void surface.loadURL(targetUrl)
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

      const isLoginUrl =
        urlLower.includes('/login') ||
        urlLower.includes('/signin') ||
        urlLower.includes('/auth/login') ||
        urlLower.includes('reauth=1') ||
        urlLower.includes('accounts.google.com') ||
        urlLower.includes('auth.openai.com') ||
        urlLower.includes('auth0.openai.com') ||
        urlLower.includes('appleid.apple.com') ||
        urlLower.includes('login.live.com')

      // Check if user has REAL auth cookies
      const hasStored = await this.hasStoredSession(providerId)

      // Also check DOM in page to ensure they are on the actual logged-in app
      let isDomLoggedIn = false
      if (hasStored && !isLoginUrl) {
        try {
          isDomLoggedIn = await surface.executeJavaScript<boolean>(
            `(() => {
               // Check for user menu, profile button, or active composer without login button
               const hasLoginBtn = !!document.querySelector('button[data-testid="login-button"], [data-testid="welcome-login-button"], a[href*="/login"]');
               const hasUserMenu = !!document.querySelector('[data-testid="user-menu-button"], [data-testid="profile-button"], button[aria-label="User menu"], [aria-label*="Account" i]');
               const hasComposer = !!document.querySelector('#prompt-textarea, textarea, div[contenteditable="true"]');
               return Boolean(hasUserMenu || (hasComposer && !hasLoginBtn));
             })()`
          )
        } catch {}
      }

      if (hasStored && isDomLoggedIn && !isLoginUrl) {
        this.log.info(`[ai-session] detected verified login for ${providerId}: ${url}`)
        if (this.loginPollTimer) clearInterval(this.loginPollTimer)
        this.loginPollTimer = null
        this.onLoginDetected?.(providerId)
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
   * Push every provider partition's cookies and storage out to disk.
   *
   * Chromium keeps these writes in memory and flushes them on its own schedule, so
   * a cookie set moments before the process ends can simply not be there next time.
   * That is a survivable nuisance for a browser you close with a button and a real
   * one for SyncPaws, which lives in the tray and is routinely killed rather than
   * closed — and it is worst for exactly the write that matters most, since a
   * provider rotating its session token just before an exit is the normal way a
   * long-lived login is refreshed. Flushing on the way out is what turns "sign in
   * once" into something that holds.
   *
   * Best-effort per partition: one provider failing to flush must not stop the
   * others, and none of it is worth blocking a quit over.
   */
  async flushSessions(): Promise<void> {
    await Promise.all(
      WEB_SESSION_PROVIDER_IDS.map(async (providerId) => {
        const partition = aiSessionPartition(providerId)
        try {
          const partSession = session.fromPartition(partition)
          await partSession.cookies.flushStore()
          await partSession.flushStorageData()
        } catch (err) {
          this.log.warn(`[ai-session] could not flush ${partition}: ${String(err)}`)
        }
      })
    )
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
      if (!cookies || cookies.length === 0) return false

      if (providerId === 'chatgpt') {
        return cookies.some(
          (c) =>
            c.name.includes('session-token') ||
            c.name.includes('session_token') ||
            c.name.includes('next-auth')
        )
      } else if (providerId === 'claude') {
        return cookies.some(
          (c) => c.name === 'sessionKey' || c.name.toLowerCase().includes('session')
        )
      } else if (providerId === 'gemini') {
        return cookies.some(
          (c) => c.name === 'SID' || c.name === 'HSID' || c.name.includes('PSID')
        )
      }

      // Default: exclude Cloudflare / Google Analytics / tracking cookies
      const nonTracking = cookies.filter((c) => {
        const n = c.name.toLowerCase()
        return (
          !n.startsWith('__cf') &&
          n !== 'cf_clearance' &&
          n !== '_dd_s' &&
          !n.startsWith('_ga') &&
          !n.startsWith('ajs_') &&
          n !== 'oai-did'
        )
      })
      return nonTracking.length > 0
    } catch (err) {
      this.log.warn(`[ai-session] could not inspect stored session for ${providerId}: ${String(err)}`)
      return false
    }
  }

  dispose(): void {
    this.host.dispose()
  }
}
