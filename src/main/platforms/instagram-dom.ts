/**
 * Pure, Electron-free DOM parsers for Instagram's Direct UI.
 *
 * Why this file is separate from `instagram.ts`:
 *  - These functions run in TWO places and must behave identically in both:
 *      1. In production they are serialised with `Function.prototype.toString()`
 *         and injected into the live Instagram page by the adapter.
 *      2. In unit tests they run directly against a jsdom `Document`, so the
 *         exact scraping/merge logic that ships is the logic under test.
 *  - To survive `.toString()` injection each parser is FULLY SELF-CONTAINED:
 *    it references no module-level helper, constant or import (a bundler is free
 *    to rename or drop those, which would break the injected copy). Small
 *    helpers are therefore declared *inside* each function. The mild duplication
 *    is the price of "what ships is what's tested".
 *  - Nothing here reads `innerText` (Chrome-only; jsdom returns undefined).
 *    Text is always derived from explicit `<span>`/`textContent`, so fixtures
 *    behave the same as the real DOM.
 *
 * Instagram hashes/obfuscates its class names, so every selector keys off
 * *stable, semantic* hooks — roles, hrefs, alt text, aria-labels — never a
 * class name. Verified against the Instagram web DOM as of 2026-08.
 */
import { normalize } from '@shared/fuzzy'

/** A single contact/thread row scraped from either the inbox or the picker. */
export interface IgContactRow {
  /** Thread id parsed from a `/direct/t/<id>/` link, or '' when unknown. */
  threadId: string
  /** Instagram @username (from the new-message picker / avatar alt), or ''. */
  username: string
  /** Best display name we could read (full name, else the handle). */
  name: string
  /** Secondary line — a message preview (inbox) or the @handle (picker). */
  subtitle: string
  /** Avatar image URL as the page exposes it, or ''. */
  avatarUrl: string
  /** True when the row is flagged unread (a minor ranking boost). */
  unread: boolean
  /** Instagram's numeric user id, when known — lets a DM be started by id. */
  userId?: string
  /** Epoch ms of the thread's last activity, when the source reports it. */
  lastActivityAt?: number
}

// --- JSON parsers ------------------------------------------------------------
//
// Instagram's own web client fetches its inbox and its search results as JSON
// from its own origin. Reading those same responses *from inside the logged-in
// page* is both far more reliable than scraping a hashed-class React tree and
// strictly less invasive: no extra requests beyond what the page already makes,
// no credentials handled by SyncPaws, nothing stored. These parsers are pure so
// the shapes are pinned by unit tests rather than discovered in production.

/** Narrow an unknown to a plain object, so payload walking stays type-safe. */
function obj(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : {}
}

/** Read a string-ish field (Instagram mixes numbers and strings for ids). */
function str(value: unknown): string {
  if (typeof value === 'string') return value
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  return ''
}

/** Instagram reports timestamps in microseconds; the app works in epoch ms. */
function msFromMicros(value: unknown): number | undefined {
  const raw = typeof value === 'number' ? value : Number(str(value))
  if (!Number.isFinite(raw) || raw <= 0) return undefined
  return Math.round(raw / 1000)
}

/**
 * Rows from `/api/v1/direct_v2/inbox/` — every conversation the user actually
 * has, with the handles and timestamps the rendered inbox never exposes.
 * Group threads keep their title; one-to-one threads are named after the person.
 */
/**
 * One page of the inbox: the rows, plus how to ask for the next older page.
 *
 * The inbox is the one place in this app where "load more" is a real API call
 * rather than a scroll, so it is paged by cursor instead of walked. `cursor` is
 * empty on the last page — which is the signal to stop, and is deliberately
 * driven by `has_older` rather than by the cursor's presence: Instagram leaves a
 * stale cursor on the final page, and following it re-fetches the same threads
 * until something else stops the loop.
 */
export interface InboxPage {
  rows: IgContactRow[]
  /** Cursor for the next older page, or '' when there is nothing older. */
  cursor: string
}

/**
 * Rows from one page of `/api/v1/direct_v2/inbox/`.
 *
 * Same shape as {@link parseInboxPayload} — which is this without the cursor —
 * kept as one implementation so the two cannot disagree about what a thread row
 * is. `limit` bounds the page, not the inbox: the caller passes what it still
 * has room for.
 */
