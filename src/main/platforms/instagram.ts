/**
 * Instagram Direct adapter.
 *
 * Instagram exposes a *stable* per-thread URL (`/direct/t/<threadId>/`), so an
 * existing conversation is addressed by that id and reopened by navigation —
 * more robust than name-based reopening.
 *
 * Search is two-tier, which is the whole point of this adapter:
 *   1. Fast path — the user's Direct **inbox**, filtered locally. This instantly
 *      covers "message someone I've talked to recently", and carries each
 *      person's @handle so searching by username works.
 *   2. Fallback — when the inbox yields no *strong* match, Instagram's own
 *      **user search**, which spans everyone the user can message. This is what
 *      lets you find a friend you have never DM'd (who by definition isn't in
 *      the inbox).
 * Results from both tiers are merged and de-duplicated (see `instagram-dom.ts`).
 *
 * Both tiers read the JSON that Instagram's own web client requests, from inside
 * the logged-in page, because its rendered DOM is a hashed-class React tree that
 * exposes neither handles nor thread ids reliably — the display name alone can be
 * something like "几ㄖ卂爪卂几", which no amount of scraping turns into a handle.
 * Nothing here adds requests the page wouldn't make, handles credentials, or
 * stores content; the page's own session does the talking. The DOM picker remains
 * as a fallback for starting a brand-new conversation.
 *
 * A friend found only via user search has no thread yet, so they are addressed by
 * `user:<handle>`; opening resolves (or starts) the thread on demand.
 *
 * All parsing lives in `instagram-dom.ts` as pure, self-contained functions that
 * are unit-tested — so what ships is exactly what's tested. Every DOM selector
 * keys off stable, semantic hooks (roles, hrefs, alt text, aria-labels), never
 * Instagram's hashed class names. Verified against Instagram web as of 2026-08.
 */
import { PLATFORM_META } from '@shared/defaults'
import type { ClipboardImage, SearchResult } from '@shared/types'
import { fuzzyScore } from '@shared/fuzzy'
import { BasePlatformAdapter, type LoginState } from './base-platform'
import {
  collectPickerResults,
  deriveChatId,
  mergeContactRows,
  parseInboxPayload,
  parseThreadIdPayload,
  parseThreadMessagesPayload,
  parseUserSearchPayload,
  type IgContactRow
} from './instagram-dom'

const IG_ORIGIN = 'https://www.instagram.com'
const INBOX_URL = `${IG_ORIGIN}/direct/inbox/`

/**
 * The app id Instagram's own web client sends with its JSON requests. Without it
 * the same endpoints answer 400 — it identifies the caller as the web app, which
 * is precisely what is making the call.
 */
const IG_APP_ID = '936619743392459'

/** The New message ("To:") search box, across Instagram web versions. */
const PICKER_INPUT_SEL = [
  'input[name="queryBox"]',
  'input[name="searchInput"]',
  'div[role="dialog"] input[placeholder="Search..."]',
  'div[role="dialog"] input[aria-label="Search input"]',
  'div[role="dialog"] input[type="text"]',
  'div[role="dialog"] input'
]

/** The pencil/"New message" affordance that opens the picker from the inbox. */
const NEW_MESSAGE_BUTTON_SEL = [
  'svg[aria-label="New message"]',
  'svg[aria-label="New Message"]',
  'a[href="/direct/new/"]',
  'div[role="button"] svg[aria-label="New message"]'
]

/** Close ("X") control inside the new-message dialog. */
const PICKER_CLOSE_SEL = [
  'div[role="dialog"] svg[aria-label="Close"]',
  'div[role="dialog"] [aria-label="Close"]',
  'svg[aria-label="Close"]'
]

/**
 * Inbox score at/above which we DON'T bother asking Instagram's user search: a
 * prefix or exact name/handle hit. Below this the inbox is treated as "no strong
 * answer" and the user-search tier runs.
 */
const STRONG_MATCH = 0.9

/** Floor applied to user-search rows: Instagram already matched them server-side,
 *  so even a low local fuzzy score shouldn't bury a genuine search hit. */
const SEARCH_FLOOR = 0.7

/** How long a fetched inbox stays fresh — long enough to span one search's
 *  keystrokes, short enough that a new message shows up promptly. */
const INBOX_TTL_MS = 12_000

const SEL = {
  composer: [
    'div[role="textbox"][aria-placeholder="Message..."]',
    'div[contenteditable="true"][role="textbox"]',
    'div[aria-label="Message"]',
    'textarea[placeholder="Message..."]',
    'textarea[placeholder]'
  ],
  sendButton: ['div[role="button"][aria-label="Send"]', 'button[type="submit"]'],
  loginForm: ['input[name="username"]', 'form#loginForm', 'a[href^="/accounts/login"]']
} as const

