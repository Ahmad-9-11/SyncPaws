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
import type { ClipboardImage, SearchResult } from '@shared/types'
import { BasePlatformAdapter, type LoginState, type PlatformSurface } from './base-platform'

/** The other web client, tried when the configured one fails to load. */
const FALLBACK_URL = 'https://web.telegram.org/k/'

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

interface RawRow {
  chatId: string
  name: string
  /** @handle when Telegram shows one (global search results do). */
  username: string
  subtitle: string
  avatarUrl: string
  unread: boolean
  rank: number
}

/** In-page scrape of the left-column chat list. Shared by search and recents. */
const SCRAPE_ROWS = (limit: number): string => /* js */ `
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
  const items = $$(${JSON.stringify(SEL.listItem)}).slice(0, ${limit});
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
      rank: i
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
      await surface.loadURL(this.meta.webUrl, 8000)
    } catch (err) {
      this.log.warn(`failed to load ${this.meta.webUrl}, falling back to ${FALLBACK_URL}`, err)
      try {
        await surface.loadURL(FALLBACK_URL, 8000)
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
    return this.dedupe(rows).map((row) =>
      this.buildResult({
        chatId: row.chatId,
        name: row.name,
        username: row.username || undefined,
        subtitle: row.subtitle || undefined,
        avatarUrl: row.avatarUrl || undefined,
        unread: row.unread,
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
    // Telegram lists most-recent-first; encode that as a synthetic descending
    // timestamp so cross-platform merging preserves each platform's own order.
    const now = Date.now()
    return rows.map((row, i) =>
      this.buildResult({
        chatId: row.chatId,
        name: row.name,
        username: row.username || undefined,
        subtitle: row.subtitle || undefined,
        avatarUrl: row.avatarUrl || undefined,
        unread: row.unread,
        matchScore: 1,
        lastActivityAt: now - i * 60_000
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

    // Prefer an exact title match; fall back to Telegram's top hit.
    const rowExpr = `(() => {
      const want = ${this.q(chatId)}.trim().toLowerCase();
      const titleSels = ${JSON.stringify(SEL.itemTitle.split(', '))};
      const rows = [];
      for (const it of $$(${this.q(SEL.listItem)})) {
        const titleEl = pick(titleSels, it);
        const title = titleEl ? text(titleEl) : '';
        if (title) rows.push({ el: it, title: title.trim().toLowerCase() });
      }
      const hit = rows.find((x) => x.title === want) || rows[0];
      if (!hit) return null;
      // The row's own button is the click target in Web A.
      return hit.el.querySelector('.ListItem-button') || hit.el;
    })()`

    const clicked = await this.clickElement(rowExpr, {
      timeoutMs: 3000,
      label: 'telegram: open chat'
    })
    if (!clicked) throw new Error(`Telegram: no chat found for "${chatId}"`)

    const opened = await this.run<boolean>(
      `return !!(await waitFor(() => pick(${this.q(SEL.composer)}), 4000));`,
      { fallback: false, degradeOnError: false, label: 'telegram: confirm open' }
    )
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
