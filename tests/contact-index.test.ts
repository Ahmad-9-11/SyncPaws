import { describe, expect, it } from 'vitest'
import { buildContactIndex, pageContacts } from '@shared/contact-index'
import { identityKey } from '@shared/ranking'
import type { PlatformId, SearchResult } from '@shared/types'

/** Terse builder — only `name` + `platformId` are required; the rest default. */
function res(
  name: string,
  platformId: PlatformId,
  extra: Partial<SearchResult> = {}
): SearchResult {
  return {
    platformId,
    chatId: extra.chatId ?? `${platformId}:${name}`,
    name,
    presence: 'unknown',
    matchScore: 1,
    ...extra
  }
}

const names = (results: readonly SearchResult[]): string[] => results.map((r) => `${r.platformId}/${r.name}`)

describe('buildContactIndex', () => {
  it('orders people by their most recent activity across all platforms', () => {
    const index = buildContactIndex([
      res('Alice', 'whatsapp', { lastActivityAt: 100 }),
      res('Bob', 'telegram', { lastActivityAt: 300 }),
      res('Carol', 'whatsapp', { lastActivityAt: 200 })
    ])
    expect(index.contacts.map((c) => c.name)).toEqual(['Bob', 'Carol', 'Alice'])
  })

  it('ranks a person by their newest platform, not by the row it surfaces', () => {
    // Mike is newest on Telegram, but the learned preference surfaces his
    // WhatsApp row. Ordering must follow *when the user last spoke to him* — 900,
    // from Telegram — not the 100 on the row that happens to be displayed.
    // Ranking by the representative would put him below Zoe, who he is newer than.
    const index = buildContactIndex(
      [
        res('Mike Ross', 'whatsapp', { lastActivityAt: 100 }),
        res('Michael Ross', 'telegram', { lastActivityAt: 900 }),
        res('Zoe', 'whatsapp', { lastActivityAt: 500 })
      ],
      { preferences: { [identityKey('Mike Ross')]: 'whatsapp' } }
    )
    expect(names(index.contacts)).toEqual(['whatsapp/Mike Ross', 'whatsapp/Zoe'])
    // The row keeps its own platform's timestamp — only the *order* comes from
    // the person's newest activity, which is why Zoe (500) is still behind him.
    expect(index.contacts[0].lastActivityAt).toBe(100)
  })

  it('surfaces the preferred platform when the user has one for that person', () => {
    const index = buildContactIndex(
      [
        res('Mike Ross', 'whatsapp', { lastActivityAt: 100 }),
        res('Michael Ross', 'telegram', { lastActivityAt: 900 })
      ],
      { preferences: { [identityKey('Mike Ross')]: 'whatsapp' } }
    )
    expect(index.contacts).toHaveLength(1)
    expect(index.contacts[0].platformId).toBe('whatsapp')
  })

  it('emits one row per chat when several sources report the same chat', () => {
    // The cache is fed by a platform's walk, its recent list and live search,
    // which overlap freely — the same WhatsApp chat arrives from all three.
    const index = buildContactIndex([
      res('Alice', 'whatsapp', { chatId: 'w1', lastActivityAt: 100 }),
      res('Alice', 'whatsapp', { chatId: 'w1', lastActivityAt: 100, subtitle: 'see you' }),
      res('Alice', 'whatsapp', { chatId: 'w1', lastActivityAt: 100 })
    ])
    expect(index.contacts).toHaveLength(1)
  })

  it('keeps two chats with the same person on one platform apart', () => {
    // Two WhatsApp threads (a DM and a group) are two chats, not one person —
    // collapsing them by name would lose a real destination.
    const index = buildContactIndex([
      res('Alice', 'whatsapp', { chatId: 'dm', lastActivityAt: 100 }),
      res('Alice', 'whatsapp', { chatId: 'group', lastActivityAt: 200 })
    ])
    expect(index.contacts).toHaveLength(2)
  })

  it('prefers the richer of two rows for the same chat', () => {
    // Whichever source answered first must not decide the visible row: the one
    // carrying a real lastActivityAt and a subtitle has to win.
    const thin = res('Alice', 'whatsapp', { chatId: 'w1' })
    const rich = res('Alice', 'whatsapp', {
      chatId: 'w1',
      lastActivityAt: 1234,
      subtitle: 'you: see you soon',
      username: 'alice_w'
    })
    for (const [a, b] of [
      [thin, rich],
      [rich, thin]
    ]) {
      const index = buildContactIndex([a, b])
      expect(index.contacts[0].lastActivityAt).toBe(1234)
      expect(index.contacts[0].subtitle).toBe('you: see you soon')
      expect(index.contacts[0].username).toBe('alice_w')
    }
  })

  it('keeps an unread or platform-matched flag seen by either row', () => {
    const index = buildContactIndex([
      res('Alice', 'whatsapp', { chatId: 'w1' }),
      res('Alice', 'whatsapp', { chatId: 'w1', unread: true, matchedByPlatform: true })
    ])
    expect(index.contacts[0].unread).toBe(true)
    expect(index.contacts[0].matchedByPlatform).toBe(true)
  })

  it('never leaves a stale `unknown` presence on top of a known one', () => {
    const index = buildContactIndex([
      res('Alice', 'whatsapp', { chatId: 'w1', presence: 'online', lastActivityAt: 1 }),
      res('Alice', 'whatsapp', { chatId: 'w1', presence: 'unknown', lastActivityAt: 9 })
    ])
    expect(index.contacts[0].presence).toBe('online')
  })

  it('removes hidden contacts when hiding is on', () => {
    const index = buildContactIndex(
      [res('Alice', 'whatsapp'), res('Secret Friend', 'whatsapp')],
      { hiddenContacts: ['Secret Friend'], hideSensitive: true }
    )
    expect(index.contacts.map((c) => c.name)).toEqual(['Alice'])
  })

  it('leaves hidden contacts in place when hiding is switched off', () => {
    const index = buildContactIndex(
      [res('Alice', 'whatsapp'), res('Secret Friend', 'whatsapp')],
      { hiddenContacts: ['Secret Friend'], hideSensitive: false }
    )
    expect(index.contacts).toHaveLength(2)
  })

  it('is empty, not broken, with no rows at all', () => {
    expect(buildContactIndex([]).contacts).toEqual([])
  })
})