export class InstagramAdapter extends BasePlatformAdapter {
  /**
   * Serialises every flow that *drives* the shared Instagram view (the picker,
   * and open-by-username). There is exactly one background view per platform, so
   * two of these running at once would fight over the same DOM. Chaining them
   * keeps each flow atomic; failures are swallowed so the chain never wedges.
   */
  private viewChain: Promise<unknown> = Promise.resolve()
  /** Monotonic token so only the newest picker query does the expensive work. */
  private pickerSeq = 0
  /** Short-lived inbox snapshot, so a burst of keystrokes costs one request. */
  private inboxCache: { at: number; rows: IgContactRow[] } | null = null
  /** handle → numeric id, learned from search so a DM can be started later. */
  private userIds = new Map<string, string>()
  /**
   * The in-flight thread navigation, if any, plus which thread it is heading to.
   * Lets the reader's warm-up and a concurrent send share one navigation instead
   * of racing two against the same view.
   */
  private activeNav: Promise<void> | null = null
  private activeNavThreadId: string | null = null

  constructor() {
    super(PLATFORM_META.instagram)
  }

  /**
   * The `sessionid` cookie is the definitive signal: Instagram sets it on login
   * and clears it on logout. A read failure means "we don't know yet", not
   * "logged out" — the difference between a patient UI and one that wrongly
   * tells a logged-in user to sign in.
   */
  protected override async readLoginState(): Promise<LoginState> {
    const url = this.surface?.getURL() || ''
    if (url.includes('/accounts/login') || url.includes('/accounts/emailsignup')) return 'out'
    try {
      const cookies = await this.surface?.webContents.session.cookies.get({ name: 'sessionid' })
      if (cookies) return cookies.some((c) => c.value) ? 'in' : 'out'
    } catch {
      // Fall through to the DOM check below.
    }
    return this.run<LoginState>(
      `if (document.cookie.includes('sessionid') || document.cookie.includes('ds_user_id')) return 'in';
       if (pick(${this.q(SEL.loginForm)})) return 'out';
       return 'unknown';`,
      { fallback: 'unknown', degradeOnError: false, label: 'instagram: login state' }
    )
  }

  async isLoggedIn(): Promise<boolean> {
    return (await this.readLoginState()) === 'in'
  }

  // --- search --------------------------------------------------------------

  async search(query: string): Promise<SearchResult[]> {
    const trimmed = query.trim()
    if (!trimmed) return []
    if (!(await this.isLoggedIn())) return []

    // Strip a leading '@' so typing '@nomiherex00' matches the handle
    // 'nomiherex00' correctly — fuzzyScore treats the literal '@' as a
    // character that must appear in the target, which zeroes the score and
    // makes ranking discard the row entirely.
    const q = trimmed.replace(/^@/, '')
    if (!q) return []

    // Tier 1: the user's own conversations, filtered locally (no navigation).
    const inbox = await this.loadInbox(50)
    const inboxScored = inbox
      .map((row) => ({ row, score: this.scoreRow(q, row), fromSearch: false }))
      .filter((x) => x.score > 0)

    let scored = inboxScored

    // Tier 2: no strong hit in the inbox, so ask Instagram who matches. This is
    // the fix for "search a friend I haven't messaged" — they can't be in the
    // inbox — and for finding people by a handle their display name doesn't show.
    const hasStrong = inboxScored.some((x) => x.score >= STRONG_MATCH)
    if (q.length >= 2 && !hasStrong) {
      const found = await this.searchUsers(q, 20)
      if (found.length > 0) {
        const merged = mergeContactRows(
          inboxScored.map((x) => x.row),
          found
        )
        const fromSearch = new Set(found.map((r) => r.username.toLowerCase()))
        scored = merged.map((row) => {
          const local = this.scoreRow(q, row)
          const matched = !row.threadId && fromSearch.has(row.username.toLowerCase())
          // A search-only row was matched server-side: floor its score so a
          // genuine hit surfaces even when the local fuzzy score is weak.
          return { row, score: matched ? Math.max(local, SEARCH_FLOOR) : local, fromSearch: matched }
        })
      }
    }

    return scored.map(({ row, score, fromSearch }) =>
      this.buildResult({
        chatId: deriveChatId(row),
        name: row.name,
        username: row.username || undefined,
        subtitle: row.subtitle || undefined,
        avatarUrl: row.avatarUrl || undefined,
        unread: row.unread,
        lastActivityAt: row.lastActivityAt,
        matchedByPlatform: fromSearch,
        matchScore: score
      })
    )
  }

  /** Best local score for a row across its display name and @handle. */
  private scoreRow(query: string, row: IgContactRow): number {
    const q = query.replace(/^@/, '').toLowerCase()
    const nameLower = row.name.toLowerCase()
    const userLower = row.username.toLowerCase()
    const subLower = row.subtitle.toLowerCase()

    let score = Math.max(
      fuzzyScore(query, row.name),
      row.username ? fuzzyScore(query, row.username) : 0
    )
    if (nameLower.startsWith(q) || (userLower && userLower.startsWith(q))) {
      score = Math.max(score, 0.95)
    } else if (nameLower.includes(q) || (userLower && userLower.includes(q))) {
      score = Math.max(score, 0.88)
    } else if (subLower.includes(q)) {
      score = Math.max(score, 0.6)
    }
    return score
  }

