/**
 * Settings preload: exposes the same full typed bridge as `window.syncpaws`.
 *
 * The settings renderer needs the whole API (platform connect/disconnect, config
 * read/write, history), so it shares the popup's surface rather than a subset.
 */
import { contextBridge } from 'electron'
import { buildApi } from './api'

contextBridge.exposeInMainWorld('syncpaws', buildApi())
