/**
 * Theme resolution. Owns the single source of truth for light/dark by driving
 * Electron's `nativeTheme`, so the tray icon, popup, settings and mascot all
 * agree. `auto` follows the OS; `light`/`dark` pin it. OS changes (only relevant
 * under `auto`) are surfaced through `onChange` so every surface can re-theme.
 */
import { nativeTheme } from 'electron'
import type { ResolvedTheme, ThemePreference } from '@shared/types'

type ThemeListener = (theme: ResolvedTheme) => void

export class ThemeService {
  private readonly listeners = new Set<ThemeListener>()

  constructor() {
    // Fires when the OS scheme changes (auto) or when we set `themeSource`.
    nativeTheme.on('updated', () => this.emit())
  }

  /** Map the user's preference onto Electron's tri-state theme source. */
  apply(preference: ThemePreference): void {
    nativeTheme.themeSource = preference === 'auto' ? 'system' : preference
  }

  /** The concrete light/dark value right now. */
  resolved(): ResolvedTheme {
    return nativeTheme.shouldUseDarkColors ? 'dark' : 'light'
  }

  onChange(listener: ThemeListener): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  private emit(): void {
    const theme = this.resolved()
    for (const listener of this.listeners) listener(theme)
  }
}
