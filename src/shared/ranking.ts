/**
 * Cross-platform search ranking and recent-contact merging.
 *
 * This is the brain that sits *above* the individual platform adapters: each
 * adapter returns its own raw {@link SearchResult}s from its own DOM, and this
 * module blends them into one ranked list (for search) or one de-duplicated
 * people list (for the default "recent contacts" view).
 *
 * It is intentionally pure and Electron-free so it can be unit-tested in
 * isolation — the single most logic-heavy, regression-prone part of the app.
 */
import { fuzzyScore, normalize, tokenize } from './fuzzy'
import { canonicalToken, tokensAlias } from './nicknames'
import type {
  ContactPlatformPreferences,
  MergedContact,
  PresenceState,
  SearchResult
} from './types'

// --- Tunable scoring weights -------------------------------------------------
// Relevance (0..1) dominates; every other signal is a small additive nudge so
// that a clearly better name match always wins, and the nudges only decide
// order among comparably-relevant results.
const WEIGHTS = {
  /** Max boost for the most-recently-active result in the set. */
  recency: 0.12,
  /** Boost when the contact is currently online. */
  presenceOnline: 0.05,
  presenceAway: 0.02,
  /** Boost for unread conversations. */
  unread: 0.03,
  /** Boost when this platform is the user's learned preference for the person. */
  preference: 0.06
} as const

const PRESENCE_BOOST: Record<PresenceState, number> = {
  online: WEIGHTS.presenceOnline,
  away: WEIGHTS.presenceAway,
  offline: 0,
  unknown: 0
}

/**
 * Stable identity key for a display name, used to merge the same person across
 * platforms. Tokens are diacritic-folded, nickname-canonicalised, de-duped and
 * sorted so "Mike Ross" and "Ross, Michael" collapse to the same key.
 */
export function identityKey(name: string): string {
  const tokens = tokenize(name).map(canonicalToken)
  const unique = Array.from(new Set(tokens)).sort()
  return unique.join(' ') || normalize(name)
}

/**
 * Nickname-aware name relevance for single-token queries: typing "mike" should
 * strongly match a "Michael …" contact. Returns 0 when no alias relation holds.
 */
function nicknameScore(query: string, name: string): number {
  const q = normalize(query)
  if (!q || q.includes(' ')) return 0 // only for single-token first-name queries
  for (const token of tokenize(name)) {
    if (tokensAlias(q, token)) return 0.84
    // "mike" (→michael) as a prefix of a longer canonical token.
    if (canonicalToken(token).startsWith(canonicalToken(q)) && canonicalToken(q).length >= 3) {
      return 0.78
    }
  }
  return 0
}

/**
 * Band a *platform-matched* result is guaranteed to land in. When a platform's
 * own search returns a row for the query, that answer is authoritative and must
 * never be discarded: WhatsApp knows "Basitt" means "Basit", and no local string
 * metric does (it scores that pair at zero). The floor keeps the row in the
 * list; the ceiling keeps it below a genuine local exact/prefix match, so a
 * platform's fuzzy guess can't outrank the contact the user actually typed.
 */
const PLATFORM_MATCH_FLOOR = 0.5
const PLATFORM_MATCH_CEIL = 0.88

/** Message-content matches sit lower: the *name* didn't match, the body did. */
const MESSAGE_MATCH_FLOOR = 0.45
const MESSAGE_MATCH_CEIL = 0.8

const clamp = (value: number, min: number, max: number): number =>
  Math.min(max, Math.max(min, value))

/**
 * Relevance of a single result to a query, 0..1.
 *
 * Combines our own fuzzy/nickname matching on the name **and handle** with the
 * adapter's own `matchScore`, trusting the platform when it reports a match our
 * local matcher can't see — a message-content hit, or a name our string metric
 * scores at zero — while never letting either outrank a real exact name match.
 *
 * Searching the handle is what makes "find them by username" work: an Instagram
 * friend saved under a styled display name is still reachable by typing
 * `nomiherex00`, and a WhatsApp contact by their number.
 */
