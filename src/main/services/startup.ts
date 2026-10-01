/**
 * Launch-on-startup toggle. Thin wrapper over Electron's login-item API so the
 * controller doesn't hard-code platform quirks. `openAsHidden` means we boot
 * straight to the tray on macOS rather than flashing a window.
 */
import { app } from 'electron'

export function applyLaunchOnStartup(enabled: boolean): void {
  app.setLoginItemSettings({ openAtLogin: enabled, openAsHidden: true })
}
