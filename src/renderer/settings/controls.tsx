/**
 * Settings control atoms — the small, styled building blocks every section
 * composes from: a grouped Section card, a labelled SettingRow, an iOS-style
 * Toggle switch, and a Segmented control. Kept deliberately generic and
 * presentational; behaviour lives in the section components.
 */
import type { ReactNode } from 'react'

/** A titled group of rows rendered as a single rounded card. */
export function Section({
  title,
  description,
  children
}: {
  title: string
  description?: string
  children: ReactNode
}): JSX.Element {
  return (
    <section className="space-y-2">
      <h2 className="px-1 text-fine font-semibold uppercase tracking-wide text-fg-subtle">
        {title}
      </h2>
      <div className="overflow-hidden rounded-lg bg-surface ring-1 ring-inset ring-line/60">
        <div className="divide-y divide-line/60 px-md">{children}</div>
      </div>
      {description && <p className="px-1 text-micro leading-snug text-fg-subtle">{description}</p>}
    </section>
  )
}

/** One label/description ↔ control row inside a Section. */
export function SettingRow({
  label,
  description,
  htmlFor,
  children
}: {
  label: string
  description?: string
  htmlFor?: string
  children: ReactNode
}): JSX.Element {
  return (
    <div className="flex items-center justify-between gap-md py-sm">
      <div className="min-w-0">
        <label htmlFor={htmlFor} className="block text-caption font-medium leading-tight text-fg">
          {label}
        </label>
        {description && (
          <p className="mt-0.5 text-fine leading-snug text-fg-muted">{description}</p>
        )}
      </div>
      <div className="shrink-0">{children}</div>
    </div>
  )
}

/** An iOS-style on/off switch. */
export function Toggle({
  checked,
  onChange,
  disabled,
  id,
  label
}: {
  checked: boolean
  onChange: (next: boolean) => void
  disabled?: boolean
  id?: string
  label?: string
}): JSX.Element {
  return (
    <button
      id={id}
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={[
        'relative inline-flex h-6 w-11 shrink-0 items-center rounded-pill transition-colors',
        checked ? 'bg-accent' : 'bg-surface-3',
        disabled ? 'cursor-not-allowed opacity-40' : 'cursor-pointer'
      ].join(' ')}
    >
      <span
        className={[
          'inline-block h-5 w-5 transform rounded-full bg-white shadow-sm transition-transform',
          checked ? 'translate-x-[22px]' : 'translate-x-0.5'
        ].join(' ')}
      />
    </button>
  )
}

export interface SegmentedOption<T extends string> {
  value: T
  label: string
}

/** A compact segmented control for small, mutually-exclusive choices. */
export function Segmented<T extends string>({
  options,
  value,
  onChange,
  ariaLabel
}: {
  options: SegmentedOption<T>[]
  value: T
  onChange: (next: T) => void
  ariaLabel?: string
}): JSX.Element {
  return (
    <div
      role="radiogroup"
      aria-label={ariaLabel}
      className="inline-flex items-center gap-0.5 rounded-md bg-surface-3 p-0.5"
    >
      {options.map((opt) => {
        const active = opt.value === value
        return (
          <button
            key={opt.value}
            type="button"
            role="radio"
            aria-checked={active}
            onClick={() => onChange(opt.value)}
            className={[
              'rounded-sm px-sm py-1 text-fine font-medium transition-colors',
              active ? 'bg-surface text-fg shadow-sm' : 'text-fg-muted hover:text-fg'
            ].join(' ')}
          >
            {opt.label}
          </button>
        )
      })}
    </div>
  )
}
