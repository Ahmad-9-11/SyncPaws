/**
 * GeneralSection — the app-wide preferences: appearance, the global shortcut,
 * launch-on-startup, focus mode, the mascot toggle and how many recent contacts
 * the popup shows by default. Every change persists immediately via the config
 * bridge; there is no explicit Save.
 */
import type { ThemePreference } from '@shared/types'
import { useSettingsStore } from './store'
import { usePatchConfig } from './hooks'
import { Section, SettingRow, Toggle, Segmented } from './controls'
import { ShortcutInput } from './ShortcutInput'

const THEME_OPTIONS: { value: ThemePreference; label: string }[] = [
  { value: 'auto', label: 'Auto' },
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' }
]

export function GeneralSection(): JSX.Element | null {
  const config = useSettingsStore((s) => s.config)
  const patch = usePatchConfig()

  if (!config) return null

  return (
    <Section title="General">
      <SettingRow label="Appearance" description="Match the system, or lock light/dark.">
        <Segmented
          ariaLabel="Appearance"
          options={THEME_OPTIONS}
          value={config.theme}
          onChange={(theme) => void patch({ theme })}
        />
      </SettingRow>

      <SettingRow label="Global shortcut" description="Press this anywhere to open SyncPaws.">
        <ShortcutInput />
      </SettingRow>

      <SettingRow
        label="Launch at login"
        description="Start SyncPaws automatically when you sign in."
      >
        <Toggle
          label="Launch at login"
          checked={config.launchOnStartup}
          onChange={(launchOnStartup) => void patch({ launchOnStartup })}
        />
      </SettingRow>

      <SettingRow
        label="Focus mode"
        description="Suppress the popup entirely — the shortcut and tray stay silent until you turn this off."
      >
        <Toggle
          label="Focus mode"
          checked={config.focusMode}
          onChange={(focusMode) => void patch({ focusMode })}
        />
      </SettingRow>

      <SettingRow
        label="Desk mascot"
        description="Show the floating cat that opens SyncPaws when tapped."
      >
        <Toggle
          label="Desk mascot"
          checked={config.mascotEnabled}
          onChange={(mascotEnabled) => void patch({ mascotEnabled })}
        />
      </SettingRow>
    </Section>
  )
}
