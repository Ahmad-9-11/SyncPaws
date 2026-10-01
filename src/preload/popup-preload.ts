/**
 * Popup preload: exposes the full typed SyncPaws bridge as `window.syncpaws`.
 *
 * Runs with `contextIsolation: true`, so `contextBridge` is the only channel
 * into the renderer's world — the renderer never touches `ipcRenderer` directly.
 */
import { contextBridge } from 'electron'
import { buildApi } from './api'

contextBridge.exposeInMainWorld('syncpaws', buildApi())
