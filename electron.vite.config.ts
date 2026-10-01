import { resolve } from 'node:path'
import { defineConfig, externalizeDepsPlugin } from 'electron-vite'
import react from '@vitejs/plugin-react'

/**
 * electron-vite configuration.
 *
 * Three build targets:
 *  - main:     the Electron main process (single entry).
 *  - preload:  one preload bundle per window (popup / settings / mascot). Each
 *              exposes only a narrow, typed IPC surface via contextBridge.
 *  - renderer: three independent React apps sharing one Vite dev server, each
 *              with its own HTML entry point.
 *
 * Path aliases mirror the tsconfig `paths` so imports read identically in the
 * editor, at typecheck time, and at bundle time.
 */
export default defineConfig({
  main: {
    plugins: [externalizeDepsPlugin()],
    resolve: {
      alias: {
        '@shared': resolve('src/shared'),
        '@main': resolve('src/main')
      }
    },
    build: {
      rollupOptions: {
        input: {
          index: resolve('src/main/index.ts')
        }
      }
    }
  },
  preload: {
    plugins: [externalizeDepsPlugin()],
    resolve: {
      alias: {
        '@shared': resolve('src/shared')
      }
    },
    build: {
      rollupOptions: {
        input: {
          'popup-preload': resolve('src/preload/popup-preload.ts'),
          'settings-preload': resolve('src/preload/settings-preload.ts'),
          'mascot-preload': resolve('src/preload/mascot-preload.ts')
        }
      }
    }
  },
  renderer: {
    root: 'src/renderer',
    resolve: {
      alias: {
        '@renderer': resolve('src/renderer'),
        '@shared': resolve('src/shared')
      }
    },
    plugins: [react()],
    build: {
      rollupOptions: {
        input: {
          popup: resolve('src/renderer/popup/index.html'),
          settings: resolve('src/renderer/settings/index.html'),
          mascot: resolve('src/renderer/mascot/index.html')
        }
      }
    }
  }
})
