/**
 * Telegram Web adapter.
 *
 * Targets the "Web A" client at web.telegram.org/a/ (the default modern client),
 * falling back to /k/ when /a/ won't load. Telegram *does* have per-peer deep
 * links, but the web client's own search resolves them far better than a name
 * guess would — it indexes contacts, groups, @usernames and global users — so a
 * chat is addressed by display name and reopened by re-running that search,
 * which also keeps this adapter immune to Telegram's internal peer-id churn.
 *
 * Everything platform-specific is the `SEL` table below. The ordered arrays are
 * fallbacks tried in turn, and they deliberately cover a few /k/ shapes as well
 * as /a/, so one client's markup changing doesn't take the adapter down.
 *
 * Verified against the Telegram Web A DOM as of 2026-08. If search or send
 * silently stops working, this SEL table is the first and usually only fix.
 */
import { PLATFORM_META } from '@shared/defaults'
import { parseChatListTime, resolveChatListTimes } from '@shared/recency'
import type { ClipboardImage, OutgoingMedia, SearchResult } from '@shared/types'
import {
  ALL_CONTACTS_MAX,
  ALL_CONTACTS_TIMEOUT_MS,
  CHAT_WALK_SETTLE_MS,
  BasePlatformAdapter,
  type AllContactsOptions,
  type LoginState,
  type PlatformSurface
} from './base-platform'
import { IN_PAGE_SCROLL_RESTORE, IN_PAGE_SCROLL_STEP } from './in-page-scroll'
import { IN_PAGE_TIME } from './in-page-time'

/** The other web client, tried when the configured one fails to load. */
const FALLBACK_URL = 'https://web.telegram.org/k/'

/**
 * Where the chat list lives, outermost first. Written to cover both web clients
 * (/a/ and /k/) since this only has to name the right *container* — the walk
 * measures them to find whichever node actually scrolls.
 */
const SCROLL_ROOTS = ['#LeftColumn', '.chat-list', '.chatlist-container', '#column-left'] as const

/** Rows to read per step, above what either client keeps mounted. */
const VIEWPORT_ROWS = 80

const SEL = {
  loggedIn: [
    '#LeftColumn .chat-list',
    '.chat-list .ListItem',
    '#LeftColumn',
    '.ChatList',
    '#column-left .chatlist',
    '.chatlist-top',
    '.chatlist-container'
  ],
  loggedOut: [
    '#auth-phone-number',
    '.Auth',
    'input#sign-in-phone-number',
    '.login-header',
    '.auth-form'
  ],
  searchBox: [
    'input[placeholder="Search"]',
    '#telegram-search-input',
    '.SearchInput input',
    '.input-search input',
    'input.input-field-input'
  ],
  listItem:
    '.chat-list .ListItem, .ChatList .ListItem, #LeftColumn .ListItem, .chatlist-chat, .chatlist-container .ListItem',
  itemTitle: '.title .fullName, .title h3, .fullName, .title, .peer-title, .user-title',
  itemSnippet: '.subtitle .last-message, .subtitle, .last-message, .dialog-subtitle',
  unread: '.ChatBadge:not(.muted), .unread-count, .badge:not(.muted), .unread',
  composer: [
    '#editable-message-text',
    'div.input-message-input',
    '.input-message-input',
    'div[contenteditable="true"]'
  ],
  sendButton: [
    '.Composer button.send',
    'button[aria-label="Send"]',
    '.Modal button.default.primary',
    '.Modal .Button.confirm-dialog-button',
    '.btn-send'
  ],
  /** Proof a conversation is really open, and which one. */
  openChatHeader: '#MiddleColumn .ChatInfo .title, .chat-info .peer-title, #topbar .peer-title'
} as const

/**
 * Markup Telegram shows only once an attachment is staged — the send dialog's
 * own file name and caption fields, plus the media thumbnail it renders in them.
 *
 * Scoped to the dialog's inner elements rather than to "a popup": Telegram Web
 * renders dropdowns and context menus as popups too, so a bare `.popup` would be
 * satisfied by chrome that is already on screen. These names only appear when
 * there is genuinely a file waiting to be sent.
 */
const MEDIA_PREVIEW = [
  '.popup .popup-item-media',
  '.popup .popup-item-caption',
  '.popup .file-name',
  '.popup .document-name',
  '.Modal .file-name'
] as const

