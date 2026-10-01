/**
 * Main-process entry point.
 *
 * Deliberately thin: enforce a single instance, wait for `ready`, then hand off
 * to {@link AppController} (which owns all real logic) and register the typed
 * IPC handlers. SyncPaws is a tray app, so it does NOT quit when windows close.
 */
import { app } from 'electron'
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
    controller = new AppController()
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

  app.on('before-quit', () => {
    controller?.dispose()
  })
}
