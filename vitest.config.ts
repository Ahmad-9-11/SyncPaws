import { resolve } from 'node:path'
import { defineConfig } from 'vitest/config'

/**
 * Vitest runs only against pure, Electron-free logic (search ranking, fuzzy
 * matching, config normalisation). Anything that imports `electron` is out of
 * scope here — that code is exercised manually / in integration, not in unit
 * tests, because it needs a live Electron runtime.
 */
export default defineConfig({
  resolve: {
    alias: {
      '@shared': resolve('src/shared'),
      '@main': resolve('src/main')
    }
  },
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts', 'src/shared/**/*.test.ts'],
    coverage: {
      provider: 'v8',
      include: ['src/shared/**/*.ts'],
      exclude: ['src/shared/**/*.test.ts']
    }
  },
  css: false
})
