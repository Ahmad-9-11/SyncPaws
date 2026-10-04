/**
 * Chat-list time labels → absolute epoch ms.
 *
 * Every messaging web client renders a *relative* label in its chat list
 * ("3:36 PM", "Yesterday", "Monday", "9/26/2026") rather than a machine-readable
 * timestamp. Cross-platform ranking needs a real number, and the previous
 * approach — inventing `now - index * 60_000` — was actively wrong: it placed
 * every WhatsApp row within minutes of now, so WhatsApp permanently outranked
 * Instagram, whose timestamps come from a real API. A chat the user messaged
 * yesterday on Instagram could never outrank a WhatsApp chat from last month.
 *
 * Everything here is pure and locale-parameterised, and takes `now` as an
 * argument rather than reading the clock, so it is deterministic under test —
 * the adapters only supply raw label strings.
 *
 * Labels are *local* wall-clock renderings with no timezone, so all arithmetic
 * here is local-time (`new Date(y, m, d, ...)`), and the only defence against a
 * misread label is that a chat list can never show a future time: a "today"
 * clock reading that lands in the future is yesterday's chat, and an ambiguous
 * numeric date that lands in the future is the other interpretation — or, when
 * the label carried no year at all, last year's.
 */

/**
 * How far into the future a label is allowed to land before we call it a
 * mismatch. Small enough to catch a rolled-over midnight, large enough to absorb
 * the seconds between the platform rendering a label and us reading it.
 */
export const FUTURE_SLACK_MS = 5 * 60_000

/**
 * Spacing for rows whose label we could not read. Only ever used to hold a row's
 * *relative position* among its neighbours — never as a claim about real
 * recency — which is why a readable neighbour always anchors it.
 */
const LADDER_STEP_MS = 60_000

const SECOND_MS = 1000
const MINUTE_MS = 60 * SECOND_MS
const HOUR_MS = 60 * MINUTE_MS
const DAY_MS = 24 * HOUR_MS

/**
 * Guards against a message preview being mistaken for a time label: the longest
 * real label is an absolute datetime ("9/26/2026, 3:36 PM", 18 characters).
 */
const MAX_LABEL_LENGTH = 48

/**
 * Bidi control marks and exotic spaces the web clients wrap their labels in.
 *
 * Listed as codepoints rather than written into a regex character class on
 * purpose: these characters are invisible, so an inline class is unreviewable in
 * a diff and silently corrupted by the first editor that normalises whitespace.
 */
const NOISE_CODEPOINTS = new Set([
  0x200b, 0x200c, 0x200d, 0x200e, 0x200f, // zero-width spaces + bidi marks
  0x202a, 0x202b, 0x202c, 0x202d, 0x202e, // bidi embedding / override
  0x2066, 0x2067, 0x2068, 0x2069, // bidi isolates
  0xfeff, // byte-order mark / zero-width no-break space
  0x00a0, 0x2007, 0x2009, 0x202f, 0x3000 // non-breaking + exotic spaces
])

/** Replace every invisible mark with a plain space, so folding can see it. */
function stripNoise(value: string): string {
  let out = ''
  for (const char of value) {
    const code = char.codePointAt(0)
    out += code !== undefined && NOISE_CODEPOINTS.has(code) ? ' ' : char
  }
  return out
}

export interface ParseTimeOptions {
  /**
   * Force day-first (`31/12/2026`) or month-first (`12/31/2026`) reading of an
   * ambiguous slash-separated date. Defaults to the locale's own convention.
   */
  dayFirst?: boolean
  /** BCP-47 tag used to recognise weekday and month names. Defaults to `en`. */
  locale?: string
}

// ---------------------------------------------------------------------------
// Locale name tables
// ---------------------------------------------------------------------------

/**
 * Fold a rendered name to a lookup key: case, punctuation and spacing gone.
 *
 * Written with Unicode property escapes so the same rule folds a French
 * "lundi", a German "März" and an English "Sept." — the classes carry no
 * literal characters of their own, so there is nothing here to corrupt.
 */
const nameKey = (value: string): string =>
  value
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()

/**
 * Weekday names for a locale, mapped to 0 = Monday .. 6 = Sunday.
 *
 * Generated from `Intl` rather than hardcoded so a user running WhatsApp in
 * French ("lundi") or German ("Mo") is parsed by the same code path. Built from
 * a known week — 2024-01-01 was a Monday — so the index is the weekday itself.
 */