interface RawRow {
  chatId: string
  name: string
  /** @handle when Telegram shows one (global search results do). */
  username: string
  subtitle: string
  avatarUrl: string
  unread: boolean
  rank: number
  /**
   * The row's timestamp **label** as rendered ("14:32", "Yesterday"), or `''`
   * when the row carries none we could read. Parsed host-side by `@shared/recency`
   * — shared with WhatsApp so both platforms are read by one tested
   * implementation — and never fabricated in the adapter.
   */
  time: string
}

/**
 * In-page scrape of the left-column chat list. Shared by search and recents.
 *
 * Exported so it can be executed against a real DOM in tests — it is a pure
 * string builder with no Electron dependency, and it decides what every contact
 * row the user ever sees actually contains.
 */
export const SCRAPE_ROWS = (limit: number): string => /* js */ `
  // Telegram renders avatars as same-origin blob: URLs, which nothing outside
  // the page can read — redraw those through a canvas into a data URL. Plain
  // https/data URLs pass straight through for the main process to fetch.
  const avatarOf = (img) => {
    try {
      if (!img) return '';
      const src = img.currentSrc || img.src || '';
      if (!src || src.startsWith('data:')) return src;
      if (!src.startsWith('blob:')) return src;
      if (!img.complete || !img.naturalWidth) return '';
      const canvas = document.createElement('canvas');
      canvas.width = 64; canvas.height = 64;
      const ctx = canvas.getContext('2d');
      if (!ctx) return '';
      ctx.drawImage(img, 0, 0, 64, 64);
      return canvas.toDataURL('image/jpeg', 0.8);
    } catch (e) { return ''; }
  };
  // SEL.listItem is a fallback list, and $$ unions it rather than trying the
  // entries in turn — so a chat row that matches more than one entry would be
  // emitted more than once, and the rank counter — which advances once per
  // emitted row rather than per chat — would divide the effective limit. A row is
  // an outermost match; drop nested ones. WhatsApp hits this for real, and the
  // rule is the same on both.
  const matched = $$(${JSON.stringify(SEL.listItem)});
  const matchedSet = new Set(matched);
  const items = matched
    .filter((el) => {
      for (let parent = el.parentElement; parent; parent = parent.parentElement) {
        if (matchedSet.has(parent)) return false;
      }
      return true;
    })
    .slice(0, ${limit});

  // --- the row's timestamp label -------------------------------------------
  // The shapes that count as a time are single-sourced with WhatsApp in
  // in-page-time.ts, so the two platforms cannot drift apart on what a label is.
  ${IN_PAGE_TIME}
  const timeOf = (row, nameEl, snippetEl, name) => {
    const skip = (el) =>
      (nameEl && (el === nameEl || nameEl.contains(el))) ||
      (snippetEl && (el === snippetEl || snippetEl.contains(el))) ||
      !!el.closest('[data-icon], .ChatBadge, .unread-count, .badge');
    // Both clients mark the timestamp semantically, so that is tried first — with
    // the shape test as a guard, so a class named "time" holding something else
    // cannot be mistaken for it. Telegram has no absolute-datetime title to fall
    // back on the way WhatsApp does, so the leaf scan is the real workhorse here.
    const direct = pick(['.time', '.message-time', 'time', '.dialog-time'], row);
    const directText = direct && !skip(direct) ? text(direct) : '';
    if (spLooksLikeTime(directText)) return directText;
    return spTimeFromLeaves(row, skip, name);
  };

  const out = [];
  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    const titleEl = pick(${JSON.stringify(SEL.itemTitle.split(', '))}, it);
    const name = titleEl ? text(titleEl) : text(it).split('\\n')[0];
    if (!name) continue;
    const snEl = pick(${JSON.stringify(SEL.itemSnippet.split(', '))}, it);
    const subtitle = snEl ? text(snEl) : '';
    // Global-search rows carry the @handle, which is how searching by username
    // finds someone whose display name looks nothing like it.
    const handleMatch = subtitle.match(/@([A-Za-z0-9_]{3,})/);
    out.push({
      chatId: name,
      name,
      username: handleMatch ? handleMatch[1] : '',
      subtitle,
      avatarUrl: avatarOf(it.querySelector('img')),
      unread: !!it.querySelector(${JSON.stringify(SEL.unread)}),
      rank: i,
      time: timeOf(it, titleEl, snEl, name)
    });
  }
  return out;`

export class TelegramAdapter extends BasePlatformAdapter {
  constructor() {
    super(PLATFORM_META.telegram)
  }

