// @vitest-environment jsdom
/**
 * The in-page timestamp reader.
 *
 * `IN_PAGE_TIME` is *source text* — it ships into WhatsApp's and Telegram's own
 * pages — so it is evaluated here the way a page evaluates it: against a real
 * DOM, with the prelude's helpers bound to it exactly as `base-platform.ts`
 * defines them. Mocking a fake element tree instead would have meant testing a
 * paraphrase of the shipping code.
 *
 * What this file is really defending is one property: the worst thing the reader
 * can do to a row is fail to find a timestamp. It must never hand back a
 * confident wrong one, because a wrong `lastActivityAt` silently reorders the
 * user's contact list rather than failing where anyone would notice.
 */
import { describe, expect, it } from 'vitest'
import { IN_PAGE_TIME } from '@main/platforms/in-page-time'
import { parseChatListTime } from '@shared/recency'

/** Saturday 3 October 2026, 14:30 local — the same frozen instant the parser tests use. */
const NOW = new Date(2026, 9, 3, 14, 30, 0, 0).getTime()

interface TimeReader {
  looksLikeTime: (value: unknown) => boolean
  timeFromTitle: (row: Element, isSkip: (el: Element) => boolean) => string
  timeFromLeaves: (row: Element, isSkip: (el: Element) => boolean, exclude: string) => string
}

const buildReader = (): TimeReader =>
  new Function(
    '$$',
    'text',
    `${IN_PAGE_TIME}
     return { looksLikeTime: spLooksLikeTime, timeFromTitle: spTimeFromTitle, timeFromLeaves: spTimeFromLeaves };`
  )(
    // Bound exactly as the prelude defines them.
    (sel: string, root: ParentNode = document) => Array.from(root.querySelectorAll(sel)),
    (el: Element | null) => (el && el.textContent ? el.textContent.trim() : '')
  ) as TimeReader

const r = buildReader()

const rowOf = (html: string): Element => {
  const host = document.createElement('div')
  host.innerHTML = html
  return host.firstElementChild as Element
}

const never = (): boolean => false

/** Labels a chat row really shows, all of which must reach the parser intact. */
const REAL_LABELS = [
  '3:36 PM',
  '15:36',
  '23:59',
  '9/26/2026',
  '26.09.26',
  '2026-09-26',
  '9/26/2026, 3:36 PM',
  'Yesterday',
  'Monday',
  'Sep 26',
  '26 September'
]

/** Things a row shows that are *not* its timestamp. */
const NOT_LABELS = [
  '',
  'see you at 12:30',
  'call me on 9/26',
  'Delivered at 12:30',
  '3 unread messages',
  'https://wa.me/15550109999/2026-09-26',
  'This is a much longer message preview 12:30',
  'abcdefghijklmno'
]

describe('spLooksLikeTime — whole labels only', () => {
  it('accepts every label a chat row actually renders', () => {
    for (const label of REAL_LABELS) {
      expect(r.looksLikeTime(label), label).toBe(true)
    }
  })

  it('rejects anything that is not a whole label', () => {
    for (const value of NOT_LABELS) {
      expect(r.looksLikeTime(value), value).toBe(false)
    }
  })

  it('rejects a preview that merely mentions a time — which the parser would otherwise accept', () => {
    const preview = 'see you at 12:30'

    expect(r.looksLikeTime(preview)).toBe(false)
    // This is why the gate is load-bearing rather than cosmetic. Handed the same
    // string directly, the parser finds a clock and returns a confident — and
    // completely wrong — timestamp, and the user's contact list silently
    // reorders around it.
    expect(parseChatListTime(preview, NOW)).toBe(new Date(2026, 9, 3, 12, 30).getTime())
  })

  it('rejects a label longer than any real one', () => {
    // A preview is not a shape test's business, so length carries its share: no
    // genuine label is longer than an absolute datetime.
    expect(r.looksLikeTime(`${'9/26/2026, 3:36 PM'} and then some more text`)).toBe(false)
  })
})

