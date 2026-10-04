/**
 * The generic hidden-web-view layer.
 *
 * Two things live here, both deliberately free of any knowledge of *what* is
 * being driven:
 *
 *  - {@link BrowserSurface} — one isolated `WebContentsView` bound to a
 *    persistent Electron session partition, exposing focus-independent input.
 *  - {@link SurfaceHost} — a single hidden `BrowserWindow` that parents any
 *    number of surfaces and can raise one on-screen when the user must interact
 *    with it (log in, scan a QR code, solve a provider's own challenge).
 *
 * This was extracted from the platform view host so the AI provider sessions can
 * reuse exactly the same battle-tested mechanism instead of introducing a second
 * browser-automation stack. Both callers get the same guarantees:
 *
 *  - **Sessions are the OS's, not ours.** Cookies and tokens live in Chromium's
 *    own encrypted partition storage. SyncPaws never reads, copies, logs or
 *    transmits them, and never asks the user for a site password — sign-in
 *    happens on the site's own page.
 *  - **Pages get no privilege.** `sandbox: true`, `contextIsolation: true`,
 *    `nodeIntegration: false`. SyncPaws drives a page's own UI; it never grants
 *    that page access to the machine.
 *  - **Visibility is z-order, not geometry.** Every surface stays at full host
 *    size so background pages keep a real viewport and lay out correctly.
 */
import { BrowserWindow, WebContentsView, session, type WebContents } from 'electron'
import type { SurfaceKey } from '@main/platforms/base-platform'
import type { Logger } from '@main/logger'
import { appIconPath } from '@main/paths'

/**
 * Chromium's own version, read from Electron rather than hard-coded, so a
 * Chromium upgrade cannot leave the identity below self-contradictory — a UA
 * claiming one version while the client hints claim another is a stronger "this
 * is not a real browser" signal than the missing brand these exist to fix.
 *
 * Declared before {@link CHROME_USER_AGENT} because the UA is derived from it.
 */
const CHROMIUM_VERSION = process.versions.chrome || '128.0.0.0'
const CHROMIUM_MAJOR = CHROMIUM_VERSION.split('.')[0]

/**
 * Standard modern desktop Chrome user agent.
 *
 * Strips 'Electron/x.y.z' tokens so web apps like WhatsApp Web, Instagram and
 * chatgpt.com don't block access or display "Update Google Chrome" messages.
 *
 * The version is *derived* from the running Chromium, never written down. This
 * was hard-coded to `Chrome/128.0.0.0` while the client hints below were built
 * from `process.versions.chrome`, so on an Electron bundling Chromium 126 the
 * same window reported `navigator.userAgent` as Chrome 128 and `Sec-CH-UA`,
 * `Sec-CH-UA-Full-Version` and `navigator.userAgentData` as 126. Google's sign-in
 * reads both and refuses that combination outright ("This browser or app may not
 * be secure"), which is exactly the contradiction the constant above exists to
 * prevent — it just could not reach this line.
 *
 * Only the major is written, with `.0.0.0` filled in, because that is what real
 * Chrome sends: UA reduction froze the UA's version component at the major while
 * the full build number moved to the high-entropy client hints. Spelling out
 * `CHROMIUM_VERSION` here would be a *different* lie, and a subtler one.
 */
export const CHROME_USER_AGENT =
  `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${CHROMIUM_MAJOR}.0.0.0 Safari/537.36`

/** CPU architecture and bitness as client hints report them, from the real process. */
const UA_ARCHITECTURE =
  process.arch === 'arm64'
    ? { architecture: 'arm', bitness: '64' }
    : process.arch === 'ia32'
      ? { architecture: 'x86', bitness: '32' }
      : { architecture: 'x86', bitness: '64' }