const weekdayCache = new Map<string, Map<string, number>>()
function weekdayTable(locale: string): Map<string, number> {
  const cached = weekdayCache.get(locale)
  if (cached) return cached
  const long = new Intl.DateTimeFormat(locale, { weekday: 'long' })
  const short = new Intl.DateTimeFormat(locale, { weekday: 'short' })
  const table = new Map<string, number>()
  for (let day = 0; day < 7; day++) {
    const date = new Date(2024, 0, 1 + day)
    table.set(nameKey(long.format(date)), day)
    table.set(nameKey(short.format(date)), day)
  }
  weekdayCache.set(locale, table)
  return table
}

/** Month names for a locale, mapped to 0 = January .. 11 = December. */
const monthCache = new Map<string, Map<string, number>>()
function monthTable(locale: string): Map<string, number> {
  const cached = monthCache.get(locale)
  if (cached) return cached
  const long = new Intl.DateTimeFormat(locale, { month: 'long' })
  const short = new Intl.DateTimeFormat(locale, { month: 'short' })
  const table = new Map<string, number>()
  for (let month = 0; month < 12; month++) {
    const date = new Date(2024, month, 15)
    table.set(nameKey(long.format(date)), month)
    table.set(nameKey(short.format(date)), month)
  }
  monthCache.set(locale, table)
  return table
}

/**
 * Does this locale write dates day-first? Derived by formatting a deliberately
 * unambiguous date — 22 November — and reading which component comes first, so
 * no hand-maintained list of countries has to be kept correct.
 */
const dayFirstCache = new Map<string, boolean>()
function localeUsesDayFirst(locale: string): boolean {
  const cached = dayFirstCache.get(locale)
  if (cached !== undefined) return cached
  let dayFirst = false
  try {
    const parts = new Intl.DateTimeFormat(locale, {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit'
    }).formatToParts(new Date(2024, 10, 22))
    const order = parts.filter((p) => p.type === 'day' || p.type === 'month').map((p) => p.type)
    dayFirst = order[0] === 'day'
  } catch {
    dayFirst = false
  }
  dayFirstCache.set(locale, dayFirst)
  return dayFirst
}

// ---------------------------------------------------------------------------
// Parsing
// ---------------------------------------------------------------------------

/** A clock reading, before it is anchored to a day. */
interface Clock {
  hour: number
  minute: number
}

/** A calendar date, before it is anchored to a clock. `month` is 0-based. */
interface CalendarDate {
  year: number
  month: number
  day: number
}

/**
 * Epoch ms of a local wall-clock instant, or undefined if it isn't a real date.
 * A local-time construction is the only honest reading of a label that carries
 * no timezone, and the round-trip check rejects a roll-over: `new Date(2026, 1,
 * 31)` silently becomes 3 March, and reporting that would invent a date the
 * platform never rendered.
 */
function localTime(
  year: number,
  month: number,
  day: number,
  hour = 0,
  minute = 0
): number | undefined {
  const date = new Date(year, month, day, hour, minute, 0, 0)
  if (isNaN(date.getTime())) return undefined
  if (date.getFullYear() !== year || date.getMonth() !== month || date.getDate() !== day) {
    return undefined
  }
  return date.getTime()
}

/** `3:36 PM`, `15:36`, `3:36:12 PM` — anywhere in the label. */
const CLOCK_RE = /(\d{1,2}):(\d{2})(?::\d{2})?\s*(a\.?m\.?|p\.?m\.?)?/i

function matchClock(label: string): Clock | undefined {
  const match = CLOCK_RE.exec(label)
  if (!match) return undefined
  let hour = parseInt(match[1], 10)
  const minute = parseInt(match[2], 10)
  if (minute > 59) return undefined
  const meridiem = match[3] ? match[3].replace(/[.\s]/g, '').toLowerCase() : ''
  if (meridiem) {
    if (hour < 1 || hour > 12) return undefined
    if (meridiem === 'pm' && hour < 12) hour += 12
    if (meridiem === 'am' && hour === 12) hour = 0
  } else if (hour > 23) {
    return undefined
  }
  return { hour, minute }
}

const ISO_RE = /(\d{4})-(\d{1,2})-(\d{1,2})/

/**
 * `9/26/2026`, `26.09.26`, `26-09-26` — year optional. The backreference makes
 * the separator self-consistent, so "26.09/26" (which no client renders) cannot
 * masquerade as a date.
 */
const NUMERIC_DATE_RE = /(?:^|[^\d])(\d{1,4})([/.-])(\d{1,2})(?:\2(\d{2,4}))?(?!\d)/

/** Two-digit years are 20xx for the foreseeable life of this app, bar 19xx. */
function expandYear(raw: number): number {
  if (raw >= 100) return raw
  return raw < 70 ? 2000 + raw : 1900 + raw
}

function nowYear(now: number): number {
  return new Date(now).getFullYear()
}