export function parseInboxPage(payload: unknown, limit: number): InboxPage {
  const inbox = obj(obj(payload).inbox)
  const threads = inbox.threads
  if (!Array.isArray(threads)) return { rows: [], cursor: '' }
  const max = Math.max(1, limit)
  const rows: IgContactRow[] = []

  for (const raw of threads) {
    if (rows.length >= max) break
    const thread = obj(raw)
    const threadId = str(thread.thread_id)
    if (!threadId) continue

    const users = Array.isArray(thread.users) ? thread.users.map(obj) : []
    const title = str(thread.thread_title).trim()
    const isGroup = thread.is_group === true || users.length > 1
    const solo = users[0] ?? {}

    const username = isGroup ? '' : str(solo.username)
    const fullName = isGroup ? '' : str(solo.full_name).trim()
    const name = (isGroup ? title : fullName || username || title).trim()
    if (!name) continue

    rows.push({
      threadId,
      username,
      name,
      // Group threads list who's in them; DMs show the handle behind the name,
      // which is what makes "search by username" visibly land on the right row.
      subtitle: isGroup
        ? users
            .map((u) => str(u.username))
            .filter(Boolean)
            .join(', ')
        : username
          ? '@' + username
          : '',
      avatarUrl: isGroup ? '' : str(solo.profile_pic_url),
      // read_state is 1 when the thread has unseen messages.
      unread: str(thread.read_state) === '1',
      userId: isGroup ? undefined : str(solo.pk) || undefined,
      lastActivityAt: msFromMicros(thread.last_activity_at)
    })
  }

  return { rows, cursor: inbox.has_older === true ? str(inbox.oldest_cursor) : '' }
}

/** Rows from `/api/v1/direct_v2/inbox/` — the first page, without the cursor. */
export function parseInboxPayload(payload: unknown, limit: number): IgContactRow[] {
  return parseInboxPage(payload, limit).rows
}

/**
 * Rows from `/web/search/topsearch/` — Instagram's own user search, covering
 * *everyone the user can message*, including friends they have never DM'd (who
 * by definition cannot appear in the inbox). This is the tier that makes
 * "find my friend by their @username" work at all.
 */
export function parseUserSearchPayload(payload: unknown, limit: number): IgContactRow[] {
  const users = obj(payload).users
  if (!Array.isArray(users)) return []
  const max = Math.max(1, limit)
  const rows: IgContactRow[] = []
  const seen = new Set<string>()

  for (const raw of users) {
    if (rows.length >= max) break
    // topsearch nests the person under `.user`; other endpoints return them flat.
    const entry = obj(raw)
    const user = Object.keys(obj(entry.user)).length ? obj(entry.user) : entry
    const username = str(user.username)
    if (!username || seen.has(username.toLowerCase())) continue
    seen.add(username.toLowerCase())

    const fullName = str(user.full_name).trim()
    rows.push({
      threadId: '',
      username,
      name: fullName || username,
      subtitle: '@' + username,
      avatarUrl: str(user.profile_pic_url),
      unread: false,
      userId: str(user.pk) || undefined
    })
  }

  return rows
}

/** Thread id for a set of recipients, from `.../threads/get_by_participants/`. */
export function parseThreadIdPayload(payload: unknown): string {
  const root = obj(payload)
  return str(obj(root.thread).thread_id) || str(root.thread_id)
}

/**
 * Parse messages from `/api/v1/direct_v2/threads/<thread_id>/`.
 * Returns messages in chronological order (oldest -> newest).
 */