/**
 * The brand list Chrome reports. `Chromium` is what Electron already claims;
 * `Google Chrome` is the entry that is missing and the reason this exists.
 *
 * Google's own sign-in refuses a browser that presents as Chromium-but-not-Chrome
 * with "This browser or app may not be secure" — the check is on the brand list,
 * not on anything SyncPaws does. Since this *is* Chromium {@link CHROMIUM_MAJOR}
 * underneath, saying so is a compatibility statement rather than a false one, and
 * it is the only thing that lets a user sign into their own account from here.
 *
 * `Not_A Brand` is Chrome's own greasing token: a placeholder whose exact value
 * varies per Chrome build precisely so no site can depend on it. Kept because a
 * list of exactly two brands is itself unusual.
 */
const CHROME_BRANDS = [
  { brand: 'Not_A Brand', version: '24' },
  { brand: 'Chromium', version: CHROMIUM_MAJOR },
  { brand: 'Google Chrome', version: CHROMIUM_MAJOR }
]

/** The same list at full version precision, which the full-version-list hint wants. */
const CHROME_FULL_BRANDS = CHROME_BRANDS.map((b) => ({
  brand: b.brand,
  version: b.version === CHROMIUM_MAJOR ? CHROMIUM_VERSION : `${b.version}.0.0.0`
}))

/** `Sec-CH-UA` header syntax, built from {@link CHROME_BRANDS} so the two cannot drift. */
function brandHeader(brands: ReadonlyArray<{ brand: string; version: string }>): string {
  return brands.map((b) => `"${b.brand}";v="${b.version}"`).join(', ')
}

/**
 * The client-hint headers a real Chrome sends, and the values it sends them with.
 *
 * Only the low-entropy hints appear here. Chrome sends those on every secure
 * request without being asked, and withholding them when a site asks would be a
 * signal of its own; the high-entropy ones (`Sec-CH-UA-Arch` and friends) are
 * only sent after a site calls `getHighEntropyValues`, so they are rewritten when
 * present and never added.
 */
const LOW_ENTROPY_HINTS: Record<string, string> = {
  'sec-ch-ua': brandHeader(CHROME_BRANDS),
  'sec-ch-ua-mobile': '?0',
  'sec-ch-ua-platform': '"Windows"'
}

const HIGH_ENTROPY_HINTS: Record<string, string> = {
  'sec-ch-ua-arch': `"${UA_ARCHITECTURE.architecture}"`,
  'sec-ch-ua-bitness': `"${UA_ARCHITECTURE.bitness}"`,
  'sec-ch-ua-full-version': `"${CHROMIUM_VERSION}"`,
  'sec-ch-ua-full-version-list': brandHeader(CHROME_FULL_BRANDS),
  'sec-ch-ua-model': '""',
  'sec-ch-ua-platform-version': '"10.0.0"'
}

/**
 * Present one surface's session as ordinary desktop Chrome: the same user agent,
 * the same client hints, and — via {@link BrowserSurface.applyChromeIdentity} —
 * the same `navigator.userAgentData` the hints describe.
 *
 * All three have to move together. A UA that says Chrome while `Sec-CH-UA` omits
 * the Google Chrome brand, or a page whose `userAgentData` disagrees with the
 * headers it was served with, is a *larger* inconsistency than the plain
 * Electron identity it replaces. So the header rewrite is installed only where
 * the DevTools override that completes it also succeeded.
 */
function applyChromeHeaders(partitionSession: Electron.Session): void {
  partitionSession.webRequest.onBeforeSendHeaders((details, callback) => {
    const headers = details.requestHeaders
    // Hints are a secure-transport feature; a plain-http request carrying them
    // would be the mismatch this is trying to avoid.
    const secure = details.url.startsWith('https://')

    for (const [name, value] of Object.entries({ ...LOW_ENTROPY_HINTS, ...HIGH_ENTROPY_HINTS })) {
      const existing = Object.keys(headers).find((k) => k.toLowerCase() === name)
      if (existing) {
        headers[existing] = value
      } else if (secure && name in LOW_ENTROPY_HINTS) {
        headers[name] = value
      }
    }

    const ua = Object.keys(headers).find((k) => k.toLowerCase() === 'user-agent')
    if (ua) headers[ua] = CHROME_USER_AGENT

    callback({ requestHeaders: headers })
  })
}

