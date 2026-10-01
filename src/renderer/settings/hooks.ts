/**
 * Settings hooks — the glue between the store and the typed bridge.
 *
 *  - `useSettingsLifecycle` does the initial load and subscribes to the live
 *    config/status pushes from main.
 *  - `usePatchConfig` returns an updater that persists a partial config and
 *    optimistically reflects the returned value (the ConfigChanged event that
 *    follows reconciles anything else).
 *  - `useRefreshHistory` re-pulls the local send history on demand.
 */
import { useCallback, useEffect } from 'react'
import type { AppConfig } from '@shared/types'
import { useSettingsStore } from './store'

/** Initial data pull + subscriptions to main→renderer config/status pushes. */
export function useSettingsLifecycle(): void {
  useEffect(() => {
    const { setConfig, setStatuses, setMeta, setHistory } = useSettingsStore.getState()

    void window.syncpaws.getConfig().then(setConfig)
    void window.syncpaws.getPlatformStatuses().then(setStatuses)
    void window.syncpaws.getPlatformMeta().then(setMeta)
    void window.syncpaws.getSendHistory().then(setHistory)

    const offConfig = window.syncpaws.onConfigChanged((config) => setConfig(config))
    const offStatus = window.syncpaws.onPlatformStatus((statuses) => setStatuses(statuses))

    return () => {
      offConfig()
      offStatus()
    }
  }, [])
}

/** Persist a partial config change and reflect the resulting config. */
export function usePatchConfig(): (patch: Partial<AppConfig>) => Promise<void> {
  return useCallback(async (patch: Partial<AppConfig>) => {
    const next = await window.syncpaws.setConfig(patch)
    useSettingsStore.getState().setConfig(next)
  }, [])
}

/** Re-pull the local send history (after a clear, or to refresh). */
export function useRefreshHistory(): () => Promise<void> {
  return useCallback(async () => {
    const history = await window.syncpaws.getSendHistory()
    useSettingsStore.getState().setHistory(history)
  }, [])
}