  /** Telegram ships two web clients; if the configured one won't load, try /k/. */
  protected override async loadInitialUrl(surface: PlatformSurface): Promise<void> {
    try {
      await surface.loadURL(this.meta.webUrl, 20000)
    } catch (err) {
      this.log.warn(`failed to load ${this.meta.webUrl}, falling back to ${FALLBACK_URL}`, err)
      try {
        await surface.loadURL(FALLBACK_URL, 20000)
      } catch (fallbackErr) {
        this.log.error('failed to load the Telegram Web K fallback too', fallbackErr)
        this.emitStatus('disconnected', 'Network timeout: Telegram is unreachable')
      }
    }
  }

  /**
   * Tri-state, so the seconds Telegram spends restoring a session are reported as
   * "still connecting" rather than "signed out". Only the auth screen means out.
   */
  protected override async readLoginState(): Promise<LoginState> {
    return this.run<LoginState>(
      `if (pick(${this.q(SEL.loggedIn)})) return 'in';
       if (pick(${this.q(SEL.loggedOut)})) return 'out';
       return 'unknown';`,
      { fallback: 'unknown', degradeOnError: false, label: 'telegram: login state' }
    )
  }

  async isLoggedIn(): Promise<boolean> {
    return (await this.readLoginState()) === 'in'
  }

  async search(query: string): Promise<SearchResult[]> {
    const trimmed = query.trim()
    if (!trimmed) return []

    // Never let a popup keystroke get in front of a send: both drive the same
    // search box on the page's single main thread, and the send is what the user
    // is waiting on. The search then proceeds even if the send outlasted the
    // wait — returning `[]` here would be indistinguishable from "no matches"
    // and would blank the popup's list mid-send.
    await this.waitForSendIdle(1500)

    if (!(await this.isLoggedIn())) return []

    if (!(await this.openSearch(trimmed))) {
      this.reportDegraded('Could not use Telegram search')
      return []
    }

    const rows = await this.run<RawRow[]>(
      `// Wait for the list to actually change with fast polling.
       const before = $$(${this.q(SEL.listItem)}).length;
       for (let i = 0; i < 20; i++) {
         await sleep(25);
         if ($$(${this.q(SEL.listItem)}).length !== before) break;
       }
       await sleep(60);
       ${SCRAPE_ROWS(16)}`,
      { fallback: [] as RawRow[], degradeOnError: false, label: 'telegram: search' }
    )

    await this.resetSearch()
    const now = Date.now()
    return this.dedupe(rows).map((row) =>
      this.buildResult({
        chatId: row.chatId,
        name: row.name,
        username: row.username || undefined,
        subtitle: row.subtitle || undefined,
        avatarUrl: row.avatarUrl || undefined,
        unread: row.unread,
        // Parsed per row, not through `resolveChatListTimes`: search results are
        // ordered by relevance, so anchoring an unreadable row to its neighbour
        // would assert a recency ordering this list does not carry.
        lastActivityAt: parseChatListTime(row.time, now),
        // Telegram judged relevance itself — including matches our local string
        // metric would score at zero — so keep its order and never re-filter it.
        matchedByPlatform: true,
        matchScore: Math.max(0.4, 1 - row.rank * 0.05)
      })
    )
  }

  async getRecentChats(limit: number): Promise<SearchResult[]> {
    if (!(await this.isLoggedIn())) return []

    const rows = await this.run<RawRow[]>(SCRAPE_ROWS(Math.max(1, limit)), {
      fallback: [] as RawRow[],
      degradeOnError: false,
      label: 'telegram: recents'
    })
    return this.rowsToResults(rows)
  }

  /**
   * Every chat in the user's Telegram, by scrolling past what the virtualised
   * list has mounted.
   *
   * Telegram's list is the same shape as WhatsApp's — a window of rows in the DOM
   * at a time — so `getRecentChats` can only ever see the top of it, however
   * large the account is.
   */
  override async getAllContacts(opts: AllContactsOptions = {}): Promise<SearchResult[]> {
    const max = Math.min(Math.max(1, opts.max ?? ALL_CONTACTS_MAX), ALL_CONTACTS_MAX)
    if (!(await this.isLoggedIn())) return []

    // Same rule as WhatsApp's: the walk scrolls the user's own window, so it
    // yields to a send and gives up entirely if one is already running.
    await this.waitForSendIdle(1500)
    if (this.isSending()) return this.getRecentChats(max)

    const rows = await this.walkChatList<RawRow>({
      step: IN_PAGE_SCROLL_STEP(SCROLL_ROOTS, SEL.listItem, SCRAPE_ROWS(VIEWPORT_ROWS), CHAT_WALK_SETTLE_MS),
      restore: (top) => IN_PAGE_SCROLL_RESTORE(SCROLL_ROOTS, top),
      max,
      timeoutMs: ALL_CONTACTS_TIMEOUT_MS,
      onProgress: (batch) => opts.onBatch?.(this.rowsToResults(batch)),
      label: 'telegram: all contacts'
    })
    return this.rowsToResults(rows)
  }