/**
 * Keys callers need to synthesise, with the identifiers Chromium's input
 * pipeline expects. `text` is what makes a key produce a character/submit event
 * rather than just a raw keydown.
 */
const KEY_TABLE: Record<SurfaceKey, { key: string; code: string; vk: number; text?: string }> = {
  Enter: { key: 'Enter', code: 'Enter', vk: 13, text: '\r' },
  Escape: { key: 'Escape', code: 'Escape', vk: 27 },
  Backspace: { key: 'Backspace', code: 'Backspace', vk: 8 },
  ArrowDown: { key: 'ArrowDown', code: 'ArrowDown', vk: 40 },
  ArrowUp: { key: 'ArrowUp', code: 'ArrowUp', vk: 38 },
  Tab: { key: 'Tab', code: 'Tab', vk: 9 }
}

/** Modifier bitmask values used by `Input.dispatchKeyEvent`. */
const MODIFIER_BITS = { alt: 1, ctrl: 2, meta: 4, shift: 8 } as const

/** Modifiers a caller may hold while pressing a key. */
export interface KeyModifiers {
  shift?: boolean
  ctrl?: boolean
  alt?: boolean
  meta?: boolean
}

/** What a surface needs from whoever owns the window it lives in. */
export interface SurfaceHostBridge {
  revealSurface(surface: BrowserSurface): void
  hideHost(): void
}

/**
 * One isolated web view, presented as a focus-independent input surface.
 *
 * Generic in its id type only so a caller with a narrower id union (the platform
 * layer's `PlatformId`) keeps that type through to its adapters.
 */
export class BrowserSurface<Id extends string = string> {
  private ready = false
  private debuggerReady = false

  constructor(
    readonly id: Id,
    readonly view: WebContentsView,
    private readonly host: SurfaceHostBridge,
    /** Optional so a test double can build one without a logger. */
    private readonly log?: Logger
  ) {
    // Mark ready after the first successful load so callers don't read a blank
    // page during startup navigation.
    this.view.webContents.on('did-finish-load', () => {
      this.ready = true
      this.applyBackgroundInputTweaks()
    })
    this.view.webContents.on('did-navigate', () => {
      this.ready = true
      this.applyBackgroundInputTweaks()
    })
    this.view.webContents.debugger.on('detach', () => {
      this.debuggerReady = false
    })
  }

  get webContents(): WebContents {
    return this.view.webContents
  }