describe('pageContacts', () => {
  const index = buildContactIndex(
    Array.from({ length: 5 }, (_, i) =>
      res(`Person ${i}`, 'whatsapp', { chatId: `c${i}`, lastActivityAt: 1000 - i })
    )
  )

  it('returns the requested window and where to resume', () => {
    const page = pageContacts(index, 0, 2)
    expect(page.items.map((r) => r.name)).toEqual(['Person 0', 'Person 1'])
    expect(page.offset).toBe(0)
    expect(page.total).toBe(5)
    expect(page.nextOffset).toBe(2)
  })

  it('walks the whole list without gaps or repeats', () => {
    const seen: string[] = []
    let offset: number | null = 0
    let pages = 0
    while (offset !== null && pages < 10) {
      const page = pageContacts(index, offset, 2)
      seen.push(...page.items.map((r) => r.name))
      offset = page.nextOffset
      pages++
    }
    expect(seen).toEqual(['Person 0', 'Person 1', 'Person 2', 'Person 3', 'Person 4'])
  })

  it('reports exhaustion with a null cursor, not a short page', () => {
    const page = pageContacts(index, 4, 2)
    expect(page.items.map((r) => r.name)).toEqual(['Person 4'])
    expect(page.nextOffset).toBeNull()
  })

  it('answers past the end with an empty page rather than throwing', () => {
    // A scroll handler racing a refresh that shrank the index is normal.
    const page = pageContacts(index, 99, 10)
    expect(page.items).toEqual([])
    expect(page.nextOffset).toBeNull()
    expect(page.total).toBe(5)
  })

  it('tolerates a nonsense offset or limit from the renderer', () => {
    expect(pageContacts(index, -5, 0).items.map((r) => r.name)).toEqual(['Person 0'])
    expect(pageContacts(index, Number.NaN, Number.NaN).offset).toBe(0)
  })

  it('hands back a copy, so a caller cannot reorder the index in place', () => {
    const page = pageContacts(index, 0, 5)
    page.items.reverse()
    expect(index.contacts[0].name).toBe('Person 0')
  })
})
