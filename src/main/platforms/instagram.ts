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
import type { MessageActionResult } from '@shared/ipc-channels'
import type { ChatMessage, ClipboardImage, OutgoingMedia, SearchResult } from '@shared/types'
import { fuzzyScore } from '@shared/fuzzy'
import {
  ALL_CONTACTS_MAX,
  ALL_CONTACTS_TIMEOUT_MS,
  BasePlatformAdapter,
  type AllContactsOptions,
  type LoginState
} from './base-platform'
import {
  collectPickerResults,
  deriveChatId,
  mergeContactRows,
  parseInboxPage,
  parseInboxPayload,
  parseThreadIdPayload,
  parseThreadMessagesPayload,
  parseUserSearchPayload,
  type IgContactRow,
  type InboxPage
} from './instagram-dom'

const IG_ORIGIN = 'https://www.instagram.com'
const INBOX_URL = `${IG_ORIGIN}/direct/inbox/`

/**
 * Threads per inbox request. Instagram's own client asks for 20-ish; asking for
 * more is not faster, it is the same list served in bigger chunks.
 */
const INBOX_PAGE_SIZE = 50

/**
 * Consecutive inbox pages that added nothing before the walk gives up.
 *
 * Belt to the cursor's braces: `has_older: false` is the real end signal, but a
 * cursor that stops advancing without saying so would otherwise re-read one page
 * until the time budget ran out.
 */
const INBOX_IDLE_PAGES = 2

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

/**
 * The voice-clip control in Instagram's DM composer, and the button that
 * transmits what it recorded.
 *
 * Held as expressions rather than added to {@link SEL} because the voice-note
 * flow needs the *element* — measured, pressed, held for the length of the clip,
 * then released — where every other use of a selector list wants a click.
 */
const VOICE_BUTTON =
  'pick(["div[role=\'button\'] svg[aria-label*=\'Voice\' i]", "svg[aria-label*=\'Voice\' i]", "svg[aria-label*=\'Audio\' i]", "button[aria-label*=\'Voice\' i]", "button[aria-label*=\'Audio\' i]"])'

const VOICE_SEND =
  'pick(["div[role=\'button\'][aria-label*=\'Send\' i]", "svg[aria-label*=\'Send\' i]", "button[type=\'submit\']", "button[aria-label*=\'Send\' i]"])'

/**
 * Peak sample amplitude below which a recording counts as silence — 0.1% of full
 * scale. Far below anything a working microphone produces, far above the noise
 * floor of an empty buffer; it catches a recorder that received no audio at all
 * rather than judging how loudly someone spoke. Mirrors WhatsApp's threshold.
 */
const SILENT_PEAK = 0.001

/**
 * Markup that exists only once Instagram has taken an attachment into the DM
 * composer — its remove control, and the thumbnail it renders.
 *
 * The `blob:` source is the strongest of the three and worth explaining: an
 * attachment is a `File` built in the page, so its thumbnail is a local object
 * URL. Every other image in a DM thread is served from Instagram's CDN over
 * https, which is what makes "a blob image somewhere on the page" proof that
 * something local is staged and not yet sent.
 */
const MEDIA_PREVIEW = [
  '[aria-label*="Remove attachment" i]',
  'div[aria-label*="Remove" i]',
  'img[src^="blob:"]',
  'video[src^="blob:"]'
] as const

/**
 * The per-message options control Instagram reveals when a DM bubble is hovered,
 * and the menu it opens.
 *
 * Kept apart from {@link SEL} because these are only ever used from inside the
 * thread, scoped to one bubble — a bare `aria-label="More"` also matches chrome
 * elsewhere on the page, and the delete flow's whole safety argument rests on
 * never searching wider than the message it was asked about.
 */
const IG_BUBBLE_MORE = [
  'div[role="button"][aria-label="More" i]',
  'div[role="button"][aria-label*="More options" i]',
  'button[aria-label*="More" i]',
  'div[role="button"][aria-label*="Options" i]',
  'svg[aria-label*="More" i]'
] as const

/** Everything a modal or popover in Instagram offers as a pressable row. */
const IG_POPOVER_ROW = 'div[role="menu"] div[role="button"], div[role="menu"] button, [role="menuitem"], div[role="dialog"] div[role="button"], div[role="dialog"] button'

/**
 * The words that mean "take this message back", matched against a popover row's
 * whole text rather than by position: Instagram's menu is ordered by whether the
 * message is yours, and a positional press would land on *Copy* the moment that
 * ordering changed.
 */