  async loadURL(url: string, timeoutMs = 25000): Promise<void> {
    if (timeoutMs <= 0) {
      await this.view.webContents.loadURL(url)
      return
    }
    let timer: NodeJS.Timeout | undefined
    const timeoutPromise = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        try {
          if (!this.view.webContents.isDestroyed()) {
            this.view.webContents.stop()
          }
        } catch {
          // ignore
        }
        reject(new Error(`Timeout (${timeoutMs}ms) loading ${url}`))
      }, timeoutMs)
    })
    try {
      await Promise.race([this.view.webContents.loadURL(url), timeoutPromise])
    } finally {
      if (timer) clearTimeout(timer)
    }
  }

  getURL(): string {
    return this.view.webContents.getURL()
  }

  executeJavaScript<T = unknown>(code: string): Promise<T> {
    // `true` = treat as a user gesture, which some composers require to paste.
    return this.view.webContents.executeJavaScript(code, true) as Promise<T>
  }

  isDestroyed(): boolean {
    return this.view.webContents.isDestroyed()
  }

  // --- background-safe input ------------------------------------------------
  //
  // The host window is never shown, so it never receives OS focus. Chromium
  // gates `document.execCommand('insertText')`, `webContents.paste()` and
  // `sendInputEvent()` on a focused frame, which made every one of them a
  // silent no-op here — the root cause of "search finds nothing" and "messages
  // never send". The DevTools protocol's Input domain has no such requirement,
  // so all real input goes through the debugger instead.

  /**
   * Attach the DevTools protocol once, and tell the page to consider itself
   * focused and foreground. Returns false if attaching isn't possible (e.g. a
   * DevTools window is already attached), leaving callers to degrade.
   */
  private ensureDebugger(): boolean {
    const wc = this.view.webContents
    if (wc.isDestroyed()) return false
    if (this.debuggerReady && wc.debugger.isAttached()) return true
    try {
      if (!wc.debugger.isAttached()) wc.debugger.attach('1.3')
      this.debuggerReady = true
      this.applyBackgroundInputTweaks()
      return true
    } catch {
      return false
    }
  }

  /**
   * Make a hidden page behave like a visible, focused one. `setFocusEmulation`
   * is what lets `document.hasFocus()`, selection and caret behaviour work while
   * the window is off-screen; the lifecycle state keeps timers from throttling.
   */
  private applyBackgroundInputTweaks(): void {
    const wc = this.view.webContents
    if (wc.isDestroyed() || !wc.debugger.isAttached()) return
    const quiet = (): void => undefined
    void wc.debugger
      .sendCommand('Emulation.setFocusEmulationEnabled', { enabled: true })
      .catch(quiet)
    void wc.debugger.sendCommand('Page.setWebLifecycleState', { state: 'active' }).catch(quiet)
  }

  /**
   * Present this surface's page as ordinary desktop Chrome, at the level pages
   * actually inspect: `navigator.userAgent` and `navigator.userAgentData`.
   *
   * Called once at creation, before the first navigation, so the very first
   * request and document already carry the identity. Returns whether it took,
   * and the caller uses that answer to decide whether to install the matching
   * client-hint headers — see {@link applyChromeHeaders}.
   */
  applyChromeIdentity(): boolean {
    if (!this.ensureDebugger()) return false
    const wc = this.view.webContents
    if (wc.isDestroyed()) return false
    // `setUserAgentOverride` is the one lever that moves all of it at once: the UA
    // string, every `Sec-CH-UA*` header Chromium derives from the metadata, and the
    // `navigator.userAgentData` the page reads. Patching those separately in-page
    // is not an option — a page's own scripts run before any injected code does, so
    // a sign-in check would read the real values before we could change them.
    return installChromeIdentity(wc, this.log)
  }

  /** Insert text at the caret — works with `<input>` and contenteditable alike. */
  async insertText(text: string): Promise<void> {
    if (!this.ensureDebugger()) throw new Error(`${this.id}: input unavailable`)
    await this.view.webContents.debugger.sendCommand('Input.insertText', { text })
  }

  /** Synthesise a full keydown/keyup for one of the keys callers need. */
  async pressKey(name: SurfaceKey, modifiers?: KeyModifiers): Promise<void> {
    if (!this.ensureDebugger()) throw new Error(`${this.id}: input unavailable`)
    const spec = KEY_TABLE[name]
    const dbg = this.view.webContents.debugger
    let mask = 0
    if (modifiers?.alt) mask |= MODIFIER_BITS.alt
    if (modifiers?.ctrl) mask |= MODIFIER_BITS.ctrl
    if (modifiers?.meta) mask |= MODIFIER_BITS.meta
    if (modifiers?.shift) mask |= MODIFIER_BITS.shift
    const base = {
      key: spec.key,
      code: spec.code,
      windowsVirtualKeyCode: spec.vk,
      nativeVirtualKeyCode: spec.vk,
      modifiers: mask
    }
    // A modified Enter (Shift+Enter = newline) must not carry submit text.
    const withText = spec.text && mask === 0 ? { text: spec.text, unmodifiedText: spec.text } : {}
    await dbg.sendCommand('Input.dispatchKeyEvent', { type: 'keyDown', ...base, ...withText })
    await dbg.sendCommand('Input.dispatchKeyEvent', { type: 'keyUp', ...base })
  }

  /**
   * Click at viewport coordinates. Synthetic `element.click()` is not enough for
   * some apps — WhatsApp's chat list ignores it entirely and only responds to a
   * real pointer sequence — so this drives the browser's own input pipeline.
   */
  async clickAt(x: number, y: number): Promise<void> {
    if (!this.ensureDebugger()) throw new Error(`${this.id}: input unavailable`)
    const dbg = this.view.webContents.debugger
    const at = { x: Math.round(x), y: Math.round(y) }
    await dbg.sendCommand('Input.dispatchMouseEvent', {
      type: 'mouseMoved',
      ...at,
      button: 'none',
      buttons: 0
    })
    await dbg.sendCommand('Input.dispatchMouseEvent', {
      type: 'mousePressed',
      ...at,
      button: 'left',
      buttons: 1,
      clickCount: 1
    })
    await dbg.sendCommand('Input.dispatchMouseEvent', {
      type: 'mouseReleased',
      ...at,
      button: 'left',
      buttons: 0,
      clickCount: 1
    })
  }

  /**
   * Press the left mouse button at viewport coordinates and *leave it down*.
   *
   * Exists for push-to-talk controls, and for one reason: {@link clickAt}
   * presses and releases in the same tick, which for a mic button is a recording
   * zero milliseconds long. WhatsApp Web and Instagram both build their voice
   * note from whatever the recorder captured between down and up, so the result
   * of a click is a note with no audio — one that will not play back and does not
   * survive a reload. Holding the button down for as long as there is audio to
   * capture is the difference between a real voice note and an empty one.
   *
   * Always pair with {@link mouseUpAt}: a button left down leaves the page
   * recording forever.
   */
  async mouseDownAt(x: number, y: number): Promise<void> {
    if (!this.ensureDebugger()) throw new Error(`${this.id}: input unavailable`)
    const at = { x: Math.round(x), y: Math.round(y) }
    const dbg = this.view.webContents.debugger
    await dbg.sendCommand('Input.dispatchMouseEvent', {
      type: 'mouseMoved',
      ...at,
      button: 'none',
      buttons: 0
    })
    await dbg.sendCommand('Input.dispatchMouseEvent', {
      type: 'mousePressed',
      ...at,
      button: 'left',
      buttons: 1,
      clickCount: 1
    })
  }

  /**
   * Release a button held by {@link mouseDownAt}.
   *
   * Swallows failure on purpose: the usual caller is a `finally`, and the view
   * being gone is a far more likely reason for this to fail than anything the
   * caller could act on. A rejected release inside a `finally` would mask the
   * original error.
   */
  async mouseUpAt(x: number, y: number): Promise<void> {
    if (!this.ensureDebugger()) return
    const at = { x: Math.round(x), y: Math.round(y) }
    try {
      await this.view.webContents.debugger.sendCommand('Input.dispatchMouseEvent', {
        type: 'mouseReleased',
        ...at,
        button: 'left',
        buttons: 0,
        clickCount: 1
      })
    } catch {
      // ignore — see above
    }
  }

  /** True when background input is actually available. */
  canInput(): boolean {
    return this.ensureDebugger()
  }

  pasteClipboard(): void {
    this.view.webContents.paste()
  }

  reveal(): void {
    this.host.revealSurface(this)
  }

  hide(): void {
    this.host.hideHost()
  }

  isReady(): boolean {
    return this.ready || Boolean(this.view.webContents.getURL())
  }
}