/**
 * A numeric date, with both ambiguities resolved the way a human reading a chat
 * list would:
 *
 *  - an out-of-range reading eliminates itself — `26/09` cannot be month 26 — so
 *    a component above 12 settles the format for free;
 *  - a dot separator is day-first by construction: a locale that writes
 *    `12.31.2026` does not exist, and mixing conventions within one format would
 *    be incoherent anyway;
 *  - otherwise consult the locale, and if the chosen reading lands in the future
 *    while the other doesn't, take the other — a chat list has no future;
 *  - a yearless date that still lands in the future is last year's.
 */
function matchNumericDate(
  label: string,
  now: number,
  opts: ParseTimeOptions
): CalendarDate | undefined {
  const match = NUMERIC_DATE_RE.exec(label)
  if (!match) return undefined
  // A four-digit leading group is the year slot; ISO_RE owns that shape.
  if (match[1].length === 4) return undefined

  const first = parseInt(match[1], 10)
  const second = parseInt(match[3], 10)
  const separator = match[2]
  const explicitYear = match[4] === undefined ? undefined : expandYear(parseInt(match[4], 10))
  const year = explicitYear ?? nowYear(now)

  // day-first reads (day, month) = (first, second); month-first reads the reverse.
  const asDayFirst = localTime(year, second - 1, first)
  const asMonthFirst = localTime(year, first - 1, second)
  if (asDayFirst === undefined && asMonthFirst === undefined) return undefined

  let dayFirst: boolean
  if (asMonthFirst === undefined) {
    dayFirst = true
  } else if (asDayFirst === undefined) {
    dayFirst = false
  } else if (separator === '.') {
    dayFirst = true
  } else if (asDayFirst !== asMonthFirst) {
    const dayFirstFuture = asDayFirst > now + FUTURE_SLACK_MS
    const monthFirstFuture = asMonthFirst > now + FUTURE_SLACK_MS
    dayFirst =
      dayFirstFuture !== monthFirstFuture
        ? !dayFirstFuture
        : (opts.dayFirst ?? localeUsesDayFirst(opts.locale ?? 'en'))
  } else {
    dayFirst = opts.dayFirst ?? localeUsesDayFirst(opts.locale ?? 'en')
  }

  const day = dayFirst ? first : second
  const month = (dayFirst ? second : first) - 1

  // A yearless label that reads as the future means last year: "12/25" seen in
  // January is the Christmas just gone, not the one coming.
  if (explicitYear === undefined) {
    const chosen = dayFirst ? asDayFirst : asMonthFirst
    if (chosen !== undefined && chosen > now + FUTURE_SLACK_MS) {
      return { year: year - 1, month, day }
    }
  }
  return { year, month, day }
}

/** `Sep 26`, `26 September`, `Sep 26, 2026` — month name and day in any order. */
function matchMonthNameDate(
  label: string,
  now: number,
  opts: ParseTimeOptions
): CalendarDate | undefined {
  const table = monthTable(opts.locale ?? 'en')
  const words = label.split(/[\s,.]+/).filter(Boolean)

  let month: number | undefined
  let day: number | undefined
  let explicitYear: number | undefined

  for (const word of words) {
    const asMonth = table.get(nameKey(word))
    if (asMonth !== undefined && month === undefined) {
      month = asMonth
      continue
    }
    if (/^\d{4}$/.test(word) && explicitYear === undefined) {
      explicitYear = parseInt(word, 10)
      continue
    }
    if (/^\d{1,2}$/.test(word) && day === undefined) {
      day = parseInt(word, 10)
    }
  }

  if (month === undefined || day === undefined || day < 1 || day > 31) return undefined

  if (explicitYear !== undefined) {
    return { year: explicitYear, month, day }
  }

  // No year: this year, unless that would be the future — in which case last.
  const thisYear = localTime(nowYear(now), month, day)
  if (thisYear !== undefined && thisYear <= now + FUTURE_SLACK_MS) {
    return { year: nowYear(now), month, day }
  }
  return { year: nowYear(now) - 1, month, day }
}

/** Whole-label relative shorthands: `now`, `5m`, `2h`, `3d`, `1w`, `1y`. */
const RELATIVE_RE =
  /^(?:now|just\s+now|(\d+)\s*(s|sec|secs|second|seconds|m|min|mins|minute|minutes|h|hr|hrs|hour|hours|d|day|days|w|week|weeks|y|yr|yrs|year|years))$/i

/** Instagram-style shorthand. Whole-label only, so a preview can't masquerade. */
function matchRelative(label: string, now: number): number | undefined {
  const match = RELATIVE_RE.exec(label)
  if (!match) return undefined
  if (match[1] === undefined) return now
  const amount = parseInt(match[1], 10)
  const unit = match[2].toLowerCase()
  if (unit.startsWith('s')) return now - amount * SECOND_MS
  if (unit.startsWith('m')) return now - amount * MINUTE_MS
  if (unit.startsWith('h')) return now - amount * HOUR_MS
  if (unit.startsWith('d')) return now - amount * DAY_MS
  if (unit.startsWith('w')) return now - amount * 7 * DAY_MS
  return now - amount * 365 * DAY_MS
}

