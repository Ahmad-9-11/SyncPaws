/**
 * The chat-list time parser.
 *
 * Every case below is anchored to one frozen `now` — Saturday 3 October 2026,
 * 14:30 local — so the expectations are exact epoch values rather than
 * "roughly an hour ago". Anything that read the real clock would make these
 * tests pass or fail depending on the time of day they were run, which is how a
 * date parser ends up with a bug that only shows up on Sundays.
 */
import { describe, expect, it } from 'vitest'
import {
  FUTURE_SLACK_MS,
  parseChatListTime,
  resolveChatListTimes,
  startOfLocalDay
} from '@shared/recency'

const NOW = new Date(2026, 9, 3, 14, 30, 0, 0).getTime()
const at = (year: number, month: number, day: number, hour = 0, minute = 0): number =>
  new Date(year, month, day, hour, minute, 0, 0).getTime()

const MINUTE = 60_000
const DAY = 24 * 60 * MINUTE

/** The invisible characters the web clients wrap their labels in. */
const BIDI_MARK = String.fromCodePoint(0x200e)
const NO_BREAK_SPACE = String.fromCodePoint(0x00a0)
const NARROW_NO_BREAK_SPACE = String.fromCodePoint(0x202f)

describe('parseChatListTime — clock readings', () => {
  it('reads a 12-hour clock label as today', () => {
    expect(parseChatListTime('9:15 AM', NOW)).toBe(at(2026, 9, 3, 9, 15))
  })

  it('reads a 24-hour clock label as today', () => {
    expect(parseChatListTime('09:15', NOW)).toBe(at(2026, 9, 3, 9, 15))
  })

  it('reads noon and midnight correctly in 12-hour form', () => {
    expect(parseChatListTime('12:05 AM', NOW)).toBe(at(2026, 9, 3, 0, 5))
    expect(parseChatListTime('12:05 PM', NOW)).toBe(at(2026, 9, 3, 12, 5))
  })

  it('rolls a future clock reading back a day, because a chat list has no future', () => {
    // 23:59 cannot be later today when "today" is 14:30 — it is yesterday's chat.
    expect(parseChatListTime('11:59 PM', NOW)).toBe(at(2026, 9, 2, 23, 59))
  })

  it('tolerates a label rendered seconds after we read the clock', () => {
    // 14:34 is four minutes ahead of `NOW` — inside the slack window, so it stays
    // today's chat rather than being demoted to yesterday.
    expect(parseChatListTime('14:34', NOW)).toBe(at(2026, 9, 3, 14, 34))
    expect(parseChatListTime('14:34', NOW + FUTURE_SLACK_MS - 1000)).toBe(at(2026, 9, 3, 14, 34))
  })

  it('strips the bidi marks and exotic spaces the clients wrap labels in', () => {
    expect(parseChatListTime(`${BIDI_MARK}9:15 AM${BIDI_MARK}`, NOW)).toBe(at(2026, 9, 3, 9, 15))
    expect(parseChatListTime(`${NO_BREAK_SPACE}9:15${NARROW_NO_BREAK_SPACE}AM`, NOW)).toBe(
      at(2026, 9, 3, 9, 15)
    )
  })
})

describe('parseChatListTime — relative words', () => {
  it('reads "Yesterday" as the start of the previous day', () => {
    expect(parseChatListTime('Yesterday', NOW)).toBe(startOfLocalDay(NOW) - DAY)
  })

  it('reads weekday names as the most recent past occurrence', () => {
    // 3 October 2026 is a Saturday.
    expect(new Date(NOW).getDay()).toBe(6)
    expect(parseChatListTime('Tuesday', NOW)).toBe(at(2026, 8, 29))
    expect(parseChatListTime('Mon', NOW)).toBe(at(2026, 8, 28))
    // Today's own weekday is today, not a week ago.
    expect(parseChatListTime('Saturday', NOW)).toBe(at(2026, 9, 3))
  })

  it('reads Instagram-style shorthand', () => {
    expect(parseChatListTime('now', NOW)).toBe(NOW)
    expect(parseChatListTime('5m', NOW)).toBe(NOW - 5 * MINUTE)
    expect(parseChatListTime('2h', NOW)).toBe(NOW - 2 * 60 * MINUTE)
    expect(parseChatListTime('3d', NOW)).toBe(NOW - 3 * DAY)
    expect(parseChatListTime('1w', NOW)).toBe(NOW - 7 * DAY)
  })
})

