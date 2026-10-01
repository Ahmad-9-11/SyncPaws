import { describe, expect, it } from 'vitest'
import {
  compositeScore,
  identityKey,
  isContactHidden,
  mergeContacts,
  rankSearchResults,
  relevanceOf
} from '@shared/ranking'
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
    matchScore: 0,
    ...extra
  }
}

describe('identityKey', () => {
  it('folds nicknames so the same person collapses across platforms', () => {
    expect(identityKey('Mike Ross')).toBe(identityKey('Michael Ross'))
  })

  it('is order-independent (sorted tokens)', () => {
    expect(identityKey('Mike Ross')).toBe(identityKey('Ross Mike'))
  })

  it('honours the documented "Ross, Michael" ≡ "Michael Ross" merge', () => {
    expect(identityKey('Ross, Michael')).toBe(identityKey('Michael Ross'))
  })

  it('de-duplicates repeated tokens', () => {
    expect(identityKey('John John Smith')).toBe(identityKey('John Smith'))
  })

  it('keeps genuinely different people apart', () => {
    expect(identityKey('Alice Smith')).not.toBe(identityKey('Bob Smith'))
  })
})

describe('relevanceOf', () => {
  it('scores a strong name match highly', () => {
    expect(relevanceOf('john', res('John Smith', 'whatsapp'))).toBeGreaterThan(0.9)
  })

  it('uses nickname folding where the fuzzy matcher alone would miss', () => {
    // "mike" is not a fuzzy prefix/subsequence of "Michael" but is an alias.
    const r = relevanceOf('mike', res('Michael Scott', 'telegram'))
    expect(r).toBeCloseTo(0.84, 5)
  })

  it('surfaces a message-content match in the 0.45..0.8 band', () => {
    const r = relevanceOf(
      'deadline',
      res('Bob', 'slack', { matchedInMessage: true, matchScore: 0.7 })
    )
    expect(r).toBeCloseTo(0.7, 5)
  })

  it('clamps message relevance to [0.45, 0.8]', () => {
    const hi = relevanceOf('x', res('Bob', 'slack', { matchedInMessage: true, matchScore: 0.99 }))
    const lo = relevanceOf('x', res('Bob', 'slack', { matchedInMessage: true, matchScore: 0.01 }))
    expect(hi).toBeCloseTo(0.8, 5)
    expect(lo).toBeCloseTo(0.45, 5)
  })

  it('never lets a message match outrank an exact name match', () => {
    const r = relevanceOf(
      'john',
      res('John', 'discord', { matchedInMessage: true, matchScore: 0.99 })
    )
    expect(r).toBe(1)
  })

  it('matches against the subtitle at a slight discount', () => {
    const r = relevanceOf('smith', res('Bob', 'whatsapp', { subtitle: '@smithy' }))
    expect(r).toBeGreaterThan(0.5)
  })

  it('returns 0 for a total non-match', () => {
    expect(relevanceOf('zzzq', res('Alice', 'whatsapp'))).toBe(0)
  })
})

describe('compositeScore', () => {
  it('adds recency, presence, unread and preference boosts', () => {
    const r = res('Sam', 'whatsapp', { presence: 'online', unread: true })
    const s = compositeScore(0.9, r, { recencyBoost: 0.12, isPreferred: true })
    // 0.9 + 0.12 + 0.05 (online) + 0.03 (unread) + 0.06 (preferred)
    expect(s).toBeCloseTo(1.16, 5)
  })

  it('adds nothing for an offline, read, non-preferred result with no recency', () => {
    const r = res('Sam', 'whatsapp', { presence: 'offline' })
    expect(compositeScore(0.5, r, { recencyBoost: 0, isPreferred: false })).toBeCloseTo(0.5, 5)
  })

  it('weights online presence above away', () => {
    const online = compositeScore(0.5, res('A', 'whatsapp', { presence: 'online' }), {
      recencyBoost: 0,
      isPreferred: false
    })
    const away = compositeScore(0.5, res('A', 'whatsapp', { presence: 'away' }), {
      recencyBoost: 0,
      isPreferred: false
    })
    expect(online).toBeGreaterThan(away)
    expect(away).toBeGreaterThan(0.5)
  })
})