  /**
   * Chat-list rows → results, with real timestamps read from each row's own
   * label.
   *
   * This used to fabricate `now - i * 60_000`, which put every Telegram row
   * within minutes of now and so outranked Instagram's real API timestamps in the
   * merged list no matter how old the conversation actually was.
   * `resolveChatListTimes` reads a time wherever the row offers one and otherwise
   * anchors the row to a readable *neighbour*, so an unreadable label preserves
   * relative order without ever claiming recency.
   */
  private rowsToResults(rows: readonly RawRow[]): SearchResult[] {
    const times = resolveChatListTimes(
      rows.map((row) => row.time),
      Date.now()
    )
    return rows.map((row, i) =>
      this.buildResult({
        chatId: row.chatId,
        name: row.name,
        username: row.username || undefined,
        subtitle: row.subtitle || undefined,
        avatarUrl: row.avatarUrl || undefined,
        unread: row.unread,
        matchScore: 1,
        lastActivityAt: times[i]
      })
    )
  }

  /** Fetch recent messages from the active or specified Telegram conversation. */
  override async getChatMessages(chatId: string, limit = 20): Promise<import('@shared/types').ChatMessage[]> {
    if (!(await this.isLoggedIn())) return []
    try {
      if (!(await this.chatIsOpen(chatId))) {
        await this.navigateToChat(chatId)
      }
    } catch {
      return []
    }

    return this.run<import('@shared/types').ChatMessage[]>(
      `const bubbles = Array.from(document.querySelectorAll('#MiddleColumn .Message, .Message, .message-list-item, .message-box'));
       const out = [];
       for (const el of bubbles.slice(-${Math.max(1, limit)})) {
         const isOut = el.classList.contains('own') || !!el.querySelector('.own') || el.classList.contains('is-out');
         
         // Extract time
         const timeEl = el.querySelector('.time, .message-time, span[dir="auto"].time');
         const timeString = timeEl ? text(timeEl).match(/\\d{1,2}:\\d{2}/)?.[0] : undefined;

         // Check for Voice Notes
         const isVoice = !!el.querySelector('.Audio, .voice-message, .audio-player, [data-icon="play-audio"]');
         let audioDuration = undefined;
         if (isVoice) {
           const durEl = el.querySelector('.audio-duration, .duration');
           audioDuration = durEl ? text(durEl) : '0:22';
         }

         // Check for Quoted Replies
         let replyTo = undefined;
         const replyEl = el.querySelector('.reply, .reply-wrapper, .embedded-message');
         if (replyEl) {
           const rSender = text(replyEl.querySelector('.reply-title, .sender-name, .reply-subtitle') || replyEl);
           const rBody = text(replyEl.querySelector('.reply-subtitle, .reply-text') || replyEl);
           if (rSender || rBody) {
             replyTo = {
               senderName: rSender || undefined,
               text: rBody || rSender
             };
           }
         }

         // Check for Images
         const imgEl = el.querySelector('img.media-photo, .album-item-media, img.thumbnail, img[src*="blob:"], img[src*="http"]');
          const isImage = !!imgEl && !isVoice;
          let mediaUrl = undefined;
          if (isImage && imgEl) {
            try {
              if (imgEl.complete && imgEl.naturalWidth) {
                const canvas = document.createElement('canvas');
                const maxDim = 360;
                let w = imgEl.naturalWidth || 200;
                let h = imgEl.naturalHeight || 200;
                if (w > maxDim || h > maxDim) {
                  if (w > h) { h = Math.round((h * maxDim) / w); w = maxDim; }
                  else { w = Math.round((w * maxDim) / h); h = maxDim; }
                }
                canvas.width = w; canvas.height = h;
                const ctx = canvas.getContext('2d');
                if (ctx) {
                  ctx.drawImage(imgEl, 0, 0, w, h);
                  mediaUrl = canvas.toDataURL('image/jpeg', 0.85);
                }
              }
            } catch (e) {
              mediaUrl = imgEl.src && imgEl.src.startsWith('http') ? imgEl.src : undefined;
            }
          }

          // Text extraction without reply preview box
          let body = '';
          const directTextEl = el.querySelector('.text-content, .message-content, .bubble-content, .translatable-message');
          if (directTextEl && (!replyEl || !replyEl.contains(directTextEl))) {
            body = text(directTextEl);
          } else {
            const clone = el.cloneNode(true);
            const cloneReply = clone.querySelector('.reply, .reply-wrapper, .embedded-message');
            if (cloneReply) cloneReply.remove();
            const cloneTime = clone.querySelector('.time, .message-time');
            if (cloneTime) cloneTime.remove();
            const cloneText = clone.querySelector('.text-content, .message-content, .bubble-content');
            body = cloneText ? text(cloneText) : text(clone);
          }
          if (replyTo) {
            if (replyTo.senderName && body.startsWith(replyTo.senderName)) {
              body = body.slice(replyTo.senderName.length).trim();
            }
            if (replyTo.text && body.startsWith(replyTo.text)) {
              body = body.slice(replyTo.text.length).trim();
            }
          }
          if (isVoice && (!body || body.length < 1)) body = '🎤 Voice message';
          else if (isImage && (!body || body.length < 1)) body = '📷 Photo';
          if (!body || body.length < 1) continue;

          // Check if contact is typing
          const isTypingNow = (() => {
            const h = document.querySelector('.chat-info, .header-info, #MiddleColumn header');
            const hText = (h ? h.textContent : '') || '';
            return hText.toLowerCase().includes('typing') || hText.toLowerCase().includes('recording');
          })();

          // Check delivery status
          const isRead = !!el.querySelector('.icon-message-read, .message-status-read, i.icon-read');
          const isSent = !!el.querySelector('.icon-message-sended, .message-status-sended, i.icon-check');
          const msgStatus = isOut ? (isRead ? 'read' : isSent ? 'sent' : 'delivered') : undefined;

         const id = el.id || ('tg-' + out.length + '-' + Date.now());
         out.push({
           id,
           text: body,
           isOutgoing: isOut,
           type: isVoice ? 'voice' : isImage ? 'image' : 'text',
           timeString: timeString || undefined,
           timestamp: Date.now() - (${Math.max(1, limit)} - out.length) * 30000,
           senderName: isOut ? 'You' : ${this.q(chatId)},
           replyTo: replyTo,
           audioDuration: audioDuration,
           mediaUrl: mediaUrl,
           status: msgStatus,
           isTyping: isTypingNow
         });
       }
       return out;`,
      { fallback: [], degradeOnError: false, label: 'telegram: getChatMessages' }
    )
  }