/** Local midnight at the start of `now`'s day. */
export function startOfLocalDay(now: number): number {
  const date = new Date(now)
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime()
}

/** The words locales use for "yesterday". English is matched by prefix. */
const YESTERDAY_RE = /^(yesterday|gestern|ayer|hier|ieri)/

/**
 * Parse one chat-list time label into epoch ms.
 *
 * Returns undefined when the label carries no time we can trust. Callers holding
 * a whole list should reach for {@link resolveChatListTimes} instead, which fills
 * those gaps without lying about recency.
 */
export function parseChatListTime(
  raw: string | undefined,
  now: number,
  opts: ParseTimeOptions = {}
): number | undefined {
  if (!raw) return undefined
  const label = stripNoise(raw).replace(/\s+/g, ' ').trim()
  if (!label || label.length > MAX_LABEL_LENGTH) return undefined

  const relative = matchRelative(label, now)
  if (relative !== undefined) return relative

  const clock = matchClock(label)
  const iso = ISO_RE.exec(label)
  const date: CalendarDate | undefined = iso
    ? {
        year: parseInt(iso[1], 10),
        month: parseInt(iso[2], 10) - 1,
        day: parseInt(iso[3], 10)
      }
    : (matchNumericDate(label, now, opts) ?? matchMonthNameDate(label, now, opts))

  // WhatsApp's title attribute carries both halves: "9/26/2026, 3:36 PM".
  if (date) {
    const exact = localTime(date.year, date.month, date.day, clock?.hour ?? 0, clock?.minute ?? 0)
    if (exact !== undefined) return exact
  }

  if (clock) {
    const today = new Date(now)
    const at = localTime(
      today.getFullYear(),
      today.getMonth(),
      today.getDate(),
      clock.hour,
      clock.minute
    )
    if (at === undefined) return undefined
    // A chat list never shows the future: "11:59 PM" read just after midnight is
    // yesterday's chat, not tonight's.
    return at > now + FUTURE_SLACK_MS ? at - DAY_MS : at
  }

  const words = nameKey(label)
  if (YESTERDAY_RE.test(words)) {
    return startOfLocalDay(now) - DAY_MS
  }

  const weekday = weekdayTable(opts.locale ?? 'en').get(words)
  if (weekday !== undefined) {
    const today = startOfLocalDay(now)
    // The table is Monday-based; `getDay()` is Sunday-based.
    const todayIndex = (new Date(today).getDay() + 6) % 7
    const back = (todayIndex - weekday + 7) % 7
    return today - back * DAY_MS
  }

  return undefined
}

/**
 * Parse a whole chat list's labels at once, filling the gaps so every row ends
 * up with a usable ordering signal.
 *
 * A row whose label we couldn't read is anchored to its nearest readable
 * *neighbour* — one step newer than the next row down the list, or one step
 * older than the row above. That preserves the platform's own ordering for that
 * row without ever claiming it is recent, which is exactly the mistake that made
 * WhatsApp outrank everything: an unreadable label must never be able to outrank
 * a real timestamp from another platform.
 *
 * Only when *no* label in the list parsed — a wholesale selector or locale
 * change — does it fall back to the descending ladder. That degrades to "this
 * platform is on top", which is what the old code did unconditionally and is far
 * better than dumping the user's main platform to the bottom.
 */
export function resolveChatListTimes(
  labels: readonly (string | undefined)[],
  now: number,
  opts: ParseTimeOptions = {}
): number[] {
  const resolved = labels.map((label) => parseChatListTime(label, now, opts))
  if (resolved.every((value) => value === undefined)) {
    return labels.map((_, index) => now - index * LADDER_STEP_MS)
  }

  for (let index = 0; index < resolved.length; index++) {
    if (resolved[index] !== undefined) continue

    let below: number | undefined
    for (let next = index + 1; next < resolved.length; next++) {
      if (resolved[next] !== undefined) {
        below = resolved[next]
        break
      }
    }
    if (below !== undefined) {
      resolved[index] = below + LADDER_STEP_MS
      continue
    }

    let above: number | undefined
    for (let previous = index - 1; previous >= 0; previous--) {
      if (resolved[previous] !== undefined) {
        above = resolved[previous]
        break
      }
    }
    resolved[index] = (above ?? now) - LADDER_STEP_MS
  }

  return resolved as number[]
}
