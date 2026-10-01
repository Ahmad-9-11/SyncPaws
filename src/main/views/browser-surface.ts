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
 * Standard modern desktop Chrome user agent.
 * Strips 'Electron/x.y.z' tokens so web apps like WhatsApp Web, Instagram and
 * chatgpt.com don't block access or display "Update Google Chrome" messages.
 */
export const CHROME_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36'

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
    private readonly host: SurfaceHostBridge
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

  async loadURL(url: string, timeoutMs = 12000): Promise<void> {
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

    const surface = new BrowserSurface<Id>(id, view, this)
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