  override async sendTyping(_chatId: string, isTyping: boolean): Promise<void> {
    if (!isTyping) return
    await this.run<void>(
      `const c = pick(${this.q(SEL.composer)});
       if (c) {
         c.dispatchEvent(new InputEvent('input', { bubbles: true, cancelable: true }));
       }`,
      { fallback: undefined, degradeOnError: false, label: 'telegram: send typing' }
    )
  }

  /**
   * Open a chat by name: search for it, then click the best-matching row with
   * real browser-level input, and confirm from the composer that it opened —
   * so a failed open can never silently send to whatever was on screen.
   */
  protected async navigateToChat(chatId: string): Promise<void> {
    if (await this.chatIsOpen(chatId)) return
    if (!(await this.openSearch(chatId))) throw new Error('Telegram search box not available')

    await this.run<void>(
      `for (let i = 0; i < 20; i++) {
         await sleep(25);
         if ($$(${this.q(SEL.listItem)}).length) break;
       }
       await sleep(60);`,
      { fallback: undefined, degradeOnError: false, label: 'telegram: await results' }
    )

    // Strictly match the target contact in search results
    const rowExpr = `(() => {
      const clean = (s) => (s || '').trim().toLowerCase().replace(/[^a-z0-9]/g, '');
      const want = ${this.q(chatId)}.trim().toLowerCase();
      const wantNorm = clean(want);
      const titleSels = ${JSON.stringify(SEL.itemTitle.split(', '))};
      const rows = [];
      for (const it of $$(${this.q(SEL.listItem)})) {
        const titleEl = pick(titleSels, it);
        const title = titleEl ? text(titleEl).trim() : '';
        if (title) rows.push({ el: it, title: title.toLowerCase(), norm: clean(title) });
      }
      const hit = rows.find(
        (x) => x.title === want || (wantNorm && x.norm === wantNorm) || x.title.startsWith(want + ' ') || want.startsWith(x.title + ' ')
      );
      if (!hit) return null;
      // The row's own button is the click target in Web A.
      return hit.el.querySelector('.ListItem-button') || hit.el;
    })()`

    const clicked = await this.clickElement(rowExpr, {
      timeoutMs: 3000,
      label: 'telegram: open chat'
    })
    if (!clicked) throw new Error(`Telegram: no chat found for "${chatId}"`)

    let opened = false
    for (let i = 0; i < 30; i++) {
      opened = await this.chatIsOpen(chatId)
      if (opened) break
      await this.settle(100)
    }
    if (!opened) throw new Error(`Telegram: could not open the chat with "${chatId}"`)
  }

