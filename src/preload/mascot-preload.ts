/**
 * Mascot preload: exposes the deliberately narrow `window.mascot` bridge.
 *
 * The mascot only reacts to cursor/armed/visibility pushes and reports its own
 * clicks + hover-driven click-through, so it gets a focused surface rather than
 * the full search/send API.
 */
import { contextBridge } from 'electron'
import { buildMascotApi } from './api'

contextBridge.exposeInMainWorld('mascot', buildMascotApi())