  async getRecentChats(limit: number): Promise<SearchResult[]> {
    if (!(await this.isLoggedIn())) return []
    const rows = await this.loadInbox(limit)
    return rows.slice(0, Math.max(1, limit)).map((row) =>
      this.buildResult({
        chatId: deriveChatId(row),
        name: row.name,
        username: row.username || undefined,
        subtitle: row.subtitle || undefined,
        avatarUrl: row.avatarUrl || undefined,
        unread: row.unread,
        lastActivityAt: row.lastActivityAt,
        matchScore: 1
      })
    )
  }

  // --- reading the account -------------------------------------------------

  /**
   * Ask the page for JSON from Instagram's own API, exactly as its web client
   * does. Returns null on any failure so every caller can degrade quietly.
   */
  private async fetchJson(path: string, label: string): Promise<unknown> {
    if (!(await this.ensureOnInstagram())) return null
    return this.run<unknown>(
      `try {
         const res = await fetch(${this.q(path)}, {
           headers: { 'X-IG-App-ID': ${this.q(IG_APP_ID)}, 'X-Requested-With': 'XMLHttpRequest' },
           credentials: 'include'
         });
         if (!res.ok) return null;
         return await res.json();
       } catch (e) { return null; }`,
      { fallback: null, degradeOnError: false, timeoutMs: 12000, label }
    )
  }

  /** The API is same-origin only, so the view has to be on Instagram first. */
  private async ensureOnInstagram(): Promise<boolean> {
    const surface = this.surface
    if (!surface) return false
    if (surface.getURL().startsWith(IG_ORIGIN)) return true
    try {
      await surface.loadURL(INBOX_URL)
      return true
    } catch {
      return false
    }
  }

  /** The user's conversations, cached briefly so typing doesn't refetch. */
  private async loadInbox(limit: number): Promise<IgContactRow[]> {
    const now = Date.now()
    if (this.inboxCache && now - this.inboxCache.at < INBOX_TTL_MS) {
      return this.inboxCache.rows
    }
    const wanted = Math.min(50, Math.max(20, limit))
    const payload = await this.fetchJson(
      `/api/v1/direct_v2/inbox/?persistentBadging=true&limit=${wanted}&thread_message_limit=1`,
      'instagram: inbox'
    )
    const rows = parseInboxPayload(payload, wanted)
    if (rows.length === 0 && payload === null) {
      // Keep any previous snapshot rather than blanking the popup on a blip.
      return this.inboxCache?.rows ?? []
    }
    for (const row of rows) this.rememberUserId(row)
    this.inboxCache = { at: now, rows }
    return rows
  }

  /** Instagram's own user search — everyone the account can message. */
  private async searchUsers(query: string, limit: number): Promise<IgContactRow[]> {
    const payload = await this.fetchJson(
      `/web/search/topsearch/?context=blended&query=${encodeURIComponent(query)}&rank_token=0.1`,
      'instagram: user search'
    )
    const rows = parseUserSearchPayload(payload, limit)
    for (const row of rows) this.rememberUserId(row)
    // Only fall back to driving the picker when the API told us nothing at all.
    if (rows.length === 0 && payload === null) return this.searchViaPicker(query, limit)
    return rows
  }

  private rememberUserId(row: IgContactRow): void {
    if (row.username && row.userId) this.userIds.set(row.username.toLowerCase(), row.userId)
  }

  /**
   * Fallback user search that drives the New message picker in the page.
   * Serialised on `viewChain` and guarded by `pickerSeq`, so if the user keeps
   * typing, only the latest query pays the navigation cost.
   */
  private searchViaPicker(query: string, limit: number): Promise<IgContactRow[]> {
    const seq = ++this.pickerSeq
    const task = this.viewChain.then(() => this.runPickerSearch(seq, query, limit))
    // Keep the chain alive regardless of this task's outcome.
    this.viewChain = task.then(
      () => undefined,
      () => undefined
    )
    return task
  }

  private async runPickerSearch(seq: number, query: string, limit: number): Promise<IgContactRow[]> {
    if (seq !== this.pickerSeq) return [] // a newer keystroke superseded us
    const surface = this.surface
    if (!surface || !surface.isReady()) return []
    if (!(await this.ensureOnDirect())) return []
    if (seq !== this.pickerSeq) return []

    const opened = await this.openPicker()
    if (!opened) return []

    const typed = await this.fillField({
      selectors: PICKER_INPUT_SEL,
      text: query,
      timeoutMs: 4000,
      label: 'instagram: picker input'
    })
    if (!typed) {
      await this.closePickerAndRestore()
      return []
    }

    const max = Math.max(1, limit)
    const rows = await this.run<IgContactRow[]>(
      `const collect = ${collectPickerResults.toString()};
       // Let Instagram's async user-search settle, then scrape whatever rows it
       // rendered. waitFor returns the array as soon as any result appears.
       const rows = await waitFor(() => { const r = collect(document, ${max}); return r && r.length ? r : null; }, 6000);
       return rows || [];`,
      {
        fallback: [] as IgContactRow[],
        degradeOnError: false,
        timeoutMs: 13000,
        label: 'instagram: picker search'
      }
    )

    await this.closePickerAndRestore()
    return rows
  }