export function parseThreadMessagesPayload(
  payload: unknown,
  myUserId?: string
): import('@shared/types').ChatMessage[] {
  const thread = obj(obj(payload).thread)
  const items = Array.isArray(thread.items) ? thread.items.map(obj) : []
  const out: import('@shared/types').ChatMessage[] = []

  const lastSeenAt = obj(thread.last_seen_at)
  let latestOtherSeenTs = 0
  for (const [uid, seenInfo] of Object.entries(lastSeenAt)) {
    if (myUserId && uid === myUserId) continue
    const seenObj = obj(seenInfo)
    const tsRaw = typeof seenObj.timestamp === 'string' ? parseInt(seenObj.timestamp, 10) : typeof seenObj.timestamp === 'number' ? seenObj.timestamp : 0
    // Normalize to milliseconds. If < 20 billion, it's seconds. If > 10 trillion, it's microseconds.
    const ts = tsRaw > 0 && tsRaw < 20000000000 ? tsRaw * 1000 : (tsRaw > 10000000000000 ? Math.round(tsRaw / 1000) : tsRaw)
    if (ts > latestOtherSeenTs) latestOtherSeenTs = ts
  }

  for (const item of items) {
    const itemId = str(item.item_id)
    if (!itemId) continue
    const senderId = str(item.user_id)
    const itemType = str(item.item_type)
    let body = str(item.text)
    let msgType: import('@shared/types').MessageKind = 'text'
    let mediaUrl: string | undefined = undefined
    let audioDuration: string | undefined = undefined
    let audioWaveform: number[] | undefined = undefined

    if (itemType === 'media' || itemType === 'raven_media') {
      msgType = 'image'
      const mediaObj = obj(item.media || item.visual_media)
      const candidates = Array.isArray(obj(mediaObj.image_versions2).candidates)
        ? (obj(mediaObj.image_versions2).candidates as unknown[]).map(obj)
        : []
      if (candidates.length > 0 && str(candidates[0].url)) {
        mediaUrl = str(candidates[0].url)
      }
      if (!body) body = '📷 [Photo]'
    } else if (itemType === 'like') {
      body = '❤️'
      msgType = 'text'
    } else if (itemType === 'voice_media') {
      msgType = 'voice'
      const voiceObj = obj(item.voice_media)
      // The clip itself lives under `voice_media.media.audio`. Reading it is what
      // makes an Instagram voice note *playable* in the popup: without it the
      // bubble could only ever be a waveform with nothing behind it. It is the
      // same kind of signed CDN URL the image branch above already hands over, and
      // it plays the same way — a plain media URL the renderer loads directly.
      const mediaObj = obj(voiceObj.media)
      const audioObj = obj(mediaObj.audio)
      const audioSrc = str(audioObj.audio_src) || str(audioObj.url) || str(mediaObj.audio_src)
      if (audioSrc) mediaUrl = audioSrc

      // Duration sits under `media.audio` in current payloads, but has been seen
      // directly on `voice_media`; either is worth trusting over the fallback.
      const durationMs =
        (typeof voiceObj.duration === 'number' ? voiceObj.duration : undefined) ??
        (typeof audioObj.duration === 'number' ? audioObj.duration : undefined) ??
        18000
      const secs = Math.max(1, Math.round(durationMs / 1000))
      const m = Math.floor(secs / 60)
      const s = secs % 60
      audioDuration = `${m}:${s < 10 ? '0' : ''}${s}`

      // Instagram ships the real recording's amplitude, so the bubble can show the
      // note's actual shape. Normalised by its own peak rather than scaled by a
      // constant: the raw values' range is not documented, and dividing by the
      // peak gives the 0..1 the renderer expects whatever units they arrive in.
      const rawWave = Array.isArray(audioObj.waveform_data)
        ? (audioObj.waveform_data as unknown[]).map(Number).filter((n) => Number.isFinite(n) && n >= 0)
        : []
      const peak = rawWave.length > 0 ? Math.max(...rawWave) : 0
      if (peak > 0) {
        audioWaveform = rawWave.map((n) => Math.min(1, Math.max(0.08, n / peak)))
      }
      if (!body) body = '🎤 [Voice message]'
    } else if (itemType === 'animated_media') {
      msgType = 'sticker'
      if (!body) body = 'GIF'
    } else if (itemType === 'link') {
      body = str(obj(item.link).text) || '[Link]'
    } else if (!body) {
      continue
    }

    // Check for Quoted / Replied-To Message
    let replyTo: import('@shared/types').QuotedMessage | undefined = undefined
    const replyObj = obj(item.reply_message || item.replied_to_message)
    if (Object.keys(replyObj).length > 0) {
      const qText = str(replyObj.text) || (str(replyObj.item_type) === 'media' ? '📷 Photo' : 'Message')
      const qSenderId = str(replyObj.user_id)
      replyTo = {
        id: str(replyObj.item_id) || undefined,
        text: qText,
        senderName: qSenderId && myUserId && qSenderId === myUserId ? 'You' : undefined,
        isOutgoing: Boolean(qSenderId && myUserId && qSenderId === myUserId)
      }
    }

    // Check for Reactions
    const reactions: import('@shared/types').MessageReaction[] = []
    const reactionsObj = obj(item.reactions)
    const likes = Array.isArray(reactionsObj.likes) ? reactionsObj.likes.map(obj) : []
    if (likes.length > 0) {
      const isMine = likes.some((l) => str(l.sender_id) === myUserId)
      reactions.push({ emoji: '❤️', count: likes.length, isMine })
    }

    const isOut = Boolean(myUserId && senderId === myUserId)
    const itemTsMs = msFromMicros(item.timestamp) ?? 0
    const isSeen = isOut && (
      (latestOtherSeenTs > 0 && itemTsMs > 0 && latestOtherSeenTs >= itemTsMs) ||
      (Array.isArray(item.seen_user_ids) && (item.seen_user_ids as unknown[]).some((uid) => str(uid) !== myUserId))
    )
    const msgStatus = isOut ? (isSeen ? 'read' : 'sent') : undefined

    out.push({
      id: itemId,
      text: body,
      isOutgoing: isOut,
      type: msgType,
      timestamp: msFromMicros(item.timestamp),
      senderName: isOut ? 'You' : undefined,
      replyTo,
      audioDuration,
      audioWaveform,
      mediaUrl,
      reactions: reactions.length > 0 ? reactions : undefined,
      status: msgStatus
    })
  }

  // Instagram returns newest-first; reverse to chronological order (oldest first).
  // `order` is stamped after the reverse so it matches the rendered top-to-bottom
  // position, which is what the UI treats as authoritative thread order.
  out.reverse()
  for (let i = 0; i < out.length; i++) out[i].order = i
  return out
}

