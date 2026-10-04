/**
 * Main-process entry point.
 *
 * Deliberately thin: enforce a single instance, wait for `ready`, then hand off
 * to {@link AppController} (which owns all real logic) and register the typed
 * IPC handlers. SyncPaws is a tray app, so it does NOT quit when windows close.
 */
import { app, session } from 'electron'
import { electronApp } from '@electron-toolkit/utils'
import { AppController } from './app-controller'
import { registerIpcHandlers } from './ipc/handlers'
import { logger } from './logger'

const log = logger.scoped('main')

process.on('uncaughtException', (err) => {
  console.error('[UNCAUGHT EXCEPTION]', err)
})
// Prevent window background throttling on Windows
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows')

// A single running instance owns the tray, shortcut and platform sessions.
if (!app.requestSingleInstanceLock()) {
  console.log('[MAIN] Another instance is running, quitting.')
  app.quit()
} else {
  let controller: AppController | null = null

  app.on('second-instance', () => {
    // A second launch just means "show me" — surface the popup forcefully.
    controller?.openPopup(undefined, true)
  })

  app.whenReady().then(async () => {
    electronApp.setAppUserModelId('SyncPaws')
    if (process.platform === 'win32') {
      app.setAppUserModelId('SyncPaws')
    }

    // Pre-grant microphone permissions so getUserMedia starts instantly with 0ms check latency
    session.defaultSession.setPermissionCheckHandler((_webContents, permission) => {
      return permission === 'media'
    })
    session.defaultSession.setPermissionRequestHandler((_webContents, permission, callback) => {
      if (permission === 'media') return callback(true)
      callback(false)
    })

    controller = new AppController()
    // `start()` now returns as soon as the tray, the shortcut and the mascot are
    // up — the AI subsystem it kicks off finishes later and registers its own
    // channels when it does. So this line no longer waits on sql.js.
    await controller.start()
    registerIpcHandlers(controller)
    // No dock icon: SyncPaws lives in the menu bar / system tray.
    if (process.platform === 'darwin') app.dock?.hide()
    log.info('ready')
  })

  // macOS: re-open the popup when the app is activated with no windows.
  app.on('activate', () => controller?.openPopup(undefined, true))

  // Tray app: keep running after all windows are closed.
  app.on('window-all-closed', () => {
    /* intentionally no quit */
  })

  /**
   * Hold the quit open just long enough to flush browser sessions to disk.
   *
   * This is the one shutdown step that must not be skipped. Chromium batches
   * cookie and local-storage writes, and the partition holding a provider's
   * refreshed session token can still have it in memory at the moment the process
   * ends — which is how a login that was perfectly valid turns into "sign in
   * again" on the next launch. `preventDefault` here stops the quit, the flush
   * runs, and the second `app.quit()` goes straight through on the guard below.
   *
   * Bounded deliberately: a wedged flush is not a reason the user cannot close the
   * app, so it gets a few seconds and is then abandoned.
   */
  let flushingBeforeQuit = false
  app.on('before-quit', (event) => {
    if (flushingBeforeQuit) return
    flushingBeforeQuit = true
    event.preventDefault()

    const flush = controller?.flushSessions() ?? Promise.resolve()
    const bounded = Promise.race([
      flush,
      new Promise<void>((resolve) => setTimeout(resolve, 3000))
    ])
    void bounded.finally(() => {
      controller?.dispose()
      app.quit()
    })
  })
}