const IG_DELETE_WORDS = ['unsend', 'unsend message', 'delete', 'delete message'] as const

/**
 * Why nothing happened, phrased for the person who asked.
 *
 * Two different truths behind one missing menu row: for your own message this is
 * Instagram not offering the option (a build change, or a menu that never opened),
 * for someone else's it is Instagram never having had it.
 */
const NO_OPTION_ERROR = {
  outgoing: 'Instagram did not offer to unsend that message.',
  incoming: 'Instagram does not let you delete a message someone else sent.'
} as const

/**
 * Instagram DM rows → addressable entries, as in-page source.
 *
 * Shared verbatim between the scrape and the delete locator, because an id is
 * only worth anything if it can be resolved back to the row it came from.
 *
 * The id is content-derived, which is what Instagram leaves us: its rendered
 * thread carries no per-message identifier, and its hashed React classes are not
 * something to key off. So identity is `text + direction + ordinal-among-equal`,
 * and the ordinal is counted over **every** row in the thread rather than over
 * the window a given caller asked for. Counting inside the window made a row's id
 * depend on how many rows happened to sit in front of it: one new message pushed
 * the window's start forward, dropped an earlier row, and rewrote the ids of
 * identical messages still on screen — every React key in the thread churning for
 * messages that had not changed.
 *
 * Returns entries holding the row *element*, so a caller can act on the row it
 * found; only the serialisable fields are ever handed back across the bridge.
 *
 * Exported so it can be executed against a real DOM in tests — it is a pure
 * string with no Electron dependency, and it decides what every Instagram message
 * id the user ever sees actually means.
 */
export const IG_ROW_SCAN = `() => {
  const rows = Array.from(document.querySelectorAll('div[role="listitem"], div[role="row"], div[role="gridcell"], div.x1n2onr6 div[dir="auto"]'));
  const occurrences = new Map();
  const entries = [];
  for (const r of rows) {
    const textEl = r.querySelector('span[dir="auto"], div[dir="auto"]') || r;
    const rawText = (textEl ? textEl.textContent : '').trim();
    if (!rawText || rawText.length > 500) continue;
    const lower = rawText.toLowerCase();
    if (lower === 'seen' || lower.startsWith('seen ')) continue;
    const isOut = r.classList.contains('x1lliihq') || !!r.closest('div[style*="justify-content: flex-end"], div[style*="align-items: flex-end"]') || r.style.textAlign === 'right';
    const contentKey = rawText + '_' + (isOut ? 'out' : 'in');
    const nth = (occurrences.get(contentKey) || 0) + 1;
    occurrences.set(contentKey, nth);
    entries.push({
      el: r,
      text: rawText,
      isOut: isOut,
      id: 'ig-dom-' + (contentKey + '_' + nth).replace(/[^a-zA-Z0-9]+/g, '-').slice(0, 120)
    });
  }
  return entries;
}`

/**
 * One Instagram delete, as a single in-page script.
 *
 * Module-level and exported so it can be executed against a real DOM in tests,
 * the same way `IG_ROW_SCAN` is: it is the string that actually ships, and what
 * it refuses to do is as much a part of the contract as what it does.
 *
 * The whole action is one script on purpose. Splitting it across host round trips
 * would open a window in which a new message or a scroll shifts the thread
 * between "found that row" and "pressed its menu" — and every coordinate in here
 * is measured from a row found moments earlier, so in that window the press lands
 * on whatever moved into its place.
 *
 * Two ways in, matching the two kinds of id the popup can hold:
 *  - `messageId` set: an `ig-dom-…` id, recomputed by the shared scan and matched
 *    exactly. This is the strong path — the id *is* the row's content, so a match
 *    cannot be stale.
 *  - `messageId` empty: an id from Instagram's own API, which the rendered thread
 *    carries nowhere. The row is matched on `text` + `isOutgoing`, counting
 *    `fromEnd` back from the newest so one of two identical messages still
 *    resolves to the right one of the two.
 *
 * Nothing happens without a row. Nothing is reported as done until the thread no
 * longer holds that message.
 */
