/**
 * The system-tray presence — the app's always-available anchor.
 *
 * Responsibilities kept here: the icon (theme-aware, with a distinct "armed"
 * variant when an image is on the clipboard), the tooltip, the right-click
 * menu, left-click to toggle the popup, and accepting files dropped onto the
 * tray. Everything actionable is delegated back to the controller via the
 * callbacks passed in, so the tray stays a thin view over app state.
 */
import { Menu, Tray, nativeImage, type NativeImage } from 'electron'
import type { AppConfig, ResolvedTheme } from '@shared/types'
import { resourcePath } from './paths'
import type { Logger } from './logger'

export interface TrayCallbacks {
  onTogglePopup: (anchor?: { x: number; y: number }) => void
  onOpenSettings: () => void
  onToggleFocusMode: () => void
  onDropImage: (filePath: string) => void
  onQuit: () => void
}

export class SyncPawsTray {
  private tray: Tray | null = null
  private theme: ResolvedTheme = 'light'
  private armed = false

  constructor(
    private readonly callbacks: TrayCallbacks,
    private readonly log: Logger
  ) {}

  /** Create the tray icon and wire its interactions. Call once, after ready. */
  init(config: AppConfig, theme: ResolvedTheme): void {
    this.theme = theme
    this.tray = new Tray(this.resolveIcon())
    this.tray.setToolTip('SyncPaws — click to search & send')

    this.tray.on('click', (_event, bounds) => {
      // Anchor the popup to the tray icon so it appears right where the user clicked.
      const anchor = bounds ? { x: bounds.x + bounds.width / 2, y: bounds.y } : undefined
      this.callbacks.onTogglePopup(anchor)
    })

    // Pre-arm a send by dropping an image file onto the tray (macOS/Windows).
    this.tray.on('drop-files', (_event, files) => {
      const image = files.find((f) => /\.(png|jpe?g|gif|webp|bmp)$/i.test(f))
      if (image) this.callbacks.onDropImage(image)
    })

    this.refreshMenu(config)
    this.log.info('[tray] ready')
  }

  /** Rebuild the context menu to reflect current config (checkbox states). */
  refreshMenu(config: AppConfig): void {
    if (!this.tray) return
    const menu = Menu.buildFromTemplate([
      { label: 'Open SyncPaws', click: () => this.callbacks.onTogglePopup() },
      { label: 'Settings…', click: () => this.callbacks.onOpenSettings() },
      { type: 'separator' },
      {
        label: 'Focus mode (suppress popup)',
        type: 'checkbox',
        checked: config.focusMode,
        click: () => this.callbacks.onToggleFocusMode()
      },
      { type: 'separator' },
      { label: 'Quit SyncPaws', click: () => this.callbacks.onQuit() }
    ])
    this.tray.setContextMenu(menu)
  }

  setTheme(theme: ResolvedTheme): void {
    if (this.theme === theme) return
    this.theme = theme
    this.applyIcon()
  }

  setArmed(armed: boolean): void {
    if (this.armed === armed) return
    this.armed = armed
    this.applyIcon()
    this.tray?.setToolTip(
      armed ? 'SyncPaws — image ready to send' : 'SyncPaws — click to search & send'
    )
  }

  destroy(): void {
    this.tray?.destroy()
    this.tray = null
  }

  // --- internals -----------------------------------------------------------

  private applyIcon(): void {
    this.tray?.setImage(this.resolveIcon())
  }

  /**
   * Load the appropriate tray icon for the current platform/theme/armed state.
   * macOS uses a single template image (the OS tints it); other platforms pick
   * a light/dark asset. Falls back to an empty image (plus a macOS text glyph)
   * if the icon pipeline hasn't produced assets yet, so the tray is never
   * silently missing.
   */
  private resolveIcon(): NativeImage {
    const file =
      process.platform === 'darwin'
        ? this.armed
          ? 'trayArmedTemplate.png'
          : 'trayTemplate.png'
        : `tray-${this.theme}${this.armed ? '-armed' : ''}.png`

    const image = nativeImage.createFromPath(resourcePath('tray', file))
    if (image.isEmpty()) {
      this.log.warn(`[tray] icon not found: ${file} — run "npm run assets:icons"`)
      if (process.platform === 'darwin') this.tray?.setTitle(' 🐾')
      return nativeImage.createEmpty()
    }
    if (process.platform === 'darwin') image.setTemplateImage(true)
    return image
  }
}
