/**
 * The contact cache, persisted between runs.
 *
 * Why this exists: every other part of the contact pipeline starts from nothing
 * on launch. The sessions have to log in, the pages have to load, and only then
 * can a walk read a single chat — so the first search and the first paint of the
 * contact list are always slower than every one after them. Keeping the last
 * known list on disk turns that cold start into a warm one: the popup has real
 * contacts to show and real rows to search within milliseconds of opening, and
 * {@link AppController} corrects them against the platforms a moment later.
 *
 * What is stored, and what deliberately is not:
 *
 *  - Stored: exactly what a platform's own chat list showed — id, display name,
 *    handle, subtitle, presence, last-activity time. Names are already persisted
 *    elsewhere (send history, hidden/priority contacts), so this adds no new
 *    category of data to the app.
 *  - NOT stored: inline `data:` avatars. One is tens of kilobytes and there can
 *    be thousands, which would mean rewriting tens of megabytes of JSON on every
 *    batch of a walk. They are re-derived from the platforms within seconds of
 *    launch, so dropping them costs a few seconds of initials tiles on a cold
 *    start and nothing at all afterwards.
 *  - Never stored: message content. Nothing here has ever seen any.
 *
 * Writes are debounced because the writer is a walk that produces a batch every
 * few hundred milliseconds; the point is to survive a restart, not to journal.
 */
import Store from 'electron-store'
import type { PlatformId, SearchResult } from '@shared/types'
import { PLATFORM_IDS } from '@shared/types'
import { hasUnreadBadge, stripUnreadBadge } from '@shared/contact-index'
import { logger } from '../logger'

interface Snapshot {
  /** Bumped when the row shape changes, so an old file is ignored, not parsed. */
  version: number
  savedAt: number
  rows: SearchResult[]
}

/**
 * Rows kept on disk. Comfortably above a realistic contact list and well below
 * the point where the file becomes slow to parse on startup — and the walk
 * refills anything beyond it within a minute anyway.
 */
const MAX_ROWS = 2000

/**
 * Rows kept in the recents snapshot.
 *
 * Small on purpose. The recents snapshot backs the popup's *idle view* — the
 * list of chats the user is actually in — so it only ever holds a few dozen
 * rows per platform, and a stale entry from a fortnight ago is worse than a
 * missing one. Capping it well below {@link MAX_ROWS} is what keeps a file that
 * is read at the very start of a launch cheap to parse.
 */
const MAX_RECENT_ROWS = 400

/** How long to wait after the last change before writing. */
const WRITE_DEBOUNCE_MS = 2500

const SNAPSHOT_VERSION = 1

export class ContactCacheStore {
  private readonly log = logger.scoped('contacts-store')
  private readonly store: Store<Snapshot>
  /**
   * The recents snapshot, kept in its own file rather than as a second field.
   *
   * The two are written by different producers on different schedules — the
   * search cache by a long walk that batches every few hundred milliseconds,
   * recents by one read of each chat list — and sharing one file would mean
   * every batch of the walk rewrote the recents along with it.
   */
  private readonly recentsStore: Store<Snapshot>
  private timer: NodeJS.Timeout | null = null
  private pending: SearchResult[] | null = null
  private recentsTimer: NodeJS.Timeout | null = null
  private recentsPending: SearchResult[] | null = null

  constructor() {
    this.store = new Store<Snapshot>({
      name: 'syncpaws-contacts',
      defaults: { version: SNAPSHOT_VERSION, savedAt: 0, rows: [] }
    })
    this.recentsStore = new Store<Snapshot>({
      name: 'syncpaws-recents',
      defaults: { version: SNAPSHOT_VERSION, savedAt: 0, rows: [] }
    })
  }

  /**
   * The last session's contacts, or an empty list if there is nothing usable.
   *
   * Tolerant by design: this file is written by a background task and read at
   * startup, so a truncated write or a shape from an older build must degrade to
   * "start empty" rather than throwing inside `start()` and taking the app with
   * it. Anything that fails the shape check is dropped row by row.
   *
   * Every row is passed through {@link repairRow} on the way out, which is what
   * actually clears the duplicate-contact report. Rows poisoned by the old
   * scrape — "1 unread messageAnas", "5 unread messagesAnas", "2 unread
   * messagesAnas", each a separate contact because the display name is the chat
   * id — are already on disk, and they survive restarts by definition. Fixing
   * the scrape alone would stop *new* ones being written while leaving the user
   * staring at the same wrong list, so the file is repaired as it is read.
   */
  load(): SearchResult[] {
    return this.read(this.store, MAX_ROWS, 'contacts')
  }

  /**
   * The previous session's recents — the popup's idle view, as it last looked.
   *
   * This is what makes a cold start instant *and* honest. Without it the idle
   * view has nothing to show until the first platform logs in and answers, which
   * on WhatsApp Web means a spinner for several seconds. With it, the list the
   * user sees is the one they saw when they last quit — real chats in real
   * order — and the live read corrects it a moment later.
   *
   * Deliberately not seeded from {@link load}'s snapshot: that one is the
   * accumulated search cache, whose rows carry timestamps from three different
   * sources, and paging the idle view straight out of it is what surfaced people
   * the user had never messaged.
   */
  loadRecents(): SearchResult[] {
    return this.read(this.recentsStore, MAX_RECENT_ROWS, 'recents')
  }

