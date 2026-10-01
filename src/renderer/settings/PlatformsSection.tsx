/**
 * PlatformsSection — connect / disconnect each messaging platform and surface
 * its live session health. Full adapters get a real on/off switch plus a
 * Reconnect affordance when their session goes degraded/errored; stub adapters
 * (Discord, Slack) are shown but marked "Coming soon" so their presence is
 * discoverable without implying they work yet.
 */
import type { PlatformConnectionState, PlatformId, PlatformRuntimeStatus } from '@shared/types'
import { useSettingsStore } from './store'
import { Section, Toggle } from './controls'
import { metaFor, connectionLabel, needsReconnect } from '../shared/platform'
import { SpinnerIcon } from '../shared/icons'

export function PlatformsSection(): JSX.Element {
  const statuses = useSettingsStore((s) => s.statuses)

  return (
    <Section
      title="Platforms"
      description="Each platform runs in its own isolated, logged-in session stored locally by your OS. SyncPaws never reads or uploads your messages."
    >
      {statuses.map((status) => (
        <PlatformRow key={status.id} status={status} />
      ))}
    </Section>
  )
}

function PlatformRow({ status }: { status: PlatformRuntimeStatus }): JSX.Element {
  const meta = metaFor(status.id)
  const isStub = meta.maturity === 'stub'
  const busy = status.connection === 'connecting'

  const setEnabled = (next: boolean): void => {
    if (next) void window.syncpaws.connectPlatform(status.id)
    else void window.syncpaws.disconnectPlatform(status.id)
  }

  return (
    <div className="flex items-center justify-between gap-md py-sm">
      <div className="flex min-w-0 items-center gap-sm">
        <BrandBadge id={status.id} color={meta.color} label={meta.displayName} />
        <div className="min-w-0">
          <div className="flex items-center gap-xs">
            <span className="truncate text-caption font-medium text-fg">{meta.displayName}</span>
            {isStub && (
              <span className="rounded-xs bg-surface-3 px-1 text-micro font-medium text-fg-subtle">
                Coming soon
              </span>
            )}
          </div>
          <StatusLine
            connection={status.connection}
            enabled={status.enabled}
            message={status.message}
          />
        </div>
      </div>

      <div className="flex shrink-0 items-center gap-sm">
        {status.enabled && !isStub && (
          <>
            <button
              type="button"
              onClick={() => void window.syncpaws.showPlatform(status.id)}
              className="rounded-pill px-sm py-1 text-fine font-semibold text-accent transition-transform active:scale-95"
            >
              {status.connection === 'disconnected' ? 'Log in' : 'Open'}
            </button>
            <button
              type="button"
              onClick={() => void window.syncpaws.clearPlatformSession(status.id)}
              className="rounded-pill px-sm py-1 text-fine font-semibold text-fg-subtle hover:text-accent transition-transform active:scale-95"
            >
              Log out
            </button>
          </>
        )}
        {status.enabled && needsReconnect(status.connection) && (
          <button
            type="button"
            onClick={() => void window.syncpaws.reconnectPlatform(status.id)}
            className="rounded-pill px-sm py-1 text-fine font-semibold text-accent transition-transform active:scale-95"
          >
            Reconnect
          </button>
        )}
        <Toggle
          checked={status.enabled}
          onChange={setEnabled}
          disabled={isStub || busy}
          label={`Enable ${meta.displayName}`}
        />
      </div>
    </div>
  )
}

/** A small brand-coloured badge with the platform's leading initial. */
function BrandBadge({
  id,
  color,
  label
}: {
  id: PlatformId
  color: string
  label: string
}): JSX.Element {
  return (
    <span
      key={id}
      aria-hidden="true"
      className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-fine font-bold text-white"
      style={{ backgroundColor: color }}
    >
      {label[0]}
    </span>
  )
}

function StatusLine({
  connection,
  enabled,
  message
}: {
  connection: PlatformConnectionState
  enabled: boolean
  message?: string
}): JSX.Element {
  if (!enabled) {
    return <span className="text-fine text-fg-subtle">Off</span>
  }
  // An enabled-but-disconnected platform is logged out — say so plainly rather
  // than "Off" (which reads as disabled), since a "Log in" action sits beside it.
  const label =
    message ?? (connection === 'disconnected' ? 'Not logged in' : connectionLabel(connection))
  return (
    <div className="flex items-center gap-1 text-fine text-fg-muted">
      {connection === 'connecting' ? (
        <SpinnerIcon size={12} className="text-fg-subtle" />
      ) : (
        <span className="h-2 w-2 rounded-full" style={{ backgroundColor: dotColor(connection) }} />
      )}
      <span className="truncate">{label}</span>
    </div>
  )
}

function dotColor(state: PlatformConnectionState): string {
  switch (state) {
    case 'connected':
      return '#30d158'
    case 'degraded':
      return '#ff9f0a'
    case 'error':
      return '#ff453a'
    default:
      return '#8e8e93'
  }
}
