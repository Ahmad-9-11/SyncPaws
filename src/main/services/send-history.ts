/**
 * Local, privacy-preserving send history.
 *
 * By design this records only *that* a send happened — platform, contact name,
 * kind and time — and NEVER the image or any message content. It exists so the
 * user can glance at "did that screenshot actually go to Mum?", not as a
 * message archive. Stored in its own native JSON file, capped to a sane length.
 */
import { randomUUID } from 'node:crypto'
import Store from 'electron-store'
import type { PlatformId, SendHistoryEntry } from '@shared/types'

interface HistoryShape {
  entries: SendHistoryEntry[]
}

export class SendHistory {
  private static readonly MAX_ENTRIES = 200
  private readonly store: Store<HistoryShape>

  constructor() {
    this.store = new Store<HistoryShape>({ name: 'syncpaws-history', defaults: { entries: [] } })
  }

  /** Most-recent-first list of history entries. */
  list(): SendHistoryEntry[] {
    return this.store.get('entries')
  }

  /** Append a send record (metadata only) and return it. */
  record(
    platformId: PlatformId,
    contactName: string,
    kind: SendHistoryEntry['kind'] = 'image'
  ): SendHistoryEntry {
    const entry: SendHistoryEntry = {
      id: randomUUID(),
      platformId,
      contactName,
      kind,
      timestamp: Date.now()
    }
    const next = [entry, ...this.store.get('entries')].slice(0, SendHistory.MAX_ENTRIES)
    this.store.set('entries', next)
    return entry
  }

  clear(): void {
    this.store.set('entries', [])
  }
}
