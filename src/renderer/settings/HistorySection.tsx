/**
 * HistorySection — the local, metadata-only audit log. It shows *that* you sent
 * something (to whom, on which platform, when) and never what was sent, which is
 * the whole privacy contract of the app. Entirely local; the Clear button wipes
 * it from disk.
 */
import { useSettingsStore } from './store'
import { useRefreshHistory } from './hooks'
import { metaFor } from '../shared/platform'
import { relativeTime } from '../shared/format'

export function HistorySection(): JSX.Element {
  const history = useSettingsStore((s) => s.history)
  const refresh = useRefreshHistory()

  const clear = (): void => {
    void window.syncpaws.clearSendHistory().then(refresh)
  }

  return (
    <section className="space-y-2">
      <div className="flex items-center justify-between px-1">
        <h2 className="text-fine font-semibold uppercase tracking-wide text-fg-subtle">
          Send history
        </h2>
        {history.length > 0 && (
          <button
            type="button"
            onClick={clear}
            className="text-fine font-semibold text-accent transition-transform active:scale-95"
          >
            Clear
          </button>
        )}
      </div>

      <div className="overflow-hidden rounded-lg bg-surface ring-1 ring-inset ring-line/60">
        {history.length === 0 ? (
          <p className="px-md py-md text-center text-fine text-fg-subtle">Nothing sent yet.</p>
        ) : (
          <div className="sp-scroll max-h-[220px] divide-y divide-line/60 overflow-y-auto px-md">
            {history.map((entry) => {
              const meta = metaFor(entry.platformId)
              return (
                <div key={entry.id} className="flex items-center gap-sm py-sm">
                  <span
                    aria-hidden="true"
                    className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-micro font-bold text-white"
                    style={{ backgroundColor: meta.color }}
                  >
                    {meta.displayName[0]}
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-caption font-medium text-fg">
                      {entry.contactName}
                    </div>
                    <div className="text-fine text-fg-muted">
                      {meta.displayName} · sent an image
                    </div>
                  </div>
                  <time className="shrink-0 text-fine tabular-nums text-fg-subtle">
                    {relativeTime(entry.timestamp)}
                  </time>
                </div>
              )
            })}
          </div>
        )}
      </div>

      <p className="px-1 text-micro leading-snug text-fg-subtle">
        SyncPaws records only that you sent something — the contact, platform and time. The image
        itself is never stored, read, or uploaded.
      </p>
    </section>
  )
}
