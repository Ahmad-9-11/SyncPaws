/**
 * The settings window: a normal, single-instance app window (create on first
 * open, focus thereafter). Holds no state itself — the settings renderer reads
 * and writes everything through typed config IPC.
 */
import { BrowserWindow } from 'electron'
import { loadRenderer, preloadPath } from './renderer-url'
import { appIconPath } from '@main/paths'

export class SettingsWindow {
  private window: BrowserWindow | null = null

  /** Open the window, or focus it if already open. */
  open(): void {
    if (this.window && !this.window.isDestroyed()) {
      this.window.show()
      this.window.focus()
      return
    }
    this.window = this.create()
  }

  get webContents() {
    return this.window && !this.window.isDestroyed() ? this.window.webContents : null
  }

  private create(): BrowserWindow {
    const window = new BrowserWindow({
      width: 760,
      height: 600,
      minWidth: 640,
      minHeight: 480,
      show: false,
      title: 'SyncPaws Settings',
      icon: appIconPath(),
      autoHideMenuBar: true,
      webPreferences: {
        preload: preloadPath('settings'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: false
      }
    })

    window.once('ready-to-show', () => window.show())
    window.on('closed', () => {
      this.window = null
    })

    void loadRenderer(window, 'settings')
    return window
  }
}