/**
 * Scrape the loaded Direct **inbox** thread list into rows.
 *
 * This is the fast path: the inbox is already loaded in the background view, so
 * it covers "message someone I've talked to recently" with zero navigation. It
 * only ever sees threads Instagram has rendered, which is exactly why the
 * adapter also falls back to {@link collectPickerResults} for everyone else.
 */
export function collectInboxThreads(doc: Document, limit: number): IgContactRow[] {
  const max = Math.max(1, limit)
  const rows: IgContactRow[] = []
  const seen = new Set<string>()

  // Chrome/label strings that are never a person's name.
  const NON_NAME = new Set<string>([
    'direct',
    'messages',
    'chats',
    'search',
    'requests',
    'primary',
    'general',
    'notes',
    'inbox',
    'hidden requests',
    'message requests',
    'new message',
    'audio call',
    'video call',
    'switch accounts',
    'instagram',
    'your messages',
    'active now'
  ])

  const clean = (s: string): string =>
    (s || '')
      .replace(/['’]s (profile picture|avatar)/gi, '')
      .replace(/profile picture of|profile picture/gi, '')
      .replace(/\s+/g, ' ')
      .trim()

  const add = (
    name: string,
    subtitle: string,
    threadId: string,
    avatarUrl: string,
    unread: boolean
  ): void => {
    const cleanName = clean(name)
    if (!cleanName || cleanName.length < 2) return
    const lower = cleanName.toLowerCase()
    if (NON_NAME.has(lower)) return
    // De-dupe on the thread id when we have one, otherwise on the name.
    const key = threadId ? 't:' + threadId : 'n:' + lower
    if (seen.has(key) || seen.has('n:' + lower)) return
    seen.add(key)
    seen.add('n:' + lower)
    rows.push({
      threadId: threadId || '',
      username: '',
      name: cleanName,
      subtitle: (subtitle || '').trim(),
      avatarUrl: avatarUrl || '',
      unread: !!unread
    })
  }

  const containers = Array.from(
    doc.querySelectorAll(
      'a[href*="/direct/t/"], a[href*="/direct/c/"], div[role="listitem"], div[role="row"], div[role="list"] > div'
    )
  )

  for (const el of containers) {
    if (rows.length >= max) break

    const anchor =
      el.tagName === 'A' ? (el as HTMLAnchorElement) : el.querySelector('a[href*="/direct/"]')
    const href = anchor?.getAttribute('href') || el.getAttribute('href') || ''
    const match = href.match(/\/direct\/(?:t|c)\/([^/?#]+)/)
    const threadId = match ? match[1] : ''

    const img = el.querySelector('img')
    const altName = clean(img?.getAttribute('alt') || '')

    // Read text from explicit spans (works the same in jsdom and Chrome).
    const spanTexts = Array.from(el.querySelectorAll('span'))
      .map((s) => (s.textContent || '').trim())
      .filter(Boolean)

    // Prefer the visible display-name span; the avatar's alt is usually the
    // @handle, which reads worse in the result list. Fall back to alt only when
    // the row has no text (avatar-only rows).
    const name = spanTexts[0] || altName || ''
    const subtitle = spanTexts.find((t) => t !== name && clean(t) !== name) || ''
    const avatarUrl = img?.getAttribute('src') || ''
    const unread = !!el.querySelector(
      'span[aria-label*="unread" i], svg[aria-label*="unread" i], [aria-label*="New message"]'
    )

    if (name) add(name, subtitle, threadId, avatarUrl, unread)
  }

  return rows
}

/**
 * Scrape the **New message ("To:") picker** result rows.
 *
 * This is the important half of the fix: the picker is backed by Instagram's
 * own server-side user search, so it returns *anyone the user can message* —
 * including friends they have never DM'd, who by definition can't be in the
 * inbox. Each row exposes the @username (most reliably via the avatar's alt
 * text) plus, usually, the full name.
 */
export function collectPickerResults(doc: Document, limit: number): IgContactRow[] {
  const max = Math.max(1, limit)
  const rows: IgContactRow[] = []
  const seen = new Set<string>()

  const clean = (s: string): string =>
    (s || '')
      .replace(/['’]s (profile picture|avatar)/gi, '')
      .replace(/profile picture of|profile picture/gi, '')
      .replace(/\s+/g, ' ')
      .trim()

  // A plausible Instagram handle: letters, digits, dot, underscore; no spaces.
  const looksLikeUsername = (s: string): boolean => /^[a-z0-9._]{1,30}$/i.test(s)

  const dialog = doc.querySelector('div[role="dialog"]') || doc.body || doc
  const root: ParentNode = dialog || doc

  // Candidate rows: selectable entries that carry an avatar image. Instagram
  // renders them as role=button (older) or role=option, sometimes wrapped in a
  // <label> around the checkbox.
  const candidates = Array.from(
    root.querySelectorAll('div[role="button"], [role="option"], label')
  )

  for (const el of candidates) {
    if (rows.length >= max) break

    const img = el.querySelector('img')
    if (!img) continue // real result rows always show an avatar

    const spanTexts = Array.from(el.querySelectorAll('span'))
      .map((s) => (s.textContent || '').trim())
      .filter(Boolean)

    // Username, most reliably from the avatar's alt ("<handle>'s profile picture").
    const altHandle = clean(img.getAttribute('alt') || '')
    let username = altHandle && looksLikeUsername(altHandle) ? altHandle : ''
    if (!username) {
      const handleSpan = spanTexts.find((t) => looksLikeUsername(t))
      if (handleSpan) username = handleSpan
    }

    // Full name: the first span that is NOT the username (has a space, or just
    // differs). Fall back to the username so a row always has a display name.
    const fullName =
      spanTexts.find((t) => t.toLowerCase() !== username.toLowerCase() && t.length >= 2) || ''
    const name = fullName || username
    if (!name) continue

    const key = (username || name).toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)

    rows.push({
      threadId: '',
      username,
      name,
      subtitle: username ? '@' + username : '',
      avatarUrl: img.getAttribute('src') || '',
      unread: false
    })
  }

  return rows
}

/**
 * The platform-scoped `chatId` used by `openChat`/`sendClipboardContent`.
 *
 * Three shapes, disambiguated so `navigateToChat` always knows how to open it:
 *  - a real thread id            → opened directly at `/direct/t/<id>/`
 *  - `user:<handle>` (picker)    → opened by driving the new-message flow
 *  - the bare name (last resort) → best-effort thread navigation
 */
export function deriveChatId(row: IgContactRow): string {
  if (row.threadId) return row.threadId
  if (row.username) return 'user:' + row.username
  return row.name
}

/**
 * Merge inbox matches with picker results into one de-duplicated list.
 *
 * Inbox rows win over picker rows for the same person: an existing thread id is
 * the most reliable way to (re)open a conversation, so we keep it and drop the
 * picker duplicate. People only the picker knows about are appended. Order is
 * preserved: inbox first (recency-biased), then newly-discovered picker rows.
 */
export function mergeContactRows(
  inbox: IgContactRow[],
  picker: IgContactRow[]
): IgContactRow[] {
  const merged: IgContactRow[] = []
  const byName = new Set<string>()
  const byUser = new Set<string>()

  // Reuse the shared name normaliser (lowercase, strip diacritics, collapse
  // whitespace) so "José" from the picker de-dupes against "Jose" from the inbox.
  const normName = (s: string): string => normalize(s)

  for (const row of inbox) {
    merged.push(row)
    byName.add(normName(row.name))
    if (row.username) byUser.add(row.username.toLowerCase())
  }

  for (const row of picker) {
    const nameKey = normName(row.name)
    const userKey = row.username.toLowerCase()
    if (byName.has(nameKey)) continue
    if (userKey && byUser.has(userKey)) continue
    merged.push(row)
    byName.add(nameKey)
    if (userKey) byUser.add(userKey)
  }

  return merged
}