  /** Make sure the view is on the Direct route, where the picker lives. */
  private async ensureOnDirect(): Promise<boolean> {
    const surface = this.surface
    if (!surface) return false
    if (surface.getURL().includes('/direct')) return true
    try {
      await surface.loadURL(INBOX_URL)
      return true
    } catch {
      return false
    }
  }

  /** Open the new-message dialog (a no-op when it's already open). */
  private async openPicker(): Promise<boolean> {
    const already = await this.run<boolean>(`return !!pick(${this.q(PICKER_INPUT_SEL)});`, {
      fallback: false,
      degradeOnError: false,
      label: 'instagram: picker open?'
    })
    if (already) return true
    await this.clickElement(`pick(${this.q(NEW_MESSAGE_BUTTON_SEL)})`, {
      timeoutMs: 4000,
      label: 'instagram: open picker'
    })
    return this.run<boolean>(
      `return !!(await waitFor(() => pick(${this.q(PICKER_INPUT_SEL)}), 5000));`,
      { fallback: false, degradeOnError: false, label: 'instagram: picker ready' }
    )
  }

  /** Dismiss the new-message dialog and leave the view back on the inbox, so the
   *  next background read sees a clean thread list. Best-effort. */
  private async closePickerAndRestore(): Promise<void> {
    const closed = await this.clickElement(`pick(${this.q(PICKER_CLOSE_SEL)})`, {
      timeoutMs: 1500,
      label: 'instagram: close picker'
    })
    if (!closed) await this.pressKey('Escape')
    const surface = this.surface
    if (surface && surface.getURL().includes('/direct/new')) {
      try {
        await surface.loadURL(INBOX_URL)
      } catch {
        /* best-effort restore */
      }
    }
  }

  // --- opening / sending ---------------------------------------------------

  protected async navigateToChat(chatId: string): Promise<void> {
    if (chatId.startsWith('http')) {
      await this.surface?.loadURL(chatId)
    } else if (chatId.startsWith('user:')) {
      // No thread id yet: resolve one for this person, or start the DM.
      await this.openDmByUsername(chatId.slice('user:'.length))
    } else if (chatId.includes('/direct/')) {
      await this.surface?.loadURL(`${IG_ORIGIN}${chatId.startsWith('/') ? '' : '/'}${chatId}`)
    } else {
      await this.openThread(chatId)
    }
  }