describe('spTimeFromTitle — the absolute datetime', () => {
  it('prefers the title, which is the most precise label the page offers', () => {
    const row = rowOf('<div><span title="9/26/2026, 3:36 PM">9/26</span></div>')
    expect(r.timeFromTitle(row, never)).toBe('9/26/2026, 3:36 PM')
  })

  it('ignores delivery statuses, which are titles too but carry no digits', () => {
    const row = rowOf('<div><span title="Delivered">✓✓</span></div>')
    expect(r.timeFromTitle(row, never)).toBe('')
  })

  it('honours the exclusions the adapter applies', () => {
    // The last-message preview is titled as well, and its title contains whatever
    // digits the message happened to have — so it is ruled out by identity rather
    // than by shape, and this proves the exclusion is doing real work.
    const row = rowOf(
      '<div><span title="call me at 12:30">call me…</span><span title="9/26/2026, 3:36 PM">9/26</span></div>'
    )
    const preview = row.querySelector('span') as Element

    expect(r.timeFromTitle(row, (el) => el === preview)).toBe('9/26/2026, 3:36 PM')
    expect(r.timeFromTitle(row, never)).toBe('call me at 12:30')
  })

  it('returns empty rather than throwing on a row with no titled element', () => {
    expect(r.timeFromTitle(rowOf('<div></div>'), never)).toBe('')
  })
})

describe('spTimeFromLeaves — visible labels', () => {
  it('reads a leaf label once the name and the preview are excluded', () => {
    // This mirrors what the adapters pass: the name by value (it is a leaf, and
    // the title selector often misses), the preview by element.
    const row = rowOf(
      '<div><span class="title">Alice</span><span class="preview">hi</span><span>15:36</span></div>'
    )
    const preview = row.querySelector('.preview') as Element

    expect(r.timeFromLeaves(row, (el) => el === preview, 'Alice')).toBe('15:36')
  })

  it('skips the row name, which is a leaf too whenever the title selector misses', () => {
    // "Alice" passes the shape gate — shape alone cannot tell it from "Monday" —
    // so the adapter has to exclude it by value, and this is why it does.
    const row = rowOf('<div><span>Alice</span><span>15:36</span></div>')

    expect(r.timeFromLeaves(row, never, 'Alice')).toBe('15:36')
    expect(r.timeFromLeaves(row, never, '')).toBe('Alice')
  })

  it('offers up a short preview when nothing excludes it, and the parser refuses it', () => {
    // A two-letter message ("hi", "ok") passes the shape gate, because a shape
    // cannot tell it from a weekday. That is exactly the case the split is built
    // for: the parser rejects it, so the row is anchored to a readable neighbour
    // rather than being given a fabricated timestamp.
    const row = rowOf('<div><span class="preview">hi</span></div>')

    expect(r.timeFromLeaves(row, never, '')).toBe('hi')
    expect(parseChatListTime('hi', NOW)).toBeUndefined()
  })

  it('honours the exclusions the adapter applies', () => {
    const row = rowOf('<div><span class="preview">12:30</span><span>15:36</span></div>')
    const preview = row.querySelector('.preview') as Element
    expect(r.timeFromLeaves(row, (el) => el === preview, '')).toBe('15:36')
  })

  it('reads leaves only, so a whole subtree is never mistaken for a label', () => {
    // The parent's text is "Yesterday 3:36 PM", which is not a label at all; the
    // leaf inside it is.
    const row = rowOf('<div><span>Yesterday <b>3:36 PM</b></span></div>')
    expect(r.timeFromLeaves(row, never, '')).toBe('3:36 PM')
  })

  it('finds a label in whatever tag the client happens to use', () => {
    // Selecting leaves by tag name would lose the timestamp the next time a
    // client moves it from a span into something else.
    for (const tag of ['span', 'div', 'b', 'time']) {
      const row = rowOf(`<div><${tag}>15:36</${tag}></div>`)
      expect(r.timeFromLeaves(row, never, ''), tag).toBe('15:36')
    }
  })

  it('returns empty rather than throwing on a row with nothing to read', () => {
    expect(r.timeFromLeaves(rowOf('<div></div>'), never, '')).toBe('')
    expect(r.timeFromLeaves(rowOf('<div><span>Alice</span></div>'), never, 'Alice')).toBe('')
  })
})

describe('the reader and the parser divide the work', () => {
  it('hands the parser every real label in a form it parses', () => {
    for (const label of REAL_LABELS) {
      expect(typeof parseChatListTime(label, NOW), label).toBe('number')
    }
  })

  it('degrades to a miss rather than inventing a time', () => {
    // These can pass the shape gate, because a shape cannot tell 'Alice' from
    // 'Monday'. The parser refuses them, so the row is anchored to a readable
    // neighbour instead — a miss the user never sees, rather than a fabricated
    // timestamp that would reorder their contacts.
    for (const junk of ['Delivered', 'Read', 'typing...', 'Alice']) {
      expect(parseChatListTime(junk, NOW), junk).toBeUndefined()
    }
  })
})