  /**
   * Note the current contact set; it is written once it stops changing.
   *
   * Called on every batch of every walk, so it must stay cheap — the copy is a
   * shallow one over an array the controller already holds, and the serialise
   * only happens on the trailing edge.
   */
  schedule(rows: readonly SearchResult[]): void {
    if (this.timer) clearTimeout(this.timer)
    this.pending = rows.slice(0, MAX_ROWS)
    this.timer = setTimeout(() => {
      this.timer = null
      this.flush()
    }, WRITE_DEBOUNCE_MS)
  }

  /** Note the current recent-chat set. Same contract as {@link schedule}. */
  scheduleRecents(rows: readonly SearchResult[]): void {
    if (this.recentsTimer) clearTimeout(this.recentsTimer)
    this.recentsPending = rows.slice(0, MAX_RECENT_ROWS)
    this.recentsTimer = setTimeout(() => {
      this.recentsTimer = null
      this.flushRecents()
    }, WRITE_DEBOUNCE_MS)
  }

  /** Write immediately — for shutdown, where there is no time to wait. */
  flush(): void {
    this.recentsFlushInto(false)
  }

  /** Write the recents snapshot immediately. */
  flushRecents(): void {
    this.recentsFlushInto(true)
  }

  /** Write both snapshots immediately. Called on shutdown. */
  flushAll(): void {
    this.write(this.store, ...this.take(false))
    this.write(this.recentsStore, ...this.take(true))
  }

  // --- internals -----------------------------------------------------------

  /** Read one snapshot, tolerating a truncated write or an older shape. */
  private read(store: Store<Snapshot>, max: number, what: string): SearchResult[] {
    try {
      const snapshot = store.store
      if (!snapshot || snapshot.version !== SNAPSHOT_VERSION) return []
      const rows = Array.isArray(snapshot.rows) ? snapshot.rows : []
      const usable = rows.filter(isRow).map(repairRow).slice(0, max)
      if (usable.length > 0) {
        this.log.info(`restored ${usable.length} ${what} from the previous session`)
      }
      return usable
    } catch (err) {
      this.log.warn(`could not read the saved ${what}`, err)
      return []
    }
  }

  /** Clear the timer and claim whatever is pending for `recents` (or not). */
  private take(recents: boolean): [SearchResult[] | null] {
    if (recents) {
      if (this.recentsTimer) {
        clearTimeout(this.recentsTimer)
        this.recentsTimer = null
      }
      const rows = this.recentsPending
      this.recentsPending = null
      return [rows]
    }
    if (this.timer) {
      clearTimeout(this.timer)
      this.timer = null
    }
    const rows = this.pending
    this.pending = null
    return [rows]
  }

  private recentsFlushInto(recents: boolean): void {
    this.write(recents ? this.recentsStore : this.store, ...this.take(recents))
  }

  private write(store: Store<Snapshot>, rows: SearchResult[] | null): void {
    if (!rows) return
    try {
      store.set({
        version: SNAPSHOT_VERSION,
        savedAt: Date.now(),
        rows: rows.map(withoutInlineAvatar)
      })
    } catch (err) {
      this.log.warn('could not save the contact cache', err)
    }
  }
}

/** A `data:` avatar is re-derivable and disproportionately large. Keep the rest. */
function withoutInlineAvatar(row: SearchResult): SearchResult {
  if (!row.avatarUrl || !row.avatarUrl.startsWith('data:')) return row
  return { ...row, avatarUrl: undefined }
}

/**
 * Undo a name that the old chat-list scrape read together with its unread badge.
 *
 * Both halves move: the chatId is what a later send searches WhatsApp for, so
 * repairing only the visible name would leave a contact that looks right and
 * cannot be sent to — the failure that made those chats unusable in the first
 * place. Rows that do not carry a badge are returned untouched, by identity, so
 * this costs one regex per row on the common path.
 */
function repairRow(row: SearchResult): SearchResult {
  if (!hasUnreadBadge(row.name) && !hasUnreadBadge(row.chatId)) return row
  const name = stripUnreadBadge(row.name)
  return {
    ...row,
    name,
    chatId: stripUnreadBadge(row.chatId),
    // The old read took the row's second line from whatever span was left once
    // the container had been mistaken for the title — which was the *name* span.
    // So a stored subtitle equal to the repaired name is that mistake, not a
    // message, and showing it renders the contact to themselves.
    subtitle: row.subtitle === name ? undefined : row.subtitle
  }
}

/**
 * Shape check for a row read off disk. Only the fields the rest of the app
 * dereferences unconditionally are required; everything optional is left to be
 * missing and is tolerated by the same code that tolerates a platform omitting it.
 */
function isRow(value: unknown): value is SearchResult {
  if (!value || typeof value !== 'object') return false
  const row = value as Partial<SearchResult>
  return (
    typeof row.chatId === 'string' &&
    row.chatId.length > 0 &&
    typeof row.name === 'string' &&
    PLATFORM_IDS.includes(row.platformId as PlatformId)
  )
}