/**
 * Give one webContents the Chrome identity, attaching the DevTools protocol if
 * this is the first thing to need it.
 *
 * Shared with the child windows below because they need exactly the same
 * treatment as the view that opens them, and because a second copy of this
 * metadata is a second place for it to drift out of step with the headers.
 */
function installChromeIdentity(wc: WebContents, log?: Logger): boolean {
  if (wc.isDestroyed()) return false
  try {
    if (!wc.debugger.isAttached()) wc.debugger.attach('1.3')
  } catch {
    return false
  }
  void wc.debugger
    .sendCommand('Emulation.setUserAgentOverride', {
      userAgent: CHROME_USER_AGENT,
      platform: 'Windows',
      userAgentMetadata: {
        brands: CHROME_BRANDS,
        fullVersionList: CHROME_FULL_BRANDS,
        fullVersion: CHROMIUM_VERSION,
        platform: 'Windows',
        platformVersion: '10.0.0',
        architecture: UA_ARCHITECTURE.architecture,
        bitness: UA_ARCHITECTURE.bitness,
        model: '',
        mobile: false,
        wow64: false
      }
    })
    .catch((err: unknown) => {
      log?.warn(`could not apply the Chrome identity override: ${String(err)}`)
    })
  return true
}

/** How big a popup a page opens for itself should be — an ordinary browser window. */
const CHILD_WINDOW_SIZE = { width: 620, height: 760 } as const

