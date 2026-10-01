/**
 * Settings state — a small Zustand store holding the loaded config, live
 * platform statuses, static platform metadata and the local send history.
 * IPC orchestration lives in `hooks.ts`; this is pure state + setters, so any
 * section can subscribe to just the slice it renders.
 */
import { create } from 'zustand'
import type {
  AppConfig,
  PlatformMeta,
  PlatformRuntimeStatus,
  SendHistoryEntry
} from '@shared/types'

interface SettingsState {
  config: AppConfig | null
  statuses: PlatformRuntimeStatus[]
  meta: PlatformMeta[]
  history: SendHistoryEntry[]

  setConfig: (config: AppConfig) => void
  setStatuses: (statuses: PlatformRuntimeStatus[]) => void
  setMeta: (meta: PlatformMeta[]) => void
  setHistory: (history: SendHistoryEntry[]) => void
}

export const useSettingsStore = create<SettingsState>((set) => ({
  config: null,
  statuses: [],
  meta: [],
  history: [],

  setConfig: (config) => set({ config }),
  setStatuses: (statuses) => set({ statuses }),
  setMeta: (meta) => set({ meta }),
  setHistory: (history) => set({ history })
}))
