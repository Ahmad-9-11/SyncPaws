/**
 * The contact index: every chat SyncPaws knows about, merged into people,
 * ordered most-recently-active first, and handed out a page at a time.
 *
 * This is the module behind "show me all my contacts, scrollable" and "let
 * search be instant". It exists as its own pure unit because both of those are
 * really the same question asked twice — *what is the full set of people, in
 * what order* — and the previous answer, "whatever each platform happened to
 * return for the last query", could not answer either.
 *
 * Two things it deliberately does NOT do:
 *
 *  1. It never talks to a platform. Adapters produce {@link SearchResult}s; this
 *     orders and pages them. That keeps the ordering rules testable without an
 *     Electron runtime, which is where the interesting bugs live.
 *  2. It never trims the list to a display size. Callers page it. A limit baked
 *     in here is a limit the UI cannot scroll past, which is exactly the bug
 *     this module replaces.
 */
import { mergeContacts } from './ranking'
import type { ContactPage, ContactPlatformPreferences, SearchResult } from './types'

/** How to build the index: who to hide, and whose platform to surface first. */
export interface ContactIndexOptions {
  /** identityKey → the platform the user usually messages this person on. */
  preferences?: ContactPlatformPreferences
  /** Contact names/handles/chat ids to leave out (privacy mode). */
  hiddenContacts?: string[]
  /**
   * Whether `hiddenContacts` is enforced. An empty list and a disabled list mean
   * the same thing, so this only matters for readability at the call site —
   * `hideSensitiveContacts: false` passes `hiddenContacts: undefined` instead.
   */
  hideSensitive?: boolean
}

/**
 * The built index. `contacts` is one representative per person, already ordered.
 * Treated as immutable: rebuild with {@link buildContactIndex} rather than
 * mutating, so a page handed to the UI can never be reordered underneath it.
 */
export interface ContactIndex {
  readonly contacts: readonly SearchResult[]
}

/**
 * A chat name that is really WhatsApp's screen-reader unread badge with a name
 * stuck on the end ("2 unread messagesAnas").
 *
 * The badge is a leaf that sits *before* the name inside the same title
 * container, so anything that reads that container's `textContent` gets the
 * count prefixed onto the person. It is matched here rather than only in the
 * scraper because the damage is not confined to a live scrape: the display name
 * doubles as the chat id, so each unread count minted a *new* contact, and those
 * rows were then written to the on-disk contact cache — where they outlive the
 * scrape that produced them and reappear on every launch afterwards.
 *
 * Optional digit rather than a required one, because the singular form
 * ("1 unread message") and a bare screen-reader label ("unread messages") both
 * occur. `^`-anchored: a name merely *containing* the phrase is a real name.
 */
const UNREAD_BADGE_PREFIX = /^\s*\d*\s*unread\s+messages?\s*/i

/**
 * Drop a leading unread badge from a scraped chat name.
 *
 * Returns the input unchanged when stripping would leave nothing — a row whose
 * entire name was the badge is a broken read, and an empty name is worse than a
 * wrong one: it matches every query, renders as a blank row, and cannot be
 * navigated to.
 */
export function stripUnreadBadge(name: string): string {
  if (!UNREAD_BADGE_PREFIX.test(name)) return name
  const stripped = name.replace(UNREAD_BADGE_PREFIX, '').trim()
  return stripped.length > 0 ? stripped : name
}

/** Whether a name still carries a leading unread badge. For repairing stored rows. */
export function hasUnreadBadge(name: string): boolean {
  return UNREAD_BADGE_PREFIX.test(name)
}

/**
 * Collapse duplicate rows for the *same chat*.
 *
 * Different from the identity merge below, and needed before it: the cache is
 * fed by several sources (a platform's own all-contacts walk, its recent list,
 * live search) that overlap freely, so the same WhatsApp chat can arrive three
 * times. Merging by identity would hide that for one-platform contacts but not
 * for anyone reachable on two, where it would then look like two separate chats
 * on the same platform.
 *
 * The richest row wins rather than the first: a row from search carries a
 * `subtitle`, one from the chat-list walk carries a real `lastActivityAt`, and
 * keeping whichever happened to arrive first would make the visible order
 * depend on which platform answered quickest.
 *
 * This is also the single choke point where a badge-poisoned name is repaired,
 * and it has to happen *here* rather than only in the scraper: rows also arrive
 * from the on-disk cache, which may have been written by an older build. Both
 * halves of the row move together — name *and* chatId — because the chatId is
 * what a later send navigates to, so fixing only the visible name would leave
 * the contact displaying correctly and still be unsendable.
 */
