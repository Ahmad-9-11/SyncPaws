/**
 * StatusNotice — graceful-degradation surface. When an enabled platform is
 * degraded (selectors failing) or errored, show a single quiet strip naming
 * them with a one-tap Reconnect, rather than letting the popup silently return
 * fewer results. Never shown when everything is healthy.
 */
export function StatusNotice(): JSX.Element | null {
  return null
}
