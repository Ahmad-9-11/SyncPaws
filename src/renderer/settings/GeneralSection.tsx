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

      <SettingRow
        label="Recent contacts"
        description="How many recent chats to show before you search."
      >
        <Stepper
          value={config.recentContactsLimit}
          min={1}
          max={20}
          onChange={(recentContactsLimit) => void patch({ recentContactsLimit })}
        />
      </SettingRow>
    </Section>
  )
}

/** A compact −/value/+ number stepper, clamped to [min, max]. */
function Stepper({
  value,
  min,
  max,
  onChange
}: {
  value: number
  min: number
  max: number
  onChange: (next: number) => void
}): JSX.Element {
  const set = (next: number): void => {
    const clamped = Math.min(max, Math.max(min, next))
    if (clamped !== value) onChange(clamped)
  }
  return (
    <div className="flex items-center gap-1 rounded-md bg-surface-3 p-0.5">
      <StepButton label="Decrease" disabled={value <= min} onClick={() => set(value - 1)}>
        −
      </StepButton>
      <span className="w-7 text-center text-caption font-semibold tabular-nums text-fg">
        {value}
      </span>
      <StepButton label="Increase" disabled={value >= max} onClick={() => set(value + 1)}>
        +
      </StepButton>
    </div>
  )
}

function StepButton({
  children,
  label,
  disabled,
  onClick
}: {
  children: string
  label: string
  disabled: boolean
  onClick: () => void
}): JSX.Element {
  return (
    <button
      type="button"
      aria-label={label}
      disabled={disabled}
      onClick={onClick}
      className="flex h-7 w-7 items-center justify-center rounded-sm text-body font-semibold leading-none text-fg transition-colors hover:bg-surface disabled:cursor-not-allowed disabled:opacity-30"
    >
      {children}
    </button>
  )
}