describe('parseChatListTime — numeric dates', () => {
  it('uses an out-of-range component to settle the format', () => {
    // 26 cannot be a month, so this is day-first whatever the locale.
    expect(parseChatListTime('26/09/2026', NOW)).toBe(at(2026, 8, 26))
    expect(parseChatListTime('9/26/2026', NOW)).toBe(at(2026, 8, 26))
  })

  it('treats a dot separator as day-first', () => {
    expect(parseChatListTime('26.09.26', NOW)).toBe(at(2026, 8, 26))
    expect(parseChatListTime('26.09.2026', NOW)).toBe(at(2026, 8, 26))
  })

  it('resolves a genuinely ambiguous slash date against the future rule', () => {
    // 09/10 read day-first is 9 October — still in the future on 3 October — so
    // the month-first reading, 10 September, is the only possible one.
    expect(parseChatListTime('09/10', NOW, { locale: 'en-US' })).toBe(at(2026, 8, 10))
  })

  it('reads a yearless date that would be in the future as last year', () => {
    const january = new Date(2026, 0, 15, 10, 0, 0, 0).getTime()
    // Christmas has just gone, not coming.
    expect(parseChatListTime('12/25', january, { locale: 'en-US' })).toBe(at(2025, 11, 25))
  })

  it('reads ISO dates', () => {
    expect(parseChatListTime('2026-09-26', NOW)).toBe(at(2026, 8, 26))
  })
})

describe('parseChatListTime — month names and absolute datetimes', () => {
  it('reads month names in either order', () => {
    expect(parseChatListTime('Sep 26', NOW)).toBe(at(2026, 8, 26))
    expect(parseChatListTime('26 September', NOW)).toBe(at(2026, 8, 26))
  })

  it('honours an explicit year', () => {
    expect(parseChatListTime('Sep 26, 2025', NOW)).toBe(at(2025, 8, 26))
  })

  it('reads the absolute title attribute, which carries date and clock', () => {
    expect(parseChatListTime('9/26/2026, 3:36 PM', NOW)).toBe(at(2026, 8, 26, 15, 36))
    expect(parseChatListTime('26/09/2026, 15:36', NOW)).toBe(at(2026, 8, 26, 15, 36))
  })
})

describe('parseChatListTime — refusing to guess', () => {
  it('returns undefined for absent or empty labels', () => {
    expect(parseChatListTime(undefined, NOW)).toBeUndefined()
    expect(parseChatListTime('', NOW)).toBeUndefined()
    expect(parseChatListTime('   ', NOW)).toBeUndefined()
  })

  it('refuses delivery statuses and typing indicators', () => {
    expect(parseChatListTime('Delivered', NOW)).toBeUndefined()
    expect(parseChatListTime('Read', NOW)).toBeUndefined()
    expect(parseChatListTime('typing...', NOW)).toBeUndefined()
  })

  it('refuses an out-of-range clock', () => {
    expect(parseChatListTime('45:00', NOW)).toBeUndefined()
    expect(parseChatListTime('25:99', NOW)).toBeUndefined()
  })

  it('refuses a message preview that happens to contain a time', () => {
    // Longer than any real label, so it is a preview, not a time.
    expect(
      parseChatListTime('Lorem ipsum dolor sit amet 12:30 consectetur elit', NOW)
    ).toBeUndefined()
  })

  it('refuses an impossible calendar date instead of rolling it over', () => {
    // 31 February would silently become 3 March if we trusted `new Date`.
    expect(parseChatListTime('31/02/2026', NOW)).toBeUndefined()
  })
})

describe('resolveChatListTimes — filling gaps without claiming recency', () => {
  it('falls back to a descending ladder only when nothing at all parsed', () => {
    expect(resolveChatListTimes(['Delivered', 'typing...'], NOW)).toEqual([NOW, NOW - MINUTE])
  })

  it('anchors an unreadable row to the next readable row below it', () => {
    const resolved = resolveChatListTimes(['9:15 AM', 'Delivered', 'Tuesday'], NOW)
    expect(resolved[0]).toBe(at(2026, 9, 3, 9, 15))
    expect(resolved[2]).toBe(at(2026, 8, 29))
    expect(resolved[1]).toBe(at(2026, 8, 29) + MINUTE)
  })

  it('anchors a trailing unreadable row to the readable row above it', () => {
    const resolved = resolveChatListTimes(['9:15 AM', 'Delivered'], NOW)
    expect(resolved[1]).toBe(at(2026, 9, 3, 9, 15) - MINUTE)
  })

  it('never lets an unreadable row outrank a readable one', () => {
    // The regression this guards: fabricating `now - index * 60_000` made every
    // row look like it arrived in the last few minutes, so WhatsApp permanently
    // outranked Instagram's real timestamps.
    const resolved = resolveChatListTimes(['3:00 PM', 'Delivered', 'Monday'], NOW)
    for (let i = 1; i < resolved.length; i++) {
      expect(resolved[i]).toBeLessThan(resolved[i - 1])
    }
  })

  it('always returns a complete, defined list', () => {
    const resolved = resolveChatListTimes([undefined, '', 'rubbish', 'now'], NOW)
    expect(resolved).toHaveLength(4)
    expect(resolved.every((value) => typeof value === 'number')).toBe(true)
  })
})
