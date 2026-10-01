/**
 * Ambient global augmentation: teaches TypeScript that the preload bridges have
 * placed `syncpaws` / `mascot` on `window`. Included by the web tsconfig (via
 * `src/preload/*.d.ts`) so every renderer gets full autocomplete and checking.
 *
 * Each renderer only ever touches the bridge its own preload installed
 * (`syncpaws` in popup/settings, `mascot` in the mascot window); they are typed
 * as always-present because, within a given renderer, the matching bridge is
 * guaranteed to exist.
 */
import type { MascotApi, SyncPawsApi } from '@shared/api'

declare global {
  interface Window {
    /** Installed by popup-preload / settings-preload. */
    syncpaws: SyncPawsApi
    /** Installed by mascot-preload. */
    mascot: MascotApi
  }
}

export {}
