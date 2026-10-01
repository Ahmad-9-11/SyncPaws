/**
 * Settings App — the shell for the preferences window. Loads config + live
 * status via the lifecycle hook, applies the resolved theme, and stacks the
 * three groups (Platforms, General, History) in a centred, scrollable column.
 * Individual settings persist on change, so there is no Save button.
 */
import { useTheme } from '../shared/useTheme'
import { useSettingsStore } from './store'
import { useSettingsLifecycle } from './hooks'
import { PlatformsSection } from './PlatformsSection'
import { AIProvidersSection } from './AIProvidersSection'
import { GeneralSection } from './GeneralSection'
import { PriorityContactsSection } from './PriorityContactsSection'
import { HiddenContactsSection } from './HiddenContactsSection'
import { SpinnerIcon } from '../shared/icons'
import mascotIcon from '../../../assets/icons/app.png'

export function App(): JSX.Element {
  useTheme(window.syncpaws)
  useSettingsLifecycle()
  const ready = useSettingsStore((s) => s.config != null)

  return (
    <div className="sp-scroll h-screen overflow-y-auto font-text">
      <div className="mx-auto max-w-[620px] space-y-lg px-lg py-lg">
        <header className="flex items-center gap-sm">
          <img
            src={mascotIcon}
            alt="SyncPaws"
            className="h-12 w-12 rounded-2xl ring-1 ring-line shadow-sm object-cover bg-surface-2"
          />
          <div>
            <h1 className="text-lead font-semibold tracking-tightest text-fg">SyncPaws</h1>
            <p className="text-fine text-fg-muted">One search bar for everyone you message.</p>
          </div>
        </header>

        {ready ? (
          <>
            <AIProvidersSection />
            <PlatformsSection />
            <GeneralSection />
            <PriorityContactsSection />
            <HiddenContactsSection />
          </>
        ) : (
          <div className="flex items-center justify-center gap-xs py-xxl text-fg-subtle">
            <SpinnerIcon size={18} />
            <span className="text-fine">Loading…</span>
          </div>
        )}
      </div>
    </div>
  )
}
