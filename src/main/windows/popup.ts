/**
 * The search popup window: a compact, frameless, always-on-top panel that
 * appears near the tray/cursor and stays put until the user dismisses it — the
 * "invoke → search → send" surface.
 *
 * It deliberately does NOT hide on blur. It used to, and that made the panel
 * impossible to work in: reaching for anything outside it — a browser to copy a
 * link from, the platform window it had just opened, the settings screen —
 * dismissed it, taking the draft, the selection and any staged file with it. A
 * popup that disappears when you look away is one you cannot use for more than
 * one action. Dismissal is now explicit: the close button, Escape, or the
 * controller (shortcut toggle, focus mode, lock/suspend).
 *
 * It owns only window mechanics (geometry, show/hide, focus behaviour, content
 * resize). All content and interaction live in the popup renderer; all data
 * flows over typed IPC. The controller decides *when* to show it (shortcut,
 * tray click) and whether focus-mode should suppress it.
 */
import { BrowserWindow, screen } from 'electron'
import { is } from '@electron-toolkit/utils'
import { loadRenderer, preloadPath } from './renderer-url'
import { appIconPath } from '@main/paths'

const DEFAULT_WIDTH = 410
const DEFAULT_HEIGHT = 530
const SCREEN_MARGIN = 20

export interface Anchor {
  x: number
  y: number
}

export class PopupWindow {
  private readonly window: BrowserWindow
  private lastAnchor: Anchor | null = null
  private customPosition: { x: number; y: number } | null = null

  /**
   * The underlying window, for callers that need to *parent* something to it —
   * notably the attach-file chooser, which should be modal to the popup it was
   * opened from rather than appearing behind an always-on-top window.
   */
  get browserWindow(): BrowserWindow {
    return this.window
  }

  constructor() {
    this.window = new BrowserWindow({
      width: DEFAULT_WIDTH,
      height: DEFAULT_HEIGHT,
      show: false,
      frame: false,
      transparent: true,
      resizable: false,
      movable: true,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: !is.dev,
      hasShadow: true,
      roundedCorners: true,
      alwaysOnTop: true,
      icon: appIconPath(),
      webPreferences: {
        preload: preloadPath('popup'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: false
      }
    })

    // Float above normal windows, and remain available over fullscreen apps.
    this.window.setAlwaysOnTop(true, 'floating')
    this.window.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })

    void loadRenderer(this.window, 'popup')
  }

  get webContents() {
    return this.window.webContents
  }

  isVisible(): boolean {
    return this.window.isVisible()
  }

  /** Show anchored near a point (tray icon or cursor) or at bottom-left by default. */
  show(anchor?: Anchor): void {
    if (anchor) {
      this.lastAnchor = anchor
      this.customPosition = null
    }
    this.reposition()
    this.window.show()
    this.window.focus()
  }

  /** Force popup to front so it reliably surfaces over external windows. */
  forceShowAndFocus(): void {
    this.reposition()
    this.window.show()
    this.window.setAlwaysOnTop(true, 'screen-saver')
    this.window.focus()
    // Dropped back to the ordinary floating level once it is up: 'screen-saver'
    // also floats above the tray and the lock screen, which is only wanted for
    // the moment it takes to beat whatever stole the foreground.
    setTimeout(() => {
      if (!this.window.isDestroyed()) {
        this.window.setAlwaysOnTop(true, 'floating')
      }
    }, 400)
  }

  hide(): void {
    if (this.window.isVisible()) this.window.hide()
  }

  toggle(anchor?: Anchor): void {
    if (this.window.isVisible()) this.hide()
    else this.show(anchor)
  }

  /** Move the popup window by delta dx, dy. */
  moveBy(dx: number, dy: number): { x: number; y: number } {
    const [x, y] = this.window.getPosition()
    const [w, h] = this.window.getSize()
    const display = screen.getDisplayNearestPoint({ x, y })
    const area = display.workArea
    const nextX = Math.min(Math.max(x + Math.round(dx), area.x), area.x + area.width - w)
    const nextY = Math.min(Math.max(y + Math.round(dy), area.y), area.y + area.height - h)
    this.window.setPosition(nextX, nextY)
    this.customPosition = { x: nextX, y: nextY }
    return { x: nextX, y: nextY }
  }

  /** Resize to the renderer's measured content height (width stays fixed). */
  resizeToContent(width: number, height: number): void {
    const w = Math.round(width) || DEFAULT_WIDTH
    const h = Math.max(160, Math.round(height))
    this.window.setContentSize(w, h)
    this.reposition()
  }

  destroy(): void {
    if (!this.window.isDestroyed()) this.window.destroy()
  }

  // --- internals -----------------------------------------------------------

  /** Position the popup: bottom-left of workArea by default, or near anchor. */
  private reposition(): void {
    const [w, h] = this.window.getSize()
    
    // If the user manually dragged it during this session, preserve their placement
    if (this.customPosition) {
      const display = screen.getDisplayNearestPoint(this.customPosition)
      const area = display.workArea
      const x = Math.min(Math.max(this.customPosition.x, area.x), area.x + area.width - w)
      const y = Math.min(Math.max(this.customPosition.y, area.y), area.y + area.height - h)
      this.window.setPosition(x, y)
      return
    }

    if (this.lastAnchor) {
      const display = screen.getDisplayNearestPoint(this.lastAnchor)
      const area = display.workArea
      let x = this.lastAnchor.x - w / 2
      let y = this.lastAnchor.y - h - SCREEN_MARGIN
      x = Math.min(Math.max(x, area.x + SCREEN_MARGIN), area.x + area.width - w - SCREEN_MARGIN)
      y = Math.min(Math.max(y, area.y + SCREEN_MARGIN), area.y + area.height - h - SCREEN_MARGIN)
      this.window.setPosition(Math.round(x), Math.round(y))
    } else {
      // Default: Bottom-Left corner of primary work area
      const display = screen.getPrimaryDisplay()
      const area = display.workArea
      const x = area.x + SCREEN_MARGIN
      const y = area.y + area.height - h - SCREEN_MARGIN
      this.window.setPosition(Math.round(x), Math.round(y))
    }
  }
}