/**
 * How a page's own popups are opened.
 *
 * The sign-in flows are why this exists. "Sign in with Google" and its
 * equivalents run in a popup that talks back to the page that opened it over
 * `window.opener`, so denying the popup and navigating in place breaks the
 * handshake — the result never comes back and the provider's page never learns
 * the sign-in worked. Allowing it with Electron's defaults is just as broken in
 * a quieter way: the popup gets the *default* session, so the cookies the whole
 * sign-in exists to set land in a jar the provider's page never reads. The user
 * completes a real sign-in and comes back still logged out.
 *
 * So: allow it, and fix both halves — the provider's own partition, and the same
 * Chrome identity the parent view presents.
 */
function openChildWindows(
  parent: WebContents,
  partitionSession: Electron.Session,
  log?: Logger
): void {
  parent.setWindowOpenHandler(() => ({
    action: 'allow',
    overrideBrowserWindowOptions: {
      ...CHILD_WINDOW_SIZE,
      autoHideMenuBar: true,
      webPreferences: {
        session: partitionSession,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        backgroundThrottling: false
      }
    }
  }))

  // The parent's session already carries the client-hint headers, so the child's
  // headers are right the moment it exists; this is what makes its
  // `navigator.userAgentData` agree with them.
  parent.on('did-create-window', (child) => {
    installChromeIdentity(child.webContents, log)
  })
}

/** How a {@link SurfaceHost}'s window presents itself when revealed. */
export interface SurfaceHostOptions {
  /** Window title, e.g. "SyncPaws" or "SyncPaws — AI Sign-in". */
  title: string
  width?: number
  height?: number
  /** Log prefix, e.g. `[view-host]`. */
  label: string
}

/**
 * A hidden `BrowserWindow` parenting any number of {@link BrowserSurface}s.
 *
 * Kept hidden for background work; `reveal` raises one surface's z-order and
 * shows the window, which is the *only* way a page ever becomes visible.
 */
export class SurfaceHost<Id extends string = string> implements SurfaceHostBridge {
  private window: BrowserWindow | null = null
  private readonly surfaces = new Map<Id, BrowserSurface<Id>>()

  constructor(
    protected readonly log: Logger,
    private readonly options: SurfaceHostOptions
  ) {}

  /** Get (creating if needed) the isolated surface for an id. */
  ensureSurface(id: Id, partition: string): BrowserSurface<Id> {
    const existing = this.surfaces.get(id)
    if (existing && !existing.isDestroyed()) return existing

    const window = this.ensureWindow()
    const partitionSession = session.fromPartition(partition)
    partitionSession.setUserAgent(CHROME_USER_AGENT)
    partitionSession.setPermissionRequestHandler((_wc, _permission, callback) => {
      callback(true)
    })

    const view = new WebContentsView({
      webPreferences: {
        session: partitionSession,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        // Keep hidden views responsive so background work keeps running.
        backgroundThrottling: false
      }
    })
    view.webContents.setUserAgent(CHROME_USER_AGENT)

    window.contentView.addChildView(view)
    this.fitView(view)

    const surface = new BrowserSurface<Id>(id, view, this, this.log)
    // Before anything navigates: pages that gate on the browser identity have to
    // see it on the first request, and a sign-in page is exactly that page. The
    // header rewrite is installed only where the DevTools override that completes
    // it succeeded, so the two pieces of the identity can never disagree.
    if (surface.applyChromeIdentity()) applyChromeHeaders(partitionSession)
    // …and a page's own sign-in popups get the same treatment, in the same session.
    openChildWindows(view.webContents, partitionSession, this.log)
    this.surfaces.set(id, surface)
    this.log.info(`${this.options.label} created isolated view for ${id} (${partition})`)
    return surface
  }

