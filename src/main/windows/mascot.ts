/**
 * The mascot window: a small, frameless, transparent, always-on-top widget that
 * floats in a screen corner. It is click-through *everywhere except the cat*:
 * the window starts ignoring mouse events (with `forward: true` so pointer-move
 * still reaches the renderer), the renderer detects when the pointer is over the
 * cat art and asks main to briefly capture the mouse so the click registers,
 * then releases it again on mouse-out.
 *
 * The window is intentionally non-focusable so it never steals focus from the
 * user's real work; hit-testing for the cat still works regardless of focus.
 */
import { BrowserWindow, screen } from 'electron'
import { loadRenderer, preloadPath } from './renderer-url'
import { appIconPath } from '@main/paths'

// A little larger than the art so the pounce (scale 1.12) and tail-sway never
// clip against the window edge.
const SIZE = 120
const MARGIN = 24

export class MascotWindow {
  private window: BrowserWindow | null = null
  // Kept as a stable reference so we can detach it when the window is destroyed.
  private readonly onDisplayChange = (): void => this.reposition()

  constructor(
    private readonly getSavedPosition?: () => { x: number; y: number } | null | undefined,
    private readonly onSavePosition?: (pos: { x: number; y: number }) => void,
    private readonly onVisibilityChange?: () => void
  ) {}

  /** Create and show the mascot (idempotent). */
  show(): void {
    if (this.window && !this.window.isDestroyed()) {
      this.window.showInactive()
      this.window.setAlwaysOnTop(true)
      this.onVisibilityChange?.()
      return
    }
    this.window = this.create()
  }

  /** Destroy the mascot window entirely (used when disabled in settings). */
  hide(): void {
    this.detachDisplayListeners()
    if (this.window && !this.window.isDestroyed()) this.window.destroy()
    this.window = null
    this.onVisibilityChange?.()
  }

  isVisible(): boolean {
    return !!this.window && !this.window.isDestroyed() && this.window.isVisible()
  }

  get webContents() {
    return this.window && !this.window.isDestroyed() ? this.window.webContents : null
  }

  /** Toggle click-through. `ignore` true = clicks pass through to apps behind. */
  setIgnoreMouse(ignore: boolean): void {
    if (this.window && !this.window.isDestroyed()) {
      this.window.setIgnoreMouseEvents(ignore, { forward: true })
    }
  }

  /** Move the window by screen delta (dx, dy), clamped to screen work area. */
  moveBy(dx: number, dy: number): { x: number; y: number } {
    if (!this.window || this.window.isDestroyed()) return { x: 0, y: 0 }
    const [curX, curY] = this.window.getPosition()
    const targetX = curX + dx
    const targetY = curY + dy
    const clamped = this.clampToDisplay(targetX, targetY)
    this.window.setPosition(clamped.x, clamped.y)
    return clamped
  }

  /** Save current window position to persistent store. */
  saveCurrentPosition(): void {
    if (!this.window || this.window.isDestroyed()) return
    const [x, y] = this.window.getPosition()
    this.onSavePosition?.({ x, y })
  }

  /** Centre of the window in screen coordinates (for cursor-tracking geometry). */
  getCenter(): { x: number; y: number } | null {
    if (!this.window || this.window.isDestroyed()) return null
    const [x, y] = this.window.getPosition()
    return { x: x + SIZE / 2, y: y + SIZE / 2 }
  }

  private create(): BrowserWindow {
    const { x, y } = this.getInitialPosition()
    const window = new BrowserWindow({
      width: SIZE,
      height: SIZE,
      x,
      y,
      show: true,
      frame: false,
      transparent: true,
      resizable: false,
      movable: true,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      focusable: false,
      hasShadow: false,
      alwaysOnTop: true,
      icon: appIconPath(),
      webPreferences: {
        preload: preloadPath('mascot'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: false
      }
    })

    window.setAlwaysOnTop(true)
    try {
      window.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
    } catch {
      // not supported on all platforms
    }
    // Start click-through; renderer captures the mouse only over the cat pixels.
    window.setIgnoreMouseEvents(true, { forward: true })

    const showIt = (): void => {
      if (!window.isDestroyed()) {
        window.showInactive()
        window.setAlwaysOnTop(true)
        this.onVisibilityChange?.()
      }
    }

    window.once('ready-to-show', showIt)
    window.webContents.once('did-finish-load', showIt)
    setTimeout(showIt, 300)

    window.webContents.on('did-fail-load', (_event, errorCode, errorDescription, validatedURL) => {
      console.error(`[Mascot] Failed to load ${validatedURL}: ${errorDescription} (${errorCode})`)
    })

    // Keep the mascot on-screen when the display layout changes
    // (resolution switch, DPI change, monitor added/removed, taskbar moved).
    screen.on('display-metrics-changed', this.onDisplayChange)
    screen.on('display-removed', this.onDisplayChange)
    screen.on('display-added', this.onDisplayChange)
    void loadRenderer(window, 'mascot')
    return window
  }

  private getInitialPosition(): { x: number; y: number } {
    const display = screen.getPrimaryDisplay()
    const { width, height, x, y } = display.workArea
    const defaultPos = {
      x: x + width - SIZE - MARGIN,
      y: y + height - SIZE - MARGIN
    }

    const saved = this.getSavedPosition?.()
    if (saved && typeof saved.x === 'number' && typeof saved.y === 'number') {
      const clamped = this.clampToDisplay(saved.x, saved.y)
      if (clamped.x >= 0 && clamped.y >= 0) return clamped
    }
    return defaultPos
  }

  private clampToDisplay(x: number, y: number): { x: number; y: number } {
    const display = screen.getDisplayNearestPoint({ x: x + SIZE / 2, y: y + SIZE / 2 })
    const area = display.workArea
    const minX = area.x
    const maxX = area.x + area.width - SIZE
    const minY = area.y
    const maxY = area.y + area.height - SIZE
    return {
      x: Math.min(Math.max(x, minX), maxX),
      y: Math.min(Math.max(y, minY), maxY)
    }
  }

  /** Re-position the window to keep it on-screen after a display change. */
  private reposition(): void {
    if (!this.window || this.window.isDestroyed()) return
    const { x, y } = this.getInitialPosition()
    this.window.setPosition(x, y)
  }

  private detachDisplayListeners(): void {
    screen.removeListener('display-metrics-changed', this.onDisplayChange)
    screen.removeListener('display-removed', this.onDisplayChange)
    screen.removeListener('display-added', this.onDisplayChange)
  }
}