describe('rankSearchResults', () => {
  it('drops results that do not match the query at all', () => {
    const out = rankSearchResults('john', [
      res('John Smith', 'whatsapp'),
      res('Alice Jones', 'telegram')
    ])
    expect(out.map((r) => r.name)).toEqual(['John Smith'])
  })

  it('breaks relevance ties by recency and presence', () => {
    const older = res('Sam Carter', 'whatsapp', { presence: 'offline', lastActivityAt: 100 })
    const newer = res('Sam Carter', 'telegram', { presence: 'online', lastActivityAt: 200 })
    const out = rankSearchResults('sam', [older, newer])
    expect(out.map((r) => r.platformId)).toEqual(['telegram', 'whatsapp'])
  })

  it('lets a learned platform preference win among equally-relevant results', () => {
    const wa = res('Sam Carter', 'whatsapp')
    const tg = res('Sam Carter', 'telegram')
    const prefs = { [identityKey('Sam Carter')]: 'whatsapp' as PlatformId }
    const out = rankSearchResults('sam', [tg, wa], prefs)
    expect(out[0].platformId).toBe('whatsapp')
  })

  it('includes a message-only match that has no name relevance', () => {
    const out = rankSearchResults('deadline', [
      res('Bob', 'slack', { matchedInMessage: true, matchScore: 0.6 })
    ])
    expect(out).toHaveLength(1)
  })

  it('is a pure function — does not mutate or reorder its input array', () => {
    const input = [res('Beta', 'whatsapp'), res('Alpha', 'telegram')]
    const snapshot = [...input]
    rankSearchResults('zzz', input)
    expect(input).toEqual(snapshot)
  })
})

describe('mergeContacts', () => {
  it('merges the same person across platforms into one contact', () => {
    const merged = mergeContacts([
      res('Mike Ross', 'whatsapp', { lastActivityAt: 100 }),
      res('Michael Ross', 'telegram', { lastActivityAt: 200 })
    ])
    expect(merged).toHaveLength(1)
    expect(merged[0].reachableOn).toHaveLength(2)
  })

  it('surfaces the most-recent platform and name by default', () => {
    const merged = mergeContacts([
      res('Mike Ross', 'whatsapp', { lastActivityAt: 100 }),
      res('Michael Ross', 'telegram', { lastActivityAt: 200 })
    ])
    expect(merged[0].preferredPlatform).toBe('telegram')
    expect(merged[0].displayName).toBe('Michael Ross')
    expect(merged[0].lastActivityAt).toBe(200)
  })

  it('honours a learned preference for the surfaced platform, keeping newest activity', () => {
    const key = identityKey('Mike Ross')
    const merged = mergeContacts(
      [
        res('Mike Ross', 'whatsapp', { lastActivityAt: 100 }),
        res('Michael Ross', 'telegram', { lastActivityAt: 200 })
      ],
      { [key]: 'whatsapp' }
    )
    expect(merged[0].preferredPlatform).toBe('whatsapp')
    expect(merged[0].displayName).toBe('Mike Ross')
    expect(merged[0].lastActivityAt).toBe(200) // recency is independent of preference
  })

  it('picks up an avatar from whichever platform has one', () => {
    const merged = mergeContacts([
      res('Mike Ross', 'whatsapp', { lastActivityAt: 100 }),
      res('Michael Ross', 'telegram', { lastActivityAt: 200, avatarUrl: 'http://x/a.png' })
    ])
    expect(merged[0].avatarUrl).toBe('http://x/a.png')
  })

  it('keeps distinct people separate and sorts them by recency', () => {
    const merged = mergeContacts([
      res('Alice', 'whatsapp', { lastActivityAt: 100 }),
      res('Bob', 'telegram', { lastActivityAt: 300 }),
      res('Carol', 'discord', { lastActivityAt: 200 })
    ])
    expect(merged.map((m) => m.displayName)).toEqual(['Bob', 'Carol', 'Alice'])
  })
})

describe('relevanceOf — a platform that matched for us', () => {
  it("keeps a platform's own hit that our local matcher scores at zero", () => {
    // The reported bug: WhatsApp's search returns "Basit" for the query "Basitt".
    // Whatever we think of that pair locally, the platform's answer is data.
    const r = relevanceOf(
      'zzqq',
      res('Basit', 'whatsapp', { matchedByPlatform: true, matchScore: 0.9 })
    )
    expect(r).toBeGreaterThanOrEqual(0.5)
  })

  it('clamps platform relevance to [0.5, 0.88]', () => {
    const hi = relevanceOf('zzqq', res('B', 'whatsapp', { matchedByPlatform: true, matchScore: 1 }))
    const lo = relevanceOf('zzqq', res('B', 'whatsapp', { matchedByPlatform: true, matchScore: 0 }))
    expect(hi).toBeCloseTo(0.88, 5)
    expect(lo).toBeCloseTo(0.5, 5)
  })

  it("never lets a platform's fuzzy guess outrank an exact local name match", () => {
    const guess = relevanceOf(
      'basit',
      res('Basit Sports Group', 'whatsapp', { matchedByPlatform: true, matchScore: 1 })
    )
    const exact = relevanceOf('basit', res('Basit', 'whatsapp'))
    expect(exact).toBeGreaterThan(guess)
  })

  it('still prefers the local score when it is the stronger signal', () => {
    const r = relevanceOf(
      'basit',
      res('Basit', 'whatsapp', { matchedByPlatform: true, matchScore: 0.4 })
    )
    expect(r).toBe(1)
  })
})

