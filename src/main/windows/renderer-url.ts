/**
 * Resolve where a renderer's HTML and preload bundle live, working in both
 * `electron-vite` dev (HMR dev server) and production (files under `out/`).
 *
 * Path resolution is deliberately based on `app.getAppPath()` rather than
 * `__dirname`: the project ships as ESM (`"type": "module"`), where `__dirname`
 * doesn't exist, and `app.getAppPath()` points at the app root (project root in
 * dev, `app.asar` when packaged) in every module format.
 */
import { join } from 'node:path'
import { app, type BrowserWindow } from 'electron'
import { is } from '@electron-toolkit/utils'
import { envFlag } from '../env'

export type RendererName = 'popup' | 'settings' | 'mascot'

/**
 * Absolute path to a preload bundle (always emitted to disk, dev and prod).
 *
 * The extension is `.mjs`, not `.js`: the package is `"type": "module"`, so
 * electron-vite emits every preload chunk as `.mjs`. Electron loads these as
 * ESM preloads, which is supported because our windows run with `sandbox: false`.
 */
export function preloadPath(name: RendererName): string {
  return join(app.getAppPath(), 'out', 'preload', `${name}-preload.mjs`)
}

/** Load the given renderer into a window: dev server URL in dev, file in prod. */
export async function loadRenderer(window: BrowserWindow, name: RendererName): Promise<void> {
  // Optional dev affordance: auto-open DevTools when SYNCPAWS_DEVTOOLS is set
  // (see `.env.example`). Dev-only, and detached so it never steals the frameless
  // popup's focus/layout. Fires once per load.
  if (is.dev && envFlag('SYNCPAWS_DEVTOOLS')) {
    window.webContents.once('did-finish-load', () => {
      window.webContents.openDevTools({ mode: 'detach' })
    })
  }

  const devServer = process.env['ELECTRON_RENDERER_URL']
  if (is.dev && devServer) {
    const url = `${devServer}/${name}/index.html`
    try {
      await window.loadURL(url)
    } catch (err) {
      console.warn(`[loadRenderer] Failed to load ${url}, retrying in 1s:`, err)
      setTimeout(async () => {
        if (!window.isDestroyed()) {
          try {
            await window.loadURL(url)
          } catch (retryErr) {
            console.error(`[loadRenderer] Retry loading ${url} failed:`, retryErr)
          }
        }
      }, 1000)
    }
    return
  }
  return window.loadFile(join(app.getAppPath(), 'out', 'renderer', name, 'index.html'))
}