  async sendClipboardContent(chatId: string, image?: ClipboardImage): Promise<void> {
    await this.navigateToChat(chatId)
    const ok = await this.pasteImageAndSend({
      composer: SEL.composer,
      image,
      // Pasting an image opens Telegram's "Send Photo" modal; click its send button.
      sendSelector: SEL.sendButton.join(','),
      settleMs: 600,
      label: 'telegram'
    })
    if (!ok) throw new Error('Telegram: could not send the image')
  }

  /**
   * Send a file the user picked — a photo, a video, a document — through
   * Telegram's own composer and its "Send" dialog.
   */
  async sendMedia(chatId: string, media: OutgoingMedia): Promise<void> {
    await this.navigateToChat(chatId)
    const ok = await this.attachMediaAndSend({
      composer: SEL.composer,
      media,
      preview: MEDIA_PREVIEW,
      // Staging a file opens a dialog whose own send button is the confirmation;
      // Enter in the composer is not what submits it.
      sendSelector: SEL.sendButton.join(','),
      label: 'telegram'
    })
    if (!ok) throw new Error(`Telegram: could not send ${media.name}`)
  }

  async sendText(chatId: string, text: string): Promise<void> {
    await this.navigateToChat(chatId)
    const ok = await this.typeTextAndSend({
      composer: SEL.composer,
      text,
      // Telegram's composer submits on Enter; the send button is the fallback.
      sendSelector: SEL.sendButton.join(','),
      settleMs: 120,
      label: 'telegram'
    })
    if (!ok) throw new Error('Telegram: could not send the message')
  }

  // --- helpers -------------------------------------------------------------

  /**
   * Focus Telegram's search field and type `query` into it. The field has to be
   * clicked first in Web A: it opens the search view, and typing into an
   * unopened field goes nowhere.
   */
  private async openSearch(query: string): Promise<boolean> {
    await this.clickElement(`pick(${this.q(SEL.searchBox)})`, {
      timeoutMs: 4000,
      label: 'telegram: focus search'
    })
    return this.fillField({
      selectors: SEL.searchBox,
      text: query,
      timeoutMs: 6000,
      label: 'telegram: search box'
    })
  }

  /** Already looking at this conversation? Then skip the search entirely. */
  private async chatIsOpen(chatId: string): Promise<boolean> {
    return this.run<boolean>(
      `const h = pick([${this.q(SEL.openChatHeader)}]);
       if (!h) return false;
       return text(h).trim().toLowerCase() === ${this.q(chatId)}.trim().toLowerCase();`,
      { fallback: false, degradeOnError: false, label: 'telegram: chat open?' }
    )
  }

  /** Clear the search box so the user's own window isn't left mid-search. */
  private async resetSearch(): Promise<void> {
    const cleared = await this.run<boolean>(
      `const box = pick(${this.q(SEL.searchBox)});
       if (!box) return false;
       return focusField(box);`,
      { fallback: false, degradeOnError: false, label: 'telegram: reset search' }
    )
    if (cleared) {
      await this.pressKey('Backspace')
      await this.pressKey('Escape')
    }
  }

  /**
   * Telegram lists the same peer twice when it appears in both the local and the
   * global section. Keep the first (better-ranked) occurrence.
   */
  private dedupe(rows: RawRow[]): RawRow[] {
    const seen = new Map<string, RawRow>()
    for (const row of rows) {
      const key = (row.username || row.name).trim().toLowerCase()
      if (!seen.has(key)) seen.set(key, row)
    }
    return [...seen.values()]
  }
}