export function relevanceOf(query: string, result: SearchResult): number {
  // Strip a leading '@' so a query like '@nomiherex00' matches against the
  // username field 'nomiherex00'. Without this the literal '@' poisons the
  // fuzzy score to 0, causing the ranker to silently discard the result.
  const q = query.replace(/^@/, '')
  const nameRelevance = Math.max(
    fuzzyScore(q, result.name),
    nicknameScore(q, result.name),
    result.username ? fuzzyScore(q, result.username) : 0,
    result.subtitle ? fuzzyScore(q, result.subtitle) * 0.9 : 0
  )

  if (result.matchedInMessage) {
    // Surface message hits in their own band, honouring the adapter's score.
    return Math.max(
      nameRelevance,
      clamp(result.matchScore, MESSAGE_MATCH_FLOOR, MESSAGE_MATCH_CEIL)
    )
  }
  if (result.matchedByPlatform) {
    return Math.max(
      nameRelevance,
      clamp(result.matchScore, PLATFORM_MATCH_FLOOR, PLATFORM_MATCH_CEIL)
    )
  }
  return nameRelevance
}

/** Composite score = relevance + small additive boosts. Exposed for testing. */
export function compositeScore(
  relevance: number,
  result: SearchResult,
  opts: { recencyBoost: number; isPreferred: boolean }
): number {
  let score = relevance
  score += opts.recencyBoost
  score += PRESENCE_BOOST[result.presence]
  if (result.unread) score += WEIGHTS.unread
  if (opts.isPreferred) score += WEIGHTS.preference
  return score
}

/**
 * Map each result's `lastActivityAt` to a 0..`recency` boost, normalised across
 * the provided set (newest → full boost). Normalising within the set keeps the
 * function deterministic and free of any wall-clock dependency.
 */
function recencyBoosts(results: SearchResult[]): number[] {
  const times = results.map((r) => r.lastActivityAt ?? 0)
  const max = Math.max(...times, 0)
  const min = Math.min(...times.filter((t) => t > 0), max)
  const span = max - min
  return results.map((r) => {
    const t = r.lastActivityAt ?? 0
    if (t <= 0 || max <= 0) return 0
    const normalised = span > 0 ? (t - min) / span : 1
    return normalised * WEIGHTS.recency
  })
}

/**
 * Test whether a contact matches any entry in the user's hidden contacts list.
 */
export function isContactHidden(
  contact: { name: string; username?: string; chatId?: string },
  hiddenList?: string[]
): boolean {
  if (!hiddenList || hiddenList.length === 0) return false
  const nameNorm = contact.name.toLowerCase().trim()
  const userNorm = contact.username ? contact.username.toLowerCase().replace(/^@/, '').trim() : ''
  const chatNorm = contact.chatId ? contact.chatId.toLowerCase().trim() : ''

  return hiddenList.some((h) => {
    const raw = h.toLowerCase().trim()
    const clean = raw.replace(/^@/, '')
    if (!clean) return false
    return (
      nameNorm === raw ||
      nameNorm === clean ||
      (userNorm && (userNorm === raw || userNorm === clean)) ||
      (chatNorm && (chatNorm === raw || chatNorm === clean))
    )
  })
}

/**
 * Rank raw cross-platform search results for a query. Drops non-matches
 * (relevance 0 — which, by design, a platform-matched or message-matched result
 * can never be), then sorts by the composite score, breaking ties by recency and
 * then name for stable output.
 */
