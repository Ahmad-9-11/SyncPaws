/**
 * Tiny helpers for the optional `SYNCPAWS_*` runtime overrides documented in
 * `.env.example`. Centralised so "what counts as set/true" is defined once and
 * every consumer (logger, window loader, controller) agrees.
 *
 * These read `process.env` directly — the same mechanism the logger already
 * uses — so the overrides work whether exported in the shell (e.g.
 * `SYNCPAWS_DEVTOOLS=true npm run dev`) or provided via a loaded `.env`.
 */

/** A boolean env flag: true for `1` / `true` / `yes` (case-insensitive), else false. */
export function envFlag(name: string): boolean {
  const v = process.env[name]?.trim().toLowerCase()
  return v === '1' || v === 'true' || v === 'yes'
}

/** A trimmed, non-empty env string, or `undefined` when unset or blank. */
export function envString(name: string): string | undefined {
  const v = process.env[name]?.trim()
  return v ? v : undefined
}
