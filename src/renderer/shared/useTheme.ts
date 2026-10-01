/**
 * useTheme — subscribe a renderer to the resolved (light/dark) theme and reflect
 * it on `<html data-theme>`, which is what drives the `--sp-*` variables in
 * theme.css. Works for any bridge that exposes `getResolvedTheme` +
 * `onThemeChanged` (both `window.syncpaws` and `window.mascot` qualify).
 */
import { useEffect, useState } from 'react'
import type { ResolvedTheme } from '@shared/types'
import type { Unsubscribe } from '@shared/api'

interface ThemeSource {
  getResolvedTheme(): Promise<ResolvedTheme>
  onThemeChanged(cb: (theme: ResolvedTheme) => void): Unsubscribe
}

/** Apply a theme to the document root so the CSS variables flip. */
function applyTheme(theme: ResolvedTheme): void {
  document.documentElement.setAttribute('data-theme', theme)
}

export function useTheme(source?: ThemeSource): ResolvedTheme {
  const [theme, setTheme] = useState<ResolvedTheme>('light')

  useEffect(() => {
    if (!source || !source.getResolvedTheme) return
    let active = true
    void source.getResolvedTheme().then((initial) => {
      if (!active) return
      setTheme(initial)
      applyTheme(initial)
    })
    const unsubscribe = source.onThemeChanged ? source.onThemeChanged((next) => {
      setTheme(next)
      applyTheme(next)
    }) : undefined
    return () => {
      active = false
      unsubscribe?.()
    }
  }, [source])

  return theme
}