export function rankSearchResults(
  query: string,
  results: SearchResult[],
  prefs: ContactPlatformPreferences = {},
  hiddenContacts?: string[]
): SearchResult[] {
  const visible = hiddenContacts && hiddenContacts.length > 0
    ? results.filter((r) => !isContactHidden(r, hiddenContacts))
    : results

  const boosts = recencyBoosts(visible)
  const scored = visible.map((result, i) => {
    const relevance = relevanceOf(query, result)
    const isPreferred = prefs[identityKey(result.name)] === result.platformId
    const composite = compositeScore(relevance, result, {
      recencyBoost: boosts[i],
      isPreferred
    })
    return { result, relevance, composite }
  })

  return scored
    .filter((s) => s.relevance > 0)
    .sort(
      (a, b) =>
        b.composite - a.composite ||
        (b.result.lastActivityAt ?? 0) - (a.result.lastActivityAt ?? 0) ||
        a.result.name.localeCompare(b.result.name)
    )
    .map((s) => s.result)
}

/**
 * Merge raw results (typically each platform's recent chats) into a
 * de-duplicated, recency-sorted list of people. Each person keeps every
 * platform they're reachable on; the surfaced `preferredPlatform` honours a
 * learned preference when present, else the platform with the most recent
 * activity.
 *
 * A person therefore holds at most one chat per platform. That is what makes
 * the result a list of *destinations*, not a list of names: two chats on the
 * same platform are two places to send something, however similar they look
 * (see {@link bucketKeyFor}).
 */
export function mergeContacts(
  results: SearchResult[],
  prefs: ContactPlatformPreferences = {},
  hiddenContacts?: string[]
): MergedContact[] {
  const visible = hiddenContacts && hiddenContacts.length > 0
    ? results.filter((r) => !isContactHidden(r, hiddenContacts))
    : results

  const groups = new Map<string, SearchResult[]>()
  for (const result of visible) {
    const key = bucketKeyFor(groups, identityKey(result.name), result)
    const bucket = groups.get(key)
    if (bucket) bucket.push(result)
    else groups.set(key, [result])
  }

  const merged: MergedContact[] = []
  for (const [key, bucket] of groups) {
    // Most-recent first within the person's platforms.
    const reachableOn = [...bucket].sort(
      (a, b) => (b.lastActivityAt ?? 0) - (a.lastActivityAt ?? 0)
    )
    const preferred = prefs[key]
    const preferredPlatform =
      preferred && reachableOn.some((r) => r.platformId === preferred)
        ? preferred
        : reachableOn[0].platformId
    const best = reachableOn.find((r) => r.platformId === preferredPlatform) ?? reachableOn[0]
    merged.push({
      identityKey: key,
      displayName: best.name,
      avatarUrl: reachableOn.find((r) => r.avatarUrl)?.avatarUrl,
      reachableOn,
      preferredPlatform,
      lastActivityAt: reachableOn[0].lastActivityAt
    })
  }

  return merged.sort(
    (a, b) =>
      (b.lastActivityAt ?? 0) - (a.lastActivityAt ?? 0) ||
      a.displayName.localeCompare(b.displayName)
  )
}

/**
 * Which group a row belongs to, given the groups built so far.
 *
 * Normally this is just the name's identity key — that is the whole point of
 * the merge, and it is what folds "Mike Ross" and "Michael Ross" into one
 * person reachable on two platforms.
 *
 * The exception is a second chat on a platform the person is *already* on. A
 * WhatsApp DM with Alex and a WhatsApp group called Alex are two destinations
 * that happen to share a label; folding them together would surface one and
 * silently drop the other, and a contact list that claims to be complete cannot
 * be allowed to lose a destination. Such a row gets a private key of its own, so
 * it survives as its own entry while still being found by the same searches.
 */
function bucketKeyFor(
  groups: Map<string, SearchResult[]>,
  base: string,
  result: SearchResult
): string {
  const primary = groups.get(base)
  if (!primary) return base
  const samePlatform = primary.filter((r) => r.platformId === result.platformId)
  // A different platform merges; so does the identical chat arriving twice.
  if (samePlatform.length === 0) return base
  if (samePlatform.some((r) => r.chatId === result.chatId)) return base
  // A NUL cannot survive identityKey's normalisation, so this synthetic key can
  // never collide with a real one.
  return `${base}\0${result.platformId}:${result.chatId}`
}