function dedupeByChat(results: readonly SearchResult[]): SearchResult[] {
  const best = new Map<string, SearchResult>()
  for (const raw of results) {
    const result = repairRow(raw)
    const key = `${result.platformId}:${result.chatId}`
    const existing = best.get(key)
    if (!existing) {
      best.set(key, result)
      continue
    }
    best.set(key, mergeRow(existing, result))
  }
  return [...best.values()]
}

/** Strip a leaked unread badge off a row's name and chat id, if it carries one. */
function repairRow(row: SearchResult): SearchResult {
  if (!hasUnreadBadge(row.name) && !hasUnreadBadge(row.chatId)) return row
  const name = stripUnreadBadge(row.name)
  return {
    ...row,
    name,
    chatId: stripUnreadBadge(row.chatId),
    // A preview that says exactly what the name says is the old read's mistake,
    // not a message: the row's second line was taken from the name span once the
    // title container had been mistaken for the title.
    subtitle: row.subtitle === name ? undefined : row.subtitle
  }
}

/** Fold two rows for the same chat, preferring whichever has more to offer. */
function mergeRow(a: SearchResult, b: SearchResult): SearchResult {
  const newer = (b.lastActivityAt ?? 0) > (a.lastActivityAt ?? 0) ? b : a
  const older = newer === a ? b : a
  return {
    ...older,
    ...newer,
    // Either source having seen these is enough — they are facts about the chat,
    // not about the query that surfaced it.
    unread: a.unread || b.unread,
    matchedByPlatform: a.matchedByPlatform || b.matchedByPlatform,
    subtitle: newer.subtitle ?? older.subtitle,
    avatarUrl: newer.avatarUrl ?? older.avatarUrl,
    username: newer.username ?? older.username,
    presence: newer.presence === 'unknown' ? older.presence : newer.presence,
    lastActivityAt: a.lastActivityAt ?? b.lastActivityAt
  }
}

/**
 * The representative row for a person: the platform the user actually messages
 * them on when that preference is known and still reachable, else the one they
 * were last active on. Mirrors `mergeContacts`' own choice, so the row the popup
 * shows is the one a send will use.
 */
function representativeOf(
  contact: ReturnType<typeof mergeContacts>[number]
): SearchResult | undefined {
  return (
    contact.reachableOn.find((r) => r.platformId === contact.preferredPlatform) ??
    contact.reachableOn[0]
  )
}

/**
 * Build the index from every row the app currently holds.
 *
 * Ordering is the *person's* most recent activity across all their platforms —
 * `mergeContacts` decides that, and it is deliberately not re-sorted here. A
 * person can be newest on Instagram and reachable on WhatsApp, and ordering by
 * the representative row's own timestamp instead would rank them by whichever
 * platform won the tiebreak rather than by when the user last spoke to them.
 */
export function buildContactIndex(
  results: readonly SearchResult[],
  opts: ContactIndexOptions = {}
): ContactIndex {
  const hidden = opts.hideSensitive === false ? undefined : opts.hiddenContacts
  const merged = mergeContacts(dedupeByChat(results), opts.preferences ?? {}, hidden)
  const contacts: SearchResult[] = []
  for (const contact of merged) {
    const row = representativeOf(contact)
    if (row) contacts.push(row)
  }
  return { contacts }
}

/**
 * One page of the index. `offset` past the end yields an empty page with a null
 * cursor rather than an error — a scroll handler racing a refresh that shrank
 * the list is a normal event, not a bug worth an exception.
 */
export function pageContacts(
  index: ContactIndex,
  offset: number,
  limit: number
): ContactPage {
  const total = index.contacts.length
  const start = Math.max(0, Math.floor(offset) || 0)
  const size = Math.max(1, Math.floor(limit) || 0)
  if (start >= total) return { items: [], offset: start, total, nextOffset: null }

  const items = index.contacts.slice(start, start + size)
  const end = start + items.length
  return { items: [...items], offset: start, total, nextOffset: end < total ? end : null }
}
