/**
 * Persistent application config, backed by `electron-store` (native JSON in the
 * OS user-data dir — no third-party sync, matching the app's privacy stance).
 *
 * The rest of the app never touches `electron-store` directly; it goes through
 * this typed facade, which:
 *   - guarantees a fully-populated {@link AppConfig} even if the on-disk file is
 *     older/partial (new platforms are back-filled from defaults);
 *   - deep-merges nested maps (`platforms`, `contactPreferences`) on update so a
 *     partial patch never drops sibling keys;
 *   - fans out a single `onChange` notification the controller uses to react
 *     (re-register shortcut, toggle mascot, push `ConfigChanged` to renderers).
 */
import Store from 'electron-store'
import type { AppConfig, PlatformConfig, PlatformId } from '@shared/types'
import { PLATFORM_IDS } from '@shared/types'
import { createDefaultConfig } from '@shared/defaults'

type ConfigListener = (config: AppConfig) => void

export class ConfigStore {
  private readonly store: Store<AppConfig>
  private readonly listeners = new Set<ConfigListener>()

  constructor() {
    this.store = new Store<AppConfig>({
      name: 'syncpaws-config',
      defaults: createDefaultConfig()
    })
  }

  /** Current config, guaranteed complete (missing platforms back-filled). */
  get(): AppConfig {
    return this.normalize(this.store.store)
  }

  /**
   * Apply a shallow patch, deep-merging the two nested maps, persist it, and
   * notify listeners. Returns the resulting complete config.
   */
  update(patch: Partial<AppConfig>): AppConfig {
    const current = this.get()
    const next: AppConfig = {
      ...current,
      ...patch,
      platforms: this.mergePlatforms(current.platforms, patch.platforms),
      contactPreferences: {
        ...current.contactPreferences,
        ...(patch.contactPreferences ?? {})
      }
    }
    this.store.set(next)
    this.emit(next)
    return next
  }

  /** Convenience: toggle one platform's enabled flag. */
  setPlatformEnabled(id: PlatformId, enabled: boolean): AppConfig {
    return this.update({ platforms: { [id]: { enabled } } as Record<PlatformId, PlatformConfig> })
  }

  /** Convenience: remember which platform to prefer for a merged identity. */
  setContactPreference(identityKey: string, platformId: PlatformId): AppConfig {
    return this.update({ contactPreferences: { [identityKey]: platformId } })
  }

  /** Subscribe to config changes. Returns an unsubscribe function. */
  onChange(listener: ConfigListener): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  // --- internals -----------------------------------------------------------

  private emit(config: AppConfig): void {
    for (const listener of this.listeners) listener(config)
  }

  private mergePlatforms(
    current: Record<PlatformId, PlatformConfig>,
    patch?: Partial<Record<PlatformId, PlatformConfig>>
  ): Record<PlatformId, PlatformConfig> {
    const merged = {} as Record<PlatformId, PlatformConfig>
    for (const id of PLATFORM_IDS) {
      merged[id] = { ...current[id], ...(patch?.[id] ?? {}) }
    }
    return merged
  }

  /** Back-fill any platform missing from an older on-disk config. */
  private normalize(raw: AppConfig): AppConfig {
    const defaults = createDefaultConfig()
    const platforms = {} as Record<PlatformId, PlatformConfig>
    for (const id of PLATFORM_IDS) {
      platforms[id] = raw.platforms?.[id] ?? defaults.platforms[id]
    }
    return {
      ...defaults,
      ...raw,
      platforms,
      contactPreferences: raw.contactPreferences ?? {}
    }
  }
}