export function igDeleteScript(opts: {
  /** `ig-dom-…` id to match exactly, or `''` to match on content instead. */
  messageId: string
  text: string
  isOutgoing: boolean
  /** How many messages *newer* than this one carry the same text and direction. */
  fromEnd: number
}): string {
  const noOption = (isOut: boolean): string =>
    JSON.stringify(isOut ? NO_OPTION_ERROR.outgoing : NO_OPTION_ERROR.incoming)
  return `const scanRows = ${IG_ROW_SCAN};
       const wantId = ${JSON.stringify(opts.messageId)};
       const wantText = ${JSON.stringify(opts.text)};
       const wantOut = ${JSON.stringify(opts.isOutgoing)};
       const fromEnd = ${JSON.stringify(opts.fromEnd)};

       const entries = scanRows();
       const target = (() => {
         if (wantId) {
           for (const e of entries) if (e.id === wantId) return e;
           return null;
         }
         const matches = entries.filter((e) => e.text === wantText && e.isOut === wantOut);
         const idx = matches.length - 1 - fromEnd;
         return idx >= 0 && idx < matches.length ? matches[idx] : null;
       })();
       if (!target) {
         return { ok: false, error: 'That message is not on screen in Instagram right now.' };
       }

       const row = target.el;
       const sameSig = (e) => e.text === target.text && e.isOut === target.isOut;
       const countOf = (list) => list.filter(sameSig).length;
       const before = countOf(entries);

       const fire = (el, type, pt) => {
         try {
           const Ctor = type.indexOf('pointer') === 0 && window.PointerEvent ? window.PointerEvent : MouseEvent;
           el.dispatchEvent(new Ctor(type, {
             bubbles: true, cancelable: true, view: window, composed: true,
             clientX: pt.x, clientY: pt.y, button: 0,
             buttons: (type === 'mousedown' || type === 'pointerdown') ? 1 : 0
           }));
         } catch (e) {}
       };
       const at = (el) => centerOf(el) || { x: 0, y: 0 };
       const hover = (el) => { const p = at(el); for (const t of ['pointerover', 'pointerenter', 'mouseover', 'mouseenter', 'mousemove']) fire(el, t, p); };
       const press = (el) => { const p = at(el); for (const t of ['pointerover', 'mouseover', 'pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click']) fire(el, t, p); };

       const r0 = row.getBoundingClientRect();
       const stillThere = () => row.isConnected && Math.abs(row.getBoundingClientRect().top - r0.top) < 2;

       // Instagram only reveals a bubble's options button while it is hovered.
       hover(row);
       const MORE = ${JSON.stringify(IG_BUBBLE_MORE)};
       let more = null;
       let node = row;
       for (let i = 0; i < 6 && node && node !== document.body; i++) {
         // Never search a subtree holding more than one known message: that is the
         // whole difference between this message's options button and the one
         // belonging to the message above it.
         if (entries.filter((e) => node === e.el || node.contains(e.el)).length > 1) break;
         const btn = pick(MORE, node);
         if (btn && visible(btn)) { more = btn; break; }
         node = node.parentElement;
       }
       if (!more) return { ok: false, error: ${noOption(opts.isOutgoing)} };
       if (!stillThere()) {
         return { ok: false, error: 'The conversation moved while SyncPaws was reaching for this message, so it stopped.' };
       }

       press(more);

       const norm = (s) => (s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
       const WORDS = ${JSON.stringify(IG_DELETE_WORDS)};
       const ROWS = ${JSON.stringify(IG_POPOVER_ROW)};
       const menuItem = () => {
         for (const el of $$(ROWS)) {
           if (!visible(el)) continue;
           if (WORDS.indexOf(norm(el.textContent)) >= 0) return el;
         }
         return null;
       };
       const item = await waitUntil(menuItem, 1500, 40);
       if (!item) {
         // Put the menu away rather than leaving the chat with a stray popover.
         if (document.body) press(document.body);
         return { ok: false, error: ${noOption(opts.isOutgoing)} };
       }

       const gone = () => countOf(scanRows()) < before;

       // Captured here, immediately before the row is pressed, because the
       // question the confirm search asks is "which popovers already existed when
       // this was pressed?" — and the menu itself is one of them. A menu whose
       // own row survived the press is not a confirmation dialog, and pressing
       // the same row a second time is not one either.
       const popoversBefore = Array.from(document.querySelectorAll('[role="dialog"], [role="menu"]'));
       press(item);
       if (await waitUntil(gone, 1200, 60)) return { ok: true };

       // Instagram asks before it unsends. Only a popover that was *not* already
       // on screen when the row was pressed can be that question — unless the
       // menu was swapped out in place, in which case the row is detached and the
       // popover that replaced it is exactly what we are looking for.
       const confirmBtn = () => {
         const popovers = Array.from(document.querySelectorAll('[role="dialog"], [role="menu"]'));
         for (const p of popovers) {
           if (!visible(p)) continue;
           if (item.isConnected && popoversBefore.some((b) => b === p || b.contains(p))) continue;
           for (const el of p.querySelectorAll('div[role="button"], button, [role="menuitem"]')) {
             if (!visible(el)) continue;
             if (WORDS.indexOf(norm(el.textContent)) >= 0) return el;
           }
         }
         return null;
       };
       const confirm = await waitUntil(confirmBtn, 1500, 50);
       if (!confirm) {
         if (await waitUntil(gone, 1500, 60)) return { ok: true };
         return { ok: false, error: 'Instagram did not confirm the delete, and the message is still there.' };
       }
       press(confirm);
       if (await waitUntil(gone, 5000, 80)) return { ok: true };
       return { ok: false, error: 'Instagram did not remove the message. Nothing was deleted here.' };`
}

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

    // Instagram reads its own JSON API rather than driving a visible search box,
    // but it shares the page's single main thread with a send, so it still yields
    // to one in flight — then runs anyway. `[]` is not a deferral here, it is
    // "no matches", and blanking the popup's list mid-send is worse than a late
    // answer.
    await this.waitForSendIdle(1500)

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
    return this.rowsToResults(rows.slice(0, Math.max(1, limit)))
  }

  /**
   * Every conversation in the user's Instagram inbox, by following its own
   * cursor.
   *
   * The odd one out among the three real adapters: Instagram exposes this as an
   * API rather than a list on screen, so there is nothing to scroll — a page at
   * a time is the natural shape, and `has_older` is an authoritative "there is
   * more" that no DOM heuristic has to guess at.
   *
   * What it *doesn't* cover, deliberately: people the user has never DM'd cannot
   * appear in the inbox, by definition. Those are only findable by searching, and
   * Instagram's own search already handles that — so the index is built from the
   * inbox and the search path fills in the rest.
   */
  override async getAllContacts(opts: AllContactsOptions = {}): Promise<SearchResult[]> {
    const max = Math.min(Math.max(1, opts.max ?? ALL_CONTACTS_MAX), ALL_CONTACTS_MAX)
    if (!(await this.isLoggedIn())) return []

    await this.waitForSendIdle(1500)
    if (this.isSending()) return this.getRecentChats(max)

    const gathered = new Map<string, IgContactRow>()
    const deadline = Date.now() + ALL_CONTACTS_TIMEOUT_MS
    let cursor = ''
    let idlePages = 0

    for (;;) {
      if (this.isSending()) break
      const page = await this.loadInboxPage(cursor, max - gathered.size)
      if (!page) break

      let added = 0
      for (const row of page.rows) {
        const id = deriveChatId(row)
        if (!id || gathered.has(id)) continue
        gathered.set(id, row)
        this.rememberUserId(row)
        added++
      }
      if (added > 0) {
        idlePages = 0
        opts.onBatch?.(this.rowsToResults([...gathered.values()]))
      } else {
        idlePages++
      }

      // `cursor` empty means the inbox said there is nothing older. The idle
      // counter is the backstop for a cursor that stops advancing without saying
      // so, which would otherwise re-read one page on a loop until the budget ran
      // out.
      if (!page.cursor || idlePages >= INBOX_IDLE_PAGES) break
      cursor = page.cursor
      if (gathered.size >= max) break
      if (Date.now() > deadline) break
    }

    return this.rowsToResults([...gathered.values()])
  }

  /**
   * Inbox rows → results, with Instagram's own `last_activity_at` as the
   * timestamp.
   *
   * Unlike WhatsApp and Telegram there is nothing to read here: the user is not
   * driving a list, so their place in it cannot be disturbed, and the times come
   * from the API rather than from a label that has to be parsed.
   */
  private rowsToResults(rows: readonly IgContactRow[]): SearchResult[] {
    return rows.map((row) =>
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

  /** One page of the inbox, at `cursor` ('' for the newest). */
  private async loadInboxPage(cursor: string, limit: number): Promise<InboxPage | null> {
    const wanted = Math.min(INBOX_PAGE_SIZE, Math.max(1, limit))
    const page = cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''
    const payload = await this.fetchJson(
      `/api/v1/direct_v2/inbox/?persistentBadging=true&limit=${wanted}&thread_message_limit=1${page}`,
      'instagram: inbox page'
    )
    // null means the request itself failed — distinct from "an empty page", which
    // is what a real end of the inbox looks like and must not be retried.
    if (payload === null) return null
    return parseInboxPage(payload, wanted)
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

  /**
   * Send a file the user picked — a photo, a video, a document — through
   * Instagram's own DM composer.
   */
  async sendMedia(chatId: string, media: OutgoingMedia): Promise<void> {
    return this.withSendPriority(async () => {
      await this.navigateToChat(chatId)
      const ok = await this.attachMediaAndSend({
        composer: SEL.composer,
        media,
        preview: MEDIA_PREVIEW,
        sendSelector: SEL.sendButton.join(','),
        label: 'instagram'
      })
      if (!ok) throw new Error(`Instagram: could not send ${media.name}`)
    })
  }

  async sendVoiceNote(chatId: string, audioDataUrl: string, duration?: string): Promise<void> {
    return this.withSendPriority(() => this.runSendVoiceNote(chatId, audioDataUrl, duration))
  }

  /**
   * Send a voice note through Instagram's own voice-clip button.
   *
   * Same two routes as WhatsApp's, and for the same reason: driving the real
   * recorder produces a real voice note, and attaching the audio as a file is the
   * honest fallback when the recorder cannot be driven at all. What this no longer
   * does is press the voice button with a single click — a press and a release in
   * the same tick, which for a hold-to-record control captures nothing — and then
   * report success regardless.
   */
  private async runSendVoiceNote(chatId: string, audioDataUrl: string, durationStr?: string): Promise<void> {
    // A silent clip decodes and uploads perfectly well, so neither route below
    // would notice: the user would get a voice note that arrives, looks right and
    // plays nothing. Measured up front and refused with a reason instead.
    const clip = await this.probeAudioClip(audioDataUrl, 'ig-vn')
    if (!clip) {
      throw new Error('Instagram: the recording was empty (no audio reached the recorder)')
    }
    if (clip.peak < SILENT_PEAK) {
      this.log.warn(`ig-vn: recording is silent (peak ${clip.peak.toFixed(5)}), not sending`)
      throw new Error('Instagram: the recording came out silent — please record again')
    }

    await this.navigateToChat(chatId)

    const recorded = await this.sendVoiceNoteViaPushToTalk({
      micExpr: VOICE_BUTTON,
      sendExpr: VOICE_SEND,
      audioDataUrl,
      durationStr,
      label: 'ig-vn'
    })
    if (recorded) return

    this.log.warn('ig-vn: push-to-talk unavailable — attaching the audio as a file instead')
    const ok = await this.pasteAudioAndSend({
      composer: SEL.composer,
      audioDataUrl,
      sendSelector: SEL.sendButton.join(','),
      settleMs: 1500,
      label: 'instagram'
    })
    if (!ok) throw new Error('Instagram: the voice note could not be sent')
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
  override async getChatMessages(chatId: string, limit = 35): Promise<ChatMessage[]> {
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
        return await this.run<ChatMessage[]>(
          // `return` is mandatory — see the note in openThread. Without it this whole
          // fallback resolved to undefined, so when the private API was unavailable the
          // thread rendered empty rather than falling back to the scraped DOM.
          `return (() => {
             // Row identity comes from IG_ROW_SCAN, shared verbatim with the delete
             // locator so an id minted here can always be resolved back to its row.
             const scanRows = ${IG_ROW_SCAN};
             const entries = scanRows();
             const out = [];
             const isTypingNow = (() => {
               const h = document.querySelector('header, div[role="navigation"]');
               const hText = (h ? h.textContent : '') || '';
               return hText.toLowerCase().includes('typing') || !!document.querySelector('div[aria-label*="typing" i]');
             })();

             for (const entry of entries.slice(-${Math.max(1, limit)})) {
               const r = entry.el;
               const rawText = entry.text;
               const isOut = entry.isOut;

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

               out.push({
                 id: entry.id,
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
             return out;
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

  /**
   * Retract a message on Instagram.
   *
   * Instagram's own affordance is **Unsend**, and it exists only for your own
   * messages — the web client has never let you remove someone else's from your
   * side. A request to delete an incoming one therefore fails with that as its
   * reason, rather than being answered by some other menu row that happens to be
   * nearby.
   *
   * The row is found from an id recomputed in the page by the same scan that
   * minted it (see {@link IG_ROW_SCAN}). Where the id did not come from that scan
   * — the common case, since it is the private API that normally feeds the popup
   * — the row is located by the message's own text and direction, counted back
   * from the newest, so one of two identical repeated messages still resolves to
   * the right one of the two. If neither resolves, nothing is pressed.
   */
  override async deleteMessage(
    chatId: string,
    messageId: string,
    forEveryone: boolean
  ): Promise<MessageActionResult> {
    if (!(await this.isLoggedIn())) return { ok: false, error: 'Instagram is not signed in.' }
    await this.waitForSendIdle(3000)
    if (this.isSending()) return { ok: false, error: 'A message is being sent — try again in a moment.' }

    return this.withSendPriority(async () => {
      try {
        // The thread has to be the one on screen before anything is aimed at it:
        // every row this script can see belongs to whatever thread is mounted.
        if (!surfaceUrlMatches(this.surface?.getURL(), chatId)) {
          await this.navigateToChat(chatId)
        }
        const ready = await this.run<boolean>(
          `return !!(await waitFor(() => pick(${this.q(SEL.composer)}), 6000));`,
          { fallback: false, degradeOnError: false, timeoutMs: 8000, label: 'instagram: await thread' }
        )
        if (!ready) return { ok: false, error: 'Could not open that conversation in Instagram.' }

        // Two kinds of id reach here, and they need different locators: the DOM
        // scrape mints `ig-dom-…`, which the shared scan reproduces exactly, while
        // an id from Instagram's own API is a real item id the rendered thread
        // carries nowhere — so that one is matched on its content instead.
        let wantId = ''
        let wantText = ''
        let wantOut = forEveryone
        let fromEnd = 0

        if (messageId.startsWith('ig-dom-')) {
          wantId = messageId
        } else {
          const located = await this.locateThreadMessage(chatId, messageId)
          if (!located) return { ok: false, error: 'That message is no longer in this conversation.' }
          wantText = located.text
          wantOut = located.isOutgoing
          fromEnd = located.fromEnd
        }

        const outcome = await this.run<{ ok: boolean; error?: string }>(
          igDeleteScript({ messageId: wantId, text: wantText, isOutgoing: wantOut, fromEnd }),
          {
            fallback: { ok: false, error: 'Instagram did not respond.' },
            degradeOnError: false,
            timeoutMs: 20000,
            label: 'instagram: delete message'
          }
        )

        if (outcome.ok) this.log.info(`deleted a message in ${chatId}`)
        else this.log.debug(`did not delete a message in ${chatId}: ${outcome.error}`)
        return outcome
      } catch (err) {
        this.log.warn(`instagram: could not delete a message in ${chatId}`, err)
        return { ok: false, error: 'Something went wrong while deleting. Nothing was removed.' }
      }
    })
  }

  /**
   * What a thread message's item id refers to, as the thread itself reports it.
   *
   * Read back from the thread payload rather than from a cached copy: the popup
   * shows what that API last returned, so re-reading it is the only way to be sure
   * the text and direction the row gets matched on are the ones the user was
   * actually looking at. `fromEnd` counts the messages *after* this one carrying
   * the same text and direction — which is what tells one of two identical
   * messages from the other, without the id ever leaving this function.
   */
  private async locateThreadMessage(
    chatId: string,
    messageId: string
  ): Promise<{ text: string; isOutgoing: boolean; fromEnd: number } | null> {
    const threadId = await this.resolveThreadId(chatId)
    if (!threadId) return null
    const payload = await this.fetchJson(
      `/api/v1/direct_v2/threads/${encodeURIComponent(threadId)}/?limit=60`,
      'instagram: locate message'
    )
    if (!payload) return null
    const myId = await this.getMyUserId()
    const items = parseThreadMessagesPayload(payload, myId)
    const index = items.findIndex((m) => m.id === messageId)
    if (index < 0) return null
    const target = items[index]
    const fromEnd = items
      .slice(index + 1)
      .filter((m) => m.text === target.text && m.isOutgoing === target.isOutgoing).length
    return { text: target.text, isOutgoing: target.isOutgoing, fromEnd }
  }

  /** The thread id a popup `chatId` refers to, or null when it cannot be resolved. */
  private async resolveThreadId(chatId: string): Promise<string | null> {
    let threadId = chatId.replace(/^\/direct\/t\//, '').replace(/\/$/, '')
    if (chatId.startsWith('user:')) {
      const uid = await this.resolveUserId(chatId.slice('user:'.length))
      if (!uid) return null
      const payload = await this.fetchJson(
        `/api/v1/direct_v2/threads/get_by_participants/?recipient_users=${encodeURIComponent(`[${uid}]`)}`,
        'instagram: resolve thread'
      )
      threadId = parseThreadIdPayload(payload) || ''
    }
    if (!threadId || threadId.startsWith('user:')) return null
    return threadId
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
