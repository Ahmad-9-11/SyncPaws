/**
 * Resolve paths to bundled, non-code resources (tray icons, app icons) so the
 * same call works in dev and in a packaged app.
 *
 * In dev, resources live under the project's `resources/` dir; when packaged
 * (electron-builder `extraResources`) they sit next to the app under
 * `process.resourcesPath`.
 */
import { join } from 'node:path'
import { app } from 'electron'

export function resourcePath(...segments: string[]): string {
  const base = app.isPackaged ? process.resourcesPath : app.getAppPath()
  return join(base, 'resources', ...segments)
}

export function appIconPath(): string {
  const base = app.isPackaged ? process.resourcesPath : app.getAppPath()
  if (process.platform === 'win32') {
    return join(base, 'assets', 'icons', 'app.ico')
  }
  return join(base, 'assets', 'icons', 'app.png')
}

export function appPngIconPath(): string {
  const base = app.isPackaged ? process.resourcesPath : app.getAppPath()
  return join(base, 'assets', 'icons', 'app.png')
}