describe('relevanceOf — finding people by handle', () => {
  const friend = res('几ㄖ卂爪卂几 卂ㄚㄩ乃', 'instagram', { username: 'nomiherex00' })

  it('matches an exactly-typed @username', () => {
    expect(relevanceOf('nomiherex00', friend)).toBe(1)
  })

  it('matches a prefix of the username', () => {
    expect(relevanceOf('nomihe', friend)).toBeGreaterThan(0.9)
  })

  it('matches the styled display name typed in plain letters', () => {
    expect(relevanceOf('noaman', friend)).toBeGreaterThan(0.85)
  })

  it('keeps a digits-only query that the platform itself resolved to a contact', () => {
    // WhatsApp handles number lookup in its own search box, so the row arrives
    // already matched; ranking must not throw it away for looking nothing like
    // the digits that were typed.
    const r = relevanceOf(
      '923001234567',
      res('Basit', 'whatsapp', { matchedByPlatform: true, matchScore: 0.9 })
    )
    expect(r).toBeGreaterThanOrEqual(0.5)
  })
})

describe('rankSearchResults — the reported regression', () => {
  it('surfaces the friend the platform found for a mistyped query', () => {
    const out = rankSearchResults('Basitt', [
      res('Basit', 'whatsapp', { matchedByPlatform: true, matchScore: 0.9 }),
      res('Katherine', 'whatsapp', { matchedByPlatform: false, matchScore: 0 })
    ])
    expect(out.map((r) => r.name)).toEqual(['Basit'])
  })

  it('finds the Instagram friend by handle even though the name looks nothing like it', () => {
    const out = rankSearchResults('nomiherex00', [
      res('几ㄖ卂爪卂几 卂ㄚㄩ乃', 'instagram', { username: 'nomiherex00' }),
      res('Someone Else', 'instagram', { username: 'else' })
    ])
    expect(out.map((r) => r.username)).toEqual(['nomiherex00'])
  })

  it('ranks a correctly-spelled local match above a platform-only hit', () => {
    const out = rankSearchResults('basit', [
      res('Basit Cricket Group', 'telegram', { matchedByPlatform: true, matchScore: 1 }),
      res('Basit', 'whatsapp')
    ])
    expect(out[0].name).toBe('Basit')
  })
})

describe('relevanceOf — @ prefix queries', () => {
  it('strips a leading @ so @username matches the username field', () => {
    const r = relevanceOf('@nomiherex00', res('几ㄖ卂爪卂几', 'instagram', { username: 'nomiherex00' }))
    expect(r).toBe(1) // exact match after stripping @
  })

  it('handles a partial @prefix match', () => {
    const r = relevanceOf('@nomihe', res('几ㄖ卂爪卂几', 'instagram', { username: 'nomiherex00' }))
    expect(r).toBeGreaterThan(0.9)
  })

  it('does not break when query is just @', () => {
    const r = relevanceOf('@', res('Alice', 'whatsapp'))
    expect(r).toBe(0) // empty after stripping, no match
  })
})

describe('rankSearchResults — @ prefix queries', () => {
  it('finds a friend by @username and keeps the result', () => {
    const out = rankSearchResults('@nomiherex00', [
      res('几ㄖ卂爪卂几 卂ㄚㄩ乃', 'instagram', { username: 'nomiherex00' }),
      res('Someone Else', 'instagram', { username: 'else' })
    ])
    expect(out).toHaveLength(1)
    expect(out[0].username).toBe('nomiherex00')
  })

  it('does not drop inbox results when searching by @handle', () => {
    // Simulate an Instagram inbox match where matchedByPlatform is false
    // (inbox-tier results are locally scored, not platform-matched).
    const out = rankSearchResults('@testuser', [
      res('Test User', 'instagram', { username: 'testuser', matchScore: 0 })
    ])
    expect(out).toHaveLength(1)
  })
})

describe('isContactHidden & Privacy filtering', () => {
  it('correctly detects hidden contacts by name or username', () => {
    expect(isContactHidden({ name: 'Secret Friend' }, ['Secret Friend'])).toBe(true)
    expect(isContactHidden({ name: 'Secret Friend', username: 'secret_user' }, ['@secret_user'])).toBe(true)
    expect(isContactHidden({ name: 'Public Contact' }, ['Secret Friend'])).toBe(false)
  })

  it('filters out hidden contacts from search results', () => {
    const results = [
      res('Alice Smith', 'whatsapp'),
      res('Secret Contact', 'telegram'),
      res('Bob Jones', 'instagram', { username: 'bobjones' })
    ]
    const out = rankSearchResults('Alice', results, {}, ['Secret Contact', '@bobjones'])
    expect(out.map((r) => r.name)).toEqual(['Alice Smith'])
  })

  it('filters out hidden contacts from merged contacts', () => {
    const results = [
      res('Alice Smith', 'whatsapp'),
      res('Secret Contact', 'telegram')
    ]
    const out = mergeContacts(results, {}, ['Secret Contact'])
    expect(out.map((c) => c.displayName)).toEqual(['Alice Smith'])
  })
})