  /** Navigate to a thread and wait for its composer to exist. */
  private async openThread(threadId: string): Promise<void> {
    const surface = this.surface
    if (!surface) throw new Error('Instagram view unavailable')
    const cleanId = encodeURIComponent(threadId.replace(/^\/direct\/t\//, '').replace(/\/$/, ''))

    if (surface.getURL().includes(`/direct/t/${cleanId}`)) {
      // Already on this thread
      return
    }

    // Collapse concurrent opens of the same thread. The reader's warm-up and a
    // send firing at the same moment would otherwise navigate twice over each
    // other, and the second navigation is exactly what the user feels as send lag.
    if (this.activeNav && this.activeNavThreadId === cleanId) {
      await this.activeNav
      return
    }
    this.activeNavThreadId = cleanId
    const nav = this.runOpenThread(cleanId)
    this.activeNav = nav
    try {
      await nav
    } finally {
      if (this.activeNav === nav) {
        this.activeNav = null
        this.activeNavThreadId = null
      }
    }
  }

  private async runOpenThread(cleanId: string): Promise<void> {
    const surface = this.surface
    if (!surface) throw new Error('Instagram view unavailable')
    const url = `${IG_ORIGIN}/direct/t/${cleanId}/`
    const currentUrl = surface.getURL()

    if (currentUrl.startsWith(IG_ORIGIN)) {
      // In-page SPA navigation (instant - skips heavy 5s page reloads)
      const switched = await this.run<boolean>(
        // `return` is mandatory: run() wraps the body in an async IIFE, so a bare
        // expression statement is evaluated and discarded, resolving to undefined.
        // Without it this always reported "not switched" and every thread open paid
        // for a full page reload.
        `return (() => {
           const link = document.querySelector('a[href*="/direct/t/${cleanId}"]');
           if (link) { link.click(); return true; }
           // Nudge Instagram's router, but don't claim success: a synthetic popstate
           // may not move a React router at all, and claiming it did would cost a
           // 2.5s composer wait before falling back. Clicking a real link is the
           // only navigation we can vouch for.
           window.history.pushState(null, '', ${this.q('/direct/t/' + cleanId + '/')});
           window.dispatchEvent(new PopStateEvent('popstate'));
           return false;
         })()`,
        { fallback: false, degradeOnError: false, label: 'instagram: in-page switch' }
      )
      if (switched) {
        const composerReady = await this.run<boolean>(
          `return !!(await waitFor(() => pick(${this.q(SEL.composer)}), 2500));`,
          { fallback: false, degradeOnError: false, timeoutMs: 3000, label: 'instagram: wait composer fast' }
        )
        if (composerReady) return
      }
    }

    // Fallback to loadURL only if not on Instagram or SPA transition did not mount composer
    await surface.loadURL(url)
    const ready = await this.run<boolean>(
      `return !!(await waitFor(() => pick(${this.q(SEL.composer)}), 8000));`,
      { fallback: false, degradeOnError: false, timeoutMs: 10000, label: 'instagram: open thread' }
    )
    if (!ready) throw new Error('Instagram: the conversation did not open')
  }

  /**
   * Open (or start) a DM with a bare @username. Instagram answers "which thread
   * do I have with this person?" directly, so the reliable path is: look up the
   * user id, ask for the thread, navigate to it. Only a genuinely new
   * conversation needs the picker, which is driven as a fallback.
   */
  private openDmByUsername(username: string): Promise<void> {
    const task = this.viewChain.then(() => this.runOpenDm(username))
    this.viewChain = task.then(
      () => undefined,
      () => undefined
    )
    return task
  }

  private async runOpenDm(username: string): Promise<void> {
    const handle = username.trim().replace(/^@/, '')
    if (!handle) throw new Error('Instagram: no username to open')

    const userId = await this.resolveUserId(handle)
    if (userId) {
      const payload = await this.fetchJson(
        `/api/v1/direct_v2/threads/get_by_participants/?recipient_users=${encodeURIComponent(`[${userId}]`)}`,
        'instagram: resolve thread'
      )
      const threadId = parseThreadIdPayload(payload)
      if (threadId) {
        await this.openThread(threadId)
        return
      }
    }

    // Never messaged before: drive Instagram's own new-message flow to start it.
    if (!(await this.startDmViaPicker(handle))) {
      throw new Error(`Instagram: could not open a conversation with @${handle}`)
    }
  }

  /** The numeric id for a handle, from the cache or a fresh user search. */
  private async resolveUserId(handle: string): Promise<string | null> {
    const known = this.userIds.get(handle.toLowerCase())
    if (known) return known
    const rows = await this.searchUsers(handle, 8)
    const exact = rows.find((r) => r.username.toLowerCase() === handle.toLowerCase())
    return exact?.userId ?? null
  }

  /** Pick the person in the New message dialog and confirm, landing on a thread. */
  private async startDmViaPicker(handle: string): Promise<boolean> {
    if (!(await this.ensureOnDirect())) return false
    if (!(await this.openPicker())) return false
    if (
      !(await this.fillField({
        selectors: PICKER_INPUT_SEL,
        text: handle,
        timeoutMs: 4000,
        label: 'instagram: picker input'
      }))
    ) {
      return false
    }

    // Choose the row for this exact handle; Instagram ranks the best match first,
    // so the first avatar row is a safe fallback.
    const rowExpr = `(() => {
      const target = ${this.q(handle.toLowerCase())};
      const dialog = document.querySelector('div[role="dialog"]') || document;
      const cands = Array.from(dialog.querySelectorAll('div[role="button"], [role="option"], label'));
      const handleOf = (s) => { const m = (s || '').match(/^\\s*@?([a-z0-9._]+)/i); return m ? m[1].toLowerCase() : ''; };
      for (const el of cands) {
        const img = el.querySelector('img');
        if (!img) continue;
        const alt = handleOf(img.getAttribute('alt') || '');
        const spans = Array.from(el.querySelectorAll('span'))
          .map((s) => (s.textContent || '').trim().replace(/^@/, '').toLowerCase());
        if (alt === target || spans.indexOf(target) !== -1) return el;
      }
      for (const el of cands) { if (el.querySelector('img')) return el; }
      return null;
    })()`
    if (!(await this.clickElement(rowExpr, { timeoutMs: 6000, label: 'instagram: pick user' }))) {
      return false
    }

    // Confirm the selection: the picker uses a "Chat"/"Next" primary button.
    const primaryExpr = `(() => {
      const dialog = document.querySelector('div[role="dialog"]') || document;
      const labels = ['chat', 'next', 'send message', 'done'];
      for (const b of Array.from(dialog.querySelectorAll('button, div[role="button"]'))) {
        const t = (b.textContent || '').trim().toLowerCase();
        if (labels.indexOf(t) !== -1 && b.getAttribute('aria-disabled') !== 'true' && !b.disabled) return b;
      }
      return null;
    })()`
    await this.clickElement(primaryExpr, { timeoutMs: 3000, label: 'instagram: confirm pick' })
    await this.settle(600)
    // Some versions need a second press ("Next" then "Chat").
    await this.clickElement(primaryExpr, { timeoutMs: 1500, label: 'instagram: confirm pick' })

    return this.run<boolean>(
      `await waitFor(() => (window.location.href.indexOf('/direct/t/') !== -1 ? true : null), 8000);
       if (window.location.href.indexOf('/direct/t/') === -1) return false;
       return !!(await waitFor(() => pick(${this.q(SEL.composer)}), 8000));`,
      { fallback: false, degradeOnError: false, timeoutMs: 20000, label: 'instagram: dm started' }
    )
  }

  async sendClipboardContent(chatId: string, image?: ClipboardImage): Promise<void> {
    return this.withSendPriority(async () => {
      await this.navigateToChat(chatId)
      const ok = await this.pasteImageAndSend({
        composer: SEL.composer,
        image,
        sendSelector: SEL.sendButton.join(','),
        settleMs: 1400,
        label: 'instagram'
      })
      if (!ok) throw new Error('Instagram: could not send the image')
    })
  }

  async sendText(chatId: string, text: string): Promise<void> {
    // withSendPriority holds the page for the whole flow, so the mini-chat's poll
    // stands down instead of queueing a script in front of each of these steps.
    return this.withSendPriority(async () => {
      // navigateToChat handles all three chatId shapes — including starting a DM
      // with a `user:<handle>` friend we've never messaged — so a text to anyone
      // found via search lands in the background, no window revealed.
      await this.navigateToChat(chatId)
      const ok = await this.typeTextAndSend({
        composer: SEL.composer, // Instagram's composer also submits on Enter
        text,
        sendSelector: SEL.sendButton.join(','),
        settleMs: 40,
        label: 'instagram'
      })
      if (!ok) throw new Error('Instagram: could not send the message')
    })
  }

  async sendVoiceNote(chatId: string, audioDataUrl: string, duration?: string): Promise<void> {
    return this.withSendPriority(() => this.runSendVoiceNote(chatId, audioDataUrl, duration))
  }

  private async runSendVoiceNote(chatId: string, audioDataUrl: string, durationStr?: string): Promise<void> {
    await this.navigateToChat(chatId)

    this.log.info(`instagram: voice note sending initiated for chat ${chatId}`)

    // 1. Check for Instagram's native voice clip / microphone button
    const micSelector = 'pick(["div[role=\'button\'] svg[aria-label*=\'Voice\' i]", "svg[aria-label*=\'Voice\' i]", "svg[aria-label*=\'Audio\' i]", "button[aria-label*=\'Voice\' i]", "button[aria-label*=\'Audio\' i]"])'

    const hasMic = await this.run<boolean>(
      `return !!${micSelector};`,
      { fallback: false, degradeOnError: false, label: 'instagram-vn: check mic' }
    )

    if (hasMic) {
      const streamRes = await this.run<{ ok: boolean; duration: number }>(
        `try {
           window.__sp_audioCtx = window.__sp_audioCtx || new (window.AudioContext || window.webkitAudioContext)();
           if (window.__sp_audioCtx.state === 'suspended') {
             await window.__sp_audioCtx.resume();
           }

           const dataUrl = ${this.q(audioDataUrl)};
           const comma = dataUrl.indexOf(',');
           const binary = atob(dataUrl.slice(comma + 1));
           const bytes = new Uint8Array(binary.length);
           for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);

           const audioBuffer = await window.__sp_audioCtx.decodeAudioData(bytes.buffer.slice(0));
           window.__sp_audioBuffer = audioBuffer;

           const dest = window.__sp_audioCtx.createMediaStreamDestination();
           window.__sp_voiceDest = dest;
           window.__sp_voiceStream = dest.stream;

           if (!window.__sp_gum_hooked) {
             window.__sp_gum_hooked = true;
             const origGUM = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
             navigator.mediaDevices.getUserMedia = async function(constraints) {
               if (constraints && constraints.audio && window.__sp_voiceStream) {
                 return window.__sp_voiceStream;
               }
               return origGUM(constraints);
             };
           }
           return { ok: true, duration: audioBuffer.duration };
         } catch (err) {
           console.error('Audio stream setup error', err);
           return { ok: false, duration: 0 };
         }`,
        { fallback: { ok: false, duration: 0 }, degradeOnError: false, label: 'ig-vn: setup audio stream' }
      )

      if (streamRes.ok) {
        const clicked = await this.clickElement(micSelector, { timeoutMs: 3000, label: 'ig-vn: click mic' })
        if (clicked) {
          await this.run(
            `try {
               if (window.__sp_audioCtx && window.__sp_audioBuffer && window.__sp_voiceDest) {
                 if (window.__sp_audioCtx.state === 'suspended') {
                   await window.__sp_audioCtx.resume();
                 }
                 if (window.__sp_currentSource) {
                   try { window.__sp_currentSource.stop(); } catch {}
                 }
                 const source = window.__sp_audioCtx.createBufferSource();
                 source.buffer = window.__sp_audioBuffer;
                 source.connect(window.__sp_voiceDest);
                 window.__sp_currentSource = source;
                 source.start(0);
                 return true;
               }
               return false;
             } catch (e) {
               console.error('AudioBuffer playback error', e);
               return false;
             }`,
            { fallback: false, degradeOnError: false, label: 'ig-vn: play stream' }
          )

          let parsedSec = 0
          if (durationStr) {
            const parts = durationStr.split(':').map((p) => parseInt(p, 10))
            if (parts.length === 2 && !isNaN(parts[0]) && !isNaN(parts[1])) {
              parsedSec = parts[0] * 60 + parts[1]
            }
          }
          const durationSec = streamRes.duration > 0 ? streamRes.duration : (parsedSec > 0 ? parsedSec : 3)
          const waitMs = Math.min(Math.max(Math.round(durationSec * 1000), 1200), 120000)
          await this.settle(waitMs + 450)

          const sendSelector = 'pick(["div[role=\'button\'][aria-label*=\'Send\' i]", "svg[aria-label*=\'Send\' i]", "button[type=\'submit\']", "button[aria-label*=\'Send\' i]"])'
          const sent = await this.clickElement(sendSelector, { timeoutMs: 3000, label: 'ig-vn: click send' })
          if (!sent) {
            await this.pressKey('Enter')
          }
          await this.settle(500)
          this.log.info('instagram: native voice note sent via PTT stream')
          return
        }
      }
    }

    // 2. High-reliability fallback: inject audio file directly via paste & drop
    this.log.info('instagram: sending voice note via audio file attachment fallback')
    const ok = await this.pasteAudioAndSend({
      composer: SEL.composer,
      audioDataUrl,
      sendSelector: SEL.sendButton.join(','),
      settleMs: 1200,
      label: 'instagram'
    })

    if (!ok) {
      throw new Error('Instagram: could not transmit the voice note')
    }
  }

  /**
   * Best-effort, non-blocking: get the view onto `threadId` before a send needs
   * it. Deliberately not awaited — the read must stay fast — and deliberately not
   * memoised: openThread's URL check is a free early-out, so calling this on every
   * poll self-corrects if something (a picker search, the user) navigates away.
   */
  private warmThread(threadId: string): void {
    void this.openThread(threadId).catch(() => {
      /* a failed warm-up costs nothing: the next send navigates itself */
    })
  }

  /** Read current user's numeric id from cookie. */
  private async getMyUserId(): Promise<string | undefined> {
    try {
      const cookies = await this.surface?.webContents.session.cookies.get({ name: 'ds_user_id' })
      if (cookies && cookies[0]?.value) return cookies[0].value
    } catch {
      /* ignore */
    }
    return undefined
  }

  /** Fetch recent messages from an Instagram thread. */
  override async getChatMessages(chatId: string, limit = 35): Promise<import('@shared/types').ChatMessage[]> {
    if (!(await this.isLoggedIn())) return []

    // A send owns the page while it runs; the poll waits rather than interleaving
    // scripts with it. The controller falls back to its cache if we return nothing,
    // so the popup keeps showing exactly what it already had.
    await this.waitForSendIdle(3000)
    if (this.isSending()) return []

    try {
      let threadId = chatId.replace(/^\/direct\/t\//, '').replace(/\/$/, '')
      if (chatId.startsWith('user:')) {
        const handle = chatId.slice('user:'.length)
        const uid = await this.resolveUserId(handle)
        if (uid) {
          const payload = await this.fetchJson(
            `/api/v1/direct_v2/threads/get_by_participants/?recipient_users=${encodeURIComponent(`[${uid}]`)}`,
            'instagram: resolve thread for messages'
          )
          const resolved = parseThreadIdPayload(payload)
          if (resolved) threadId = resolved
        }
      }

      if (threadId && !threadId.startsWith('user:')) {
        const payload = await this.fetchJson(
          `/api/v1/direct_v2/threads/${encodeURIComponent(threadId)}/?limit=${Math.max(1, limit)}`,
          'instagram: getChatMessages api'
        )
        if (payload) {
          const myId = await this.getMyUserId()
          const msgs = parseThreadMessagesPayload(payload, myId)
          if (msgs.length > 0) {
            // Park the background view on the thread the popup is showing, so a send
            // doesn't have to navigate first. WhatsApp's reader already does this
            // (see whatsapp.ts) — which is why its sends take a second and
            // Instagram's took four or five. Instagram's private-API read works from
            // any URL, so the view happily sat on the inbox and every single send
            // paid for a full thread open before it could type a character.
            // Skipped mid-send: openThread would then be racing the send's own.
            if (!this.isSending()) this.warmThread(threadId)
            // Check typing status. Skipped while a send is in flight — a cosmetic
            // indicator is never worth a round trip the user is waiting behind.
            const isTypingNow = this.isSending()
              ? false
              : await this.run<boolean>(
                  // `return` is mandatory — see the note in openThread. Without it this
                  // resolved to undefined, so the typing indicator never once appeared.
                  `return (() => {
                     const h = document.querySelector('header, div[role="navigation"]');
                     const hText = (h ? h.textContent : '') || '';
                     return hText.toLowerCase().includes('typing') || !!document.querySelector('div[aria-label*="typing" i]');
                   })()`,
                  { fallback: false, degradeOnError: false }
                )
            return msgs.map((m) => ({ ...m, isTyping: isTypingNow }))
          }
        }
      }

      // Fallback: If API did not return, navigate if needed and scrape
      if (surfaceUrlMatches(this.surface?.getURL(), chatId)) {
        return await this.run<import('@shared/types').ChatMessage[]>(
          // `return` is mandatory — see the note in openThread. Without it this whole
          // fallback resolved to undefined, so when the private API was unavailable the
          // thread rendered empty rather than falling back to the scraped DOM.
          `return (() => {
             const rows = Array.from(document.querySelectorAll('div[role="listitem"], div[role="row"], div[role="gridcell"], div.x1n2onr6 div[dir="auto"]'));
             const out = [];
             // How many times each content signature has been seen in this pass — the
             // id suffix, so two identical consecutive messages stay distinct without
             // the id depending on absolute position.
             const occurrences = new Map();
             const isTypingNow = (() => {
               const h = document.querySelector('header, div[role="navigation"]');
               const hText = (h ? h.textContent : '') || '';
               return hText.toLowerCase().includes('typing') || !!document.querySelector('div[aria-label*="typing" i]');
             })();

             for (const r of rows.slice(-${Math.max(1, limit * 2)})) {
               const textEl = r.querySelector('span[dir="auto"], div[dir="auto"]') || r;
               const rawText = (textEl ? textEl.textContent : '').trim();
               if (!rawText || rawText.length > 500) continue;
               if (rawText.toLowerCase() === 'seen' || rawText.toLowerCase().startsWith('seen ')) continue;

               const isOut = r.classList.contains('x1lliihq') || !!r.closest('div[style*="justify-content: flex-end"], div[style*="align-items: flex-end"]') || r.style.textAlign === 'right';

               // Only ever report a time Instagram actually rendered. A synthesised one
               // recomputed on every poll would tick upward in the UI forever.
               let timeString = '';
               let timestamp = undefined;
               const timeEl = r.querySelector('time[datetime]');
               if (timeEl) {
                 const parsed = Date.parse(timeEl.getAttribute('datetime') || '');
                 if (!isNaN(parsed)) timestamp = parsed;
                 const tt = (timeEl.textContent || '').trim();
                 if (/^\\d{1,2}:\\d{2}(?:\\s*[AP]M)?$/i.test(tt)) timeString = tt;
               }

               // Stable identity: a Date.now() suffix minted a fresh React key on every
               // poll, remounting the whole thread ~50x a minute. The occurrence suffix
               // (rather than the absolute position this used to use) keeps two identical
               // consecutive messages distinct while leaving every id unchanged when the
               // scrape window shifts — a positional suffix rewrote every key the moment
               // a new message arrived, remounting the thread and making bubbles jump.
               const contentKey = rawText + '_' + (isOut ? 'out' : 'in');
               const nth = (occurrences.get(contentKey) || 0) + 1;
               occurrences.set(contentKey, nth);
               const idSeed = contentKey + '_' + nth;
               out.push({
                 id: 'ig-dom-' + idSeed.replace(/[^a-zA-Z0-9]+/g, '-').slice(0, 120),
                 text: rawText,
                 isOutgoing: isOut,
                 type: 'text',
                 timeString: timeString || undefined,
                 timestamp: timestamp,
                 order: out.length,
                 status: isOut ? 'read' : undefined,
                 isTyping: isTypingNow
               });
             }
             return out.slice(-${Math.max(1, limit)});
           })()`,
          { fallback: [], degradeOnError: false, label: 'instagram: dom scrape getChatMessages' }
        )
      }
      return []
    } catch {
      return []
    }
  }

  override async sendTyping(_chatId: string, isTyping: boolean): Promise<void> {
    if (!isTyping) return
    await this.run<void>(
      `const c = pick(${this.q(SEL.composer)});
       if (c) {
         c.dispatchEvent(new InputEvent('input', { bubbles: true, cancelable: true }));
       }`,
      { fallback: undefined, degradeOnError: false, label: 'instagram: send typing' }
    )
  }

  override dispose(): void {
    this.inboxCache = null
    this.userIds.clear()
    this.activeNav = null
    this.activeNavThreadId = null
    super.dispose()
  }
}

function surfaceUrlMatches(url: string | undefined, chatId: string): boolean {
  if (!url) return false
  if (chatId.includes('/direct/t/')) {
    const id = chatId.replace(/^\/direct\/t\//, '').replace(/\/$/, '')
    return url.includes(id)
  }
  return url.includes('/direct/t/')
}