  /** The surface for an id, if one has been created. */
  getSurface(id: Id): BrowserSurface<Id> | undefined {
    return this.surfaces.get(id)
  }

  /** Reveal one surface on-screen by raising it and showing the host window. */
  reveal(id: Id): void {
    const surface = this.surfaces.get(id)
    if (surface) {
      this.revealSurface(surface)
      return
    }
    this.log.warn(`${this.options.label} cannot reveal: surface for ${id} not initialized`)
  }

  revealSurface(surface: BrowserSurface): void {
    const window = this.ensureWindow()
    if (!surface.isDestroyed()) {
      try {
        const children = window.contentView.children
        if (children.includes(surface.view)) {
          window.contentView.removeChildView(surface.view)
        }
        window.contentView.addChildView(surface.view)
        this.fitView(surface.view)
        surface.view.setVisible(true)
      } catch (err) {
        this.log.warn(`${this.options.label} error re-attaching surface view: ${String(err)}`)
      }
    }
    window.show()
    window.focus()
    if (!surface.isDestroyed()) surface.webContents.focus()
  }

  /** Hide the whole host window (background work keeps running). */
  hideHost(): void {
    if (this.window && !this.window.isDestroyed()) this.window.hide()
  }

  /** True while the host window is on-screen. */
  isHostVisible(): boolean {
    return Boolean(this.window && !this.window.isDestroyed() && this.window.isVisible())
  }

  /** Tear down one surface's view. Leaves its stored session untouched. */
  destroySurface(id: Id): void {
    const surface = this.surfaces.get(id)
    if (!surface) return
    this.window?.contentView.removeChildView(surface.view)
    const wc = surface.view.webContents as unknown as { destroy?: () => void }
    if (!surface.isDestroyed()) wc.destroy?.()
    this.surfaces.delete(id)
    this.log.info(`${this.options.label} destroyed view for ${id}`)
  }

  /** Clear a partition's cookies/storage — a real logout, done by the OS layer. */
  async clearPartition(partition: string): Promise<void> {
    await session.fromPartition(partition).clearStorageData()
    this.log.info(`${this.options.label} cleared session storage for ${partition}`)
  }

  dispose(): void {
    for (const id of [...this.surfaces.keys()]) this.destroySurface(id)
    if (this.window && !this.window.isDestroyed()) {
      this.window.removeAllListeners('close')
      this.window.destroy()
    }
    this.window = null
  }

  // --- internals -----------------------------------------------------------

  private ensureWindow(): BrowserWindow {
    if (this.window && !this.window.isDestroyed()) return this.window
    const window = new BrowserWindow({
      width: this.options.width ?? 1040,
      height: this.options.height ?? 720,
      show: false,
      title: this.options.title,
      icon: appIconPath(),
      autoHideMenuBar: true,
      backgroundColor: '#111114',
      webPreferences: { nodeIntegration: false, contextIsolation: true }
    })
    // Closing the host just hides it — the app lives in the tray.
    window.on('close', (event) => {
      event.preventDefault()
      window.hide()
    })
    window.on('resize', () => this.fitAllViews())
    this.window = window
    return window
  }

  /** Size a view to fill the host window's current content area. */
  private fitView(view: WebContentsView): void {
    if (!this.window || this.window.isDestroyed()) return
    const [width, height] = this.window.getContentSize()
    view.setBounds({ x: 0, y: 0, width, height })
  }

  private fitAllViews(): void {
    for (const surface of this.surfaces.values()) this.fitView(surface.view)
  }
}
