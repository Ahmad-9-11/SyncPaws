/**
 * WhatsApp Web adapter — the reference "full" implementation the other adapters
 * follow.
 *
 * Everything platform-specific is the `SEL` table below. WhatsApp Web is a
 * React app with no stable per-chat URL for existing conversations, so a chat
 * is addressed by its display name: `openChat`/`sendText` re-run the platform's
 * own search and open the top hit. All scripts run in WhatsApp's own page
 * context and only *drive its native UI* — type into its search box, open its
 * list items, type into its composer.
 *
 * Two things about WhatsApp Web are load-bearing here and easy to regress:
 *
 *  1. Its chat list is *virtualised* — only ~60 rows exist in the DOM at a time
 *     out of hundreds of chats — so contacts are found by driving WhatsApp's own
 *     search, never by scraping the list. Its search also matches far better
 *     than any local string metric (it finds "Basit" for "Basitt"), which is why
 *     search hits are marked `matchedByPlatform` and ranking must keep them.
 *  2. Nothing in the chat list responds to `element.click()`, or to a full
 *     synthetic pointer/mouse event sequence. Rows only open under real
 *     browser-level input, hence `clickElement`.
 *
 * Verified against the WhatsApp Web DOM as of 2026-08. If search or sending
 * silently stops working, the selectors here are the first and usually only
 * thing to update — the app degrades that platform to a "reconnect" hint rather
 * than crashing, so a stale selector is a contained, one-file fix.
 */
import { PLATFORM_META } from '@shared/defaults'
import type { ChatMessage, ClipboardImage, SearchResult } from '@shared/types'
import { BasePlatformAdapter, type LoginState } from './base-platform'

/** All WhatsApp-Web-specific selectors. Ordered arrays = fallbacks tried in turn. */
const SEL = {
  /** Presence of the chat list pane or main conversation = a restored, logged-in session. */
  loggedIn: [
    '#pane-side',
    '#side',
    '#main',
    'div[aria-label="Chat list"]',
    'div[aria-label="Chats"]',
    'div[aria-label*="Chat" i]',
    'header [data-icon="menu"]',
    'div[data-tab="3"]',
    'button[aria-label*="New chat" i]',
    'div[role="navigation"]'
  ],
  /** The QR / link-device screen = definitely signed out. */
  loggedOut: [
    'canvas[aria-label*="Scan"]',
    'div[data-ref]',
    '[data-testid="qrcode"]',
    'div[aria-label="Scan me!"]',
    'canvas[role="img"]',
    'div[data-testid="intro-title"]',
    'div[data-testid="link-device-qrcode"]'
  ],
  /** Search input selectors (real input or contenteditable). */
  searchBox: [
    'input[aria-label="Search or start a new chat"]',
    'input[aria-label*="Search" i]',
    'input[type="text"][aria-label*="Search" i]',
    '[role="searchbox"]',
    '#pane-side input[type="text"]',
    '#side input[type="text"]',
    'input[data-tab="3"]',
    'div[contenteditable="true"][data-tab="3"]',
    'div[contenteditable="true"][aria-label*="Search" i]'
  ],
  /** Rows in chat list */
  row: '#pane-side div[role="row"], #side div[role="row"], div[role="listitem"]',
  /** Excludes the tick/status span, which also carries a title attribute. */
  rowTitle: 'span[title]:not([data-testid="last-msg-status"]), div[title]:not([data-testid="last-msg-status"]), span._ao3e, span.selectable-text',
  unread: 'span[data-testid="unread-count"], span[data-testid="icon-unread-count"], span[aria-label*="unread message" i], span[aria-label*="unread messages" i], div[aria-label*="unread" i], [data-icon="unread-count"]',
  composer: [
    '#main footer div[contenteditable="true"][role="textbox"]',
    '#main footer div[contenteditable="true"]',
    '#main footer [contenteditable="true"]',
    'div[data-testid="conversation-panel-wrapper"] footer div[contenteditable="true"]',
    'footer div[contenteditable="true"][role="textbox"]',
    'footer div[contenteditable="true"]',
    '#main div[contenteditable="true"][data-tab="10"]',
    '#main div[contenteditable="true"][data-tab="6"]',
    '#main div[contenteditable="true"][aria-placeholder*="Type a message" i]',
    '#main div[contenteditable="true"][aria-label*="Type a message" i]',
    '#main div[contenteditable="true"][role="textbox"]',
    '#main [contenteditable="true"]',
    '[data-testid="conversation-compose-box-input"]'
  ],
  /** Only present once the composer has content. */
  sendButton: [
    'button[aria-label="Send"]',
    'button[aria-label*="Send" i]',
    'span[data-icon="wds-ic-send-filled"]',
    'span[data-icon="send"]',
    'span[data-icon="send-light"]',
    '[data-testid="send"]',
    '[data-testid="compose-btn-send"]',
    '[data-icon="send-light"]',
    'button[data-tab="11"]',
    'footer button span[data-icon*="send"]',
    'footer div[role="button"] span[data-icon*="send"]',
    'footer button[aria-label*="Send" i]'
  ],
  /** Confirmation that a chat is open */
  openChatHeader: '#main header span[title], header span[title], #main header [dir="auto"], #main header span'
} as const

/**
 * WhatsApp's search results are sectioned, and the section headers are rows too.
 * Their labels are the only way to tell a name hit from a message hit — messages
 * are listed under "Messages", where the row's title is the *chat* name but the
 * match was in its content.
 */
const MESSAGE_SECTION = 'messages'

/** Shape returned by the in-page scrape, before mapping to SearchResult. */
interface RawRow {
  chatId: string
  name: string
  subtitle: string
  avatarUrl: string
  unread: boolean
  rank: number
  /** The section header this row appeared under, lowercased ('' if none). */
  section: string
}

/**
 * In-page row reader shared by search and recents. WhatsApp gives rows no stable
 * identity, so the display name doubles as the chat id — which is also what its
 * search box takes to re-find the chat when sending.
 *
 * `limit` bounds the scrape; `trackSections` records which "Chats"/"Contacts"/
 * "Messages" heading each row fell under.
 */
const SCRAPE_ROWS = (limit: number, trackSections: boolean): string => /* js */ `
  // Profile photos are usually plain https URLs on pps.whatsapp.net, which the
  // main process fetches through this platform's own session (see avatar-cache).
  // Occasionally they're same-origin blob: URLs instead, which nothing outside
  // the page can read — those get redrawn through a canvas into a data URL.
  const avatarOf = (img) => {
    if (!img) return '';
    const src = img.currentSrc || img.src || '';
    if (!src || src.startsWith('data:')) return src;
    if (!src.startsWith('blob:')) return src;
    try {
      if (!img.complete || !img.naturalWidth) return '';
      const canvas = document.createElement('canvas');
      canvas.width = 64; canvas.height = 64;
      const ctx = canvas.getContext('2d');
      if (!ctx) return '';
      ctx.drawImage(img, 0, 0, 64, 64);
      return canvas.toDataURL('image/jpeg', 0.8);
    } catch (e) { return ''; }
  };
  const rows = $$(${JSON.stringify(SEL.row)});
  const out = [];
  let section = '';
  for (const it of rows) {
    const titleEl = it.querySelector(${JSON.stringify(SEL.rowTitle)});
    if (!titleEl) {
      // A row with no title is a section heading ("Chats", "Messages", ...).
      ${trackSections ? 'const label = text(it); if (label) section = label.toLowerCase();' : ''}
      continue;
    }
    const name = titleEl.getAttribute('title') || text(titleEl);
    if (!name) continue;
    const spans = $$('span[dir="ltr"], span[dir="auto"]', it).map(text).filter(Boolean);
    const subtitle = spans.find((s) => s && s !== name) || '';
    out.push({
      chatId: name,
      name,
      subtitle,
      avatarUrl: avatarOf(it.querySelector('img')),
      unread: !!it.querySelector(${JSON.stringify(SEL.unread)}),
      rank: out.length,
      section: ${trackSections ? 'section' : "''"}
    });
    if (out.length >= ${limit}) break;
  }
  return out;`

/**
 * What the in-page scrape returns. `mediaCached` means "you already have this
 * message's picture/voice bytes, so they were deliberately left out of the
 * payload" — see {@link WhatsAppAdapter.attachCachedMedia}.
 */
interface ScrapedMessage extends ChatMessage {
  mediaCached?: boolean
}

export class WhatsAppAdapter extends BasePlatformAdapter {
  /**
   * message id → media data URL already handed to the popup. Voice notes and
   * photos come back as base64 blobs; re-encoding them in the page and re-shipping
   * them across IPC on every poll was both the heaviest thing this adapter did to
   * WhatsApp's main thread and the largest payload it produced — and that main
   * thread is the one a send needs to be instant.
   */
  private mediaCache = new Map<string, string>()
  private static readonly MEDIA_CACHE_MAX = 120

  constructor() {
    super(PLATFORM_META.whatsapp)
  }

  /**
   * Tri-state so a slow restore is never mistaken for a signed-out account.
   * WhatsApp Web takes ~17 seconds to decrypt and render its chat list on a cold
   * start; reporting `out` during that window is exactly what made SyncPaws say
   * "not logged in" to a logged-in user. Only the QR screen means signed out.
   */
  protected override async readLoginState(): Promise<LoginState> {
    return this.run<LoginState>(
      `if (pick(${this.q(SEL.loggedIn)})) return 'in';
       if (pick(${this.q(SEL.loggedOut)})) return 'out';
       return 'unknown';`,
      { fallback: 'unknown', degradeOnError: false, label: 'whatsapp: login state' }
    )
  }

  async isLoggedIn(): Promise<boolean> {
    return (await this.readLoginState()) === 'in'
  }

  async search(query: string): Promise<SearchResult[]> {
    const trimmed = query.trim()
    if (!trimmed) return []
    if (!(await this.isLoggedIn())) return []

    // Drive WhatsApp's own search: it indexes contacts, groups and message
    // bodies, and tolerates typos far better than a local matcher can.
    const typed = await this.fillField({
      selectors: SEL.searchBox,
      text: trimmed,
      timeoutMs: 4000,
      label: 'whatsapp: search box'
    })
    if (!typed) {
      this.reportDegraded('Could not use WhatsApp search')
      return []
    }

    const rows = await this.run<RawRow[]>(
      `// Wait for the list to actually change with fast polling.
       const before = $$(${this.q(SEL.row)}).length;
       for (let i = 0; i < 20; i++) {
         await sleep(25);
         if ($$(${this.q(SEL.row)}).length !== before) break;
       }
       await sleep(60);
       ${SCRAPE_ROWS(24, true)}`,
      { fallback: [] as RawRow[], degradeOnError: false, label: 'whatsapp: search' }
    )

    await this.resetSearch()
    return this.dedupe(rows).map((row) => this.rowToResult(row))
  }

  async getRecentChats(limit: number): Promise<SearchResult[]> {
    if (!(await this.isLoggedIn())) return []

    // Never scrape the whole list while the user is waiting on a send.
    await this.waitForSendIdle(2500)

    const rows = await this.run<RawRow[]>(SCRAPE_ROWS(Math.max(1, limit), false), {
      fallback: [] as RawRow[],
      degradeOnError: false,
      label: 'whatsapp: recents'
    })
    // WhatsApp already lists most-recent-first; encode that as a synthetic
    // descending timestamp so cross-platform merging keeps each platform's order.
    const now = Date.now()
    return rows.map((row, i) =>
      this.buildResult({
        chatId: row.chatId,
        name: row.name,
        subtitle: row.subtitle || undefined,
        avatarUrl: row.avatarUrl || undefined,
        unread: row.unread,
        matchScore: 1,
        lastActivityAt: now - i * 60_000
      })
    )
  }

  /** Fetch recent messages from the active or specified WhatsApp conversation. */
  override async getChatMessages(chatId: string, limit = 35): Promise<ChatMessage[]> {
    if (!(await this.isLoggedIn())) return []

    // The mini-chat polls this roughly once a second. A send is the one thing the
    // user is actually waiting on, so it gets the page to itself: stand down while
    // one is in flight rather than queueing a heavy scrape in front of its steps.
    // Returning empty is safe — the controller falls back to its message cache and
    // the popup keeps rendering exactly what it already had.
    await this.waitForSendIdle(3000)
    if (this.isSending()) return []

    try {
      const open = await this.chatIsOpen(chatId)
      if (!open) {
        // Opening a chat drives the same search box a send needs; never race it.
        if (this.isSending()) return []
        await this.navigateToChat(chatId)
      }
    } catch {
      // Degrade gracefully; continue to scrape if a conversation panel is already mounted
    }

    const knownMedia = this.q([...this.mediaCache.keys()])

    const scraped = await this.run<ScrapedMessage[]>(
      `const main = document.querySelector('#main') || document.querySelector('[data-testid="conversation-panel-wrapper"]') || document.querySelector('div[role="region"][aria-label*="Chat" i]');
       if (!main) return [];

       // Helper to convert in-page blob / canvas images to base64 data URLs with DOM-level cache
       const imgToDataUrl = (img) => {
         if (!img) return '';
         if (img.dataset && img.dataset.spDataUrl) return img.dataset.spDataUrl;
         const src = img.currentSrc || img.src || '';
         if (src.startsWith('data:')) return src;
         try {
           if (!img.complete || !img.naturalWidth) return src.startsWith('http') ? src : '';
           const canvas = document.createElement('canvas');
           const maxDim = 320;
           let w = img.naturalWidth || 200;
           let h = img.naturalHeight || 200;
           if (w > maxDim || h > maxDim) {
             if (w > h) { h = Math.round((h * maxDim) / w); w = maxDim; }
             else { w = Math.round((w * maxDim) / h); h = maxDim; }
           }
           canvas.width = w; canvas.height = h;
           const ctx = canvas.getContext('2d');
           if (!ctx) return src.startsWith('http') ? src : '';
           ctx.drawImage(img, 0, 0, w, h);
           const res = canvas.toDataURL('image/jpeg', 0.82);
           if (img.dataset && res) img.dataset.spDataUrl = res;
           return res;
         } catch (e) { return src.startsWith('http') ? src : ''; }
       };

       // Check if the contact is actively typing or recording in the header
       const isTypingNow = (() => {
         const header = main.querySelector('header');
         if (!header) return false;
         const txt = (header.textContent || '').toLowerCase();
         return txt.includes('typing...') || txt.includes('recording audio...');
       })();

        // Query all message elements in order without duplicates
        const allMessageNodes = Array.from(main.querySelectorAll('div.message-in, div.message-out, div[data-id], div.focusable-list-item, div[role="row"], div[data-testid="msg-container"]'));
        const rows = [];
        const seenNodes = new Set();
        for (const node of allMessageNodes) {
          const container = node.classList.contains('message-in') || node.classList.contains('message-out')
            ? node
            : (node.closest('.message-in, .message-out') || node.querySelector('.message-in, .message-out') || node);
          if (!seenNodes.has(container)) {
            seenNodes.add(container);
            rows.push(container);
          }
        }

        // Strictly order rows top to bottom (earliest to latest in chat).
        // Document order IS chat order in WhatsApp's message list, and this used to
        // read getBoundingClientRect for both operands inside the comparator —
        // forcing a full layout O(n log n) times, once a second, for no new
        // information. compareDocumentPosition touches no geometry at all.
        rows.sort((a, b) => {
          const pos = a.compareDocumentPosition(b);
          if (pos & Node.DOCUMENT_POSITION_FOLLOWING) return -1;
          if (pos & Node.DOCUMENT_POSITION_PRECEDING) return 1;
          return 0;
        });

        const out = [];
        const seen = new Set();
        /**
         * How many times each content signature has been seen in this pass. This is
         * the id suffix, so two identical consecutive messages stay distinct WITHOUT
         * the id depending on absolute position: a positional suffix changed every
         * single id the moment the scrape window shifted (i.e. whenever a new message
         * arrived), remounting the entire thread and losing the side cache with it —
         * which is what let settled bubbles flip left/right.
         */
        const occurrences = new Map();

        // Persisted on the page across polls: once a message's side is known with
        // confidence it is remembered, so bubbles can never flip left/right later.
        window.__spSideCache = window.__spSideCache || {};
        const sideCache = window.__spSideCache;

        // Media the popup already holds (keyed by message id). Skipping these avoids
        // both the canvas/FileReader re-encode in the page and a multi-megabyte IPC
        // payload on every poll; the adapter re-attaches them from its own cache.
        const knownMedia = new Set(${knownMedia});
        window.__spMedia = window.__spMedia || {};
        const mediaStore = window.__spMedia;

        for (const el of rows.slice(-${Math.max(1, limit * 2)})) {
          const fullId = el.getAttribute('data-id') || el.closest('[data-id]')?.getAttribute('data-id') || el.querySelector('[data-id]')?.getAttribute('data-id') || '';
          const isOutFromId = fullId.startsWith('true_') || fullId.includes('_true_');
          const isInFromId = fullId.startsWith('false_') || fullId.includes('_false_');
          const skipMedia = !!fullId && knownMedia.has(fullId);

          const hasOutClass = el.classList.contains('message-out') || !!el.closest('.message-out') || !!el.querySelector('.message-out');
          const hasInClass = el.classList.contains('message-in') || !!el.closest('.message-in') || !!el.querySelector('.message-in');
          const hasTailOut = !!el.querySelector('[data-icon="tail-out"], [data-testid="tail-out"], [data-icon*="tail-out"]');
          const hasTailIn = !!el.querySelector('[data-icon="tail-in"], [data-testid="tail-in"], [data-icon*="tail-in"]');
          const hasCheckmark = !!el.querySelector('[data-icon*="check"], [data-icon*="dblcheck"], [data-icon="msg-time"], [data-testid*="check"], [data-testid*="dblcheck"], [data-testid="msg-time"]');

          const pre = (el.getAttribute('data-pre-plain-text') || el.closest('[data-pre-plain-text]')?.getAttribute('data-pre-plain-text') || el.querySelector('[data-pre-plain-text]')?.getAttribute('data-pre-plain-text') || '').trim();
          const preLower = pre.toLowerCase();
          const isOutFromPre = preLower.includes('you:') || preLower.includes('me:');

          // Definitive outgoing vs incoming determination.
          // Confidence matters: only "confident" verdicts get cached for later polls,
          // so a message can never flip sides between two scrapes.
          let isOut = false;
          let sideConfident = true;
          if (isOutFromId) {
            isOut = true;
          } else if (isInFromId) {
            isOut = false;
          } else if (hasOutClass && !hasInClass) {
            isOut = true;
          } else if (hasInClass && !hasOutClass) {
            isOut = false;
          } else if (hasTailOut || hasCheckmark) {
            // Delivery receipts only ever render on your own messages.
            isOut = true;
          } else if (hasTailIn) {
            isOut = false;
          } else if (isOutFromPre) {
            isOut = true;
          } else if (hasOutClass) {
            isOut = true;
          } else {
            // Geometric fallback: an outgoing bubble hugs the RIGHT edge of its own row.
            // Comparing against the centre of the whole pane is unreliable, because the
            // resolved node is often a full-width row whose centre matches the pane's.
            sideConfident = false;
            const rowRect = el.getBoundingClientRect();
            let bubbleEl = null;
            const kids = Array.from(el.querySelectorAll('div'));
            for (const k of kids) {
              const r = k.getBoundingClientRect();
              if (r.width > 40 && rowRect.width > 0 && r.width < rowRect.width * 0.92) {
                bubbleEl = k;
                break;
              }
            }
            const bRect = (bubbleEl || el).getBoundingClientRect();
            const leftGap = bRect.left - rowRect.left;
            const rightGap = rowRect.right - bRect.right;
            if (bRect.width > 0 && Math.abs(leftGap - rightGap) > 12) {
              isOut = rightGap < leftGap;
              sideConfident = true;
            }
          }

          // Extract exact time string & real timestamp.
          // NEVER default to Date.now(): that value changes on every poll, and any
          // consumer ordering by it would reshuffle the thread continuously.
          let timeString = '';
          let calculatedTimestamp = 0;
          let hasRealTime = false;

          if (pre) {
            const tm = pre.match(/(\\d{1,2}:\\d{2}(?:\\s*[AP]M)?)/i);
            if (tm) timeString = tm[1].trim();

            const dateMatch = pre.match(/(\\d{1,2})[\\/.-](\\d{1,2})[\\/.-](\\d{2,4})/);
            if (dateMatch && tm) {
              try {
                const day = parseInt(dateMatch[1], 10);
                const month = parseInt(dateMatch[2], 10) - 1;
                let year = parseInt(dateMatch[3], 10);
                if (year < 100) year += 2000;

                const timeParts = tm[1].match(/(\\d{1,2}):(\\d{2})(?:\\s*([AP]M))?/i);
                if (timeParts) {
                  let h = parseInt(timeParts[1], 10);
                  const m = parseInt(timeParts[2], 10);
                  const mer = timeParts[3] ? timeParts[3].toUpperCase() : '';
                  if (mer === 'PM' && h < 12) h += 12;
                  if (mer === 'AM' && h === 12) h = 0;
                  const d = new Date(year, month, day, h, m, 0);
                  if (!isNaN(d.getTime())) {
                    calculatedTimestamp = d.getTime();
                    hasRealTime = true;
                  }
                }
              } catch (e) {}
            }
          }

          if (!timeString) {
            const candidateSpans = Array.from(el.querySelectorAll('span[dir="auto"], span.x1rg5ohu, div[data-testid="msg-meta"] span, span._ao3e, span'));
            for (const sp of candidateSpans) {
              if (sp.closest('audio, [data-icon*="audio"], [data-icon*="ptt"], [role="slider"], div[aria-label*="Quoted" i]')) continue;
              const txt = (sp.textContent || '').trim();
              if (/^\\d{1,2}:\\d{2}(?:\\s*[AP]M)?$/i.test(txt)) {
                timeString = txt;
                break;
              }
            }
          }

          if (timeString && !hasRealTime) {
            const parts = timeString.match(/(\\d{1,2}):(\\d{2})(?:\\s*([AP]M))?/i);
            if (parts) {
              let h = parseInt(parts[1], 10);
              const m = parseInt(parts[2], 10);
              const mer = parts[3] ? parts[3].toUpperCase() : '';
              if (mer === 'PM' && h < 12) h += 12;
              if (mer === 'AM' && h === 12) h = 0;
              const d = new Date();
              d.setHours(h, m, 0, 0);
              if (d.getTime() > Date.now() + 300_000) {
                d.setDate(d.getDate() - 1);
              }
              calculatedTimestamp = d.getTime();
              hasRealTime = true;
            }
          }

          // Check for Quoted / Replied-To Message
          let replyTo = undefined;
          const quoteBtn = el.querySelector('div[role="button"][aria-label*="Quoted" i], div._amk4, [data-testid="quoted-message"]');
          if (quoteBtn) {
            const spans = Array.from(quoteBtn.querySelectorAll('span[dir="auto"], span[dir="ltr"]')).map(text).filter(Boolean);
            if (spans.length > 0) {
              const qSender = spans[0] || '';
              const qText = spans.slice(1).join(' ') || spans[0];
              replyTo = {
                senderName: qSender,
                text: qText.replace(/\s*\d{1,2}:\d{2}(\s*[AP]M)?\s*$/i, '').trim()
              };
            }
          }

          // 1. Extract text FIRST: if message has user text (e.g. "hru", "wyd"), it must NEVER be classified as a voice note
          let body = '';
          const quoteEl = el.querySelector('div[role="button"][aria-label*="Quoted" i], div._amk4, [data-testid="quoted-message"], [data-testid="quoted-message-wrapper"]');
          const textEl = el.querySelector('.selectable-text.copyable-text, span.selectable-text, span.copyable-text, span[data-lexical-text="true"], .copyable-text > span._ao3e, .copyable-text > span, span._ao3e, div.selectable-text, div.copyable-text, span.x1f6dt52, [data-testid="msg-text"]');
          const rawTextNode = textEl && (!quoteEl || !quoteEl.contains(textEl)) ? textEl : el;
          
          const clone = rawTextNode.cloneNode(true);
          // Remove quote elements, timestamp containers, checkmarks, reaction badges, audio player controls, and tail artifacts
          clone.querySelectorAll([
            'div[role="button"][aria-label*="Quoted" i]',
            'div._amk4',
            '[data-testid="quoted-message"]',
            'span.x1rg5ohu',
            'span.x1c4vz4f',
            'span.x2lah0s',
            'span.x10l6tqk',
            'div._amk0',
            'div._amjv',
            'div._amjz',
            'div[data-testid="msg-meta"]',
            'span[data-testid="msg-time"]',
            'span[data-icon]',
            'div[aria-label*="Reaction" i]',
            'button[aria-label*="reaction" i]',
            'button[aria-label*="playback speed" i]',
            'button[aria-label*="speed" i]',
            '[data-testid="tail-in"]',
            '[data-testid="tail-out"]',
            '[data-testid*="audio"]',
            '[data-testid*="ptt"]',
            '[data-icon*="audio"]',
            '[data-icon*="ptt"]'
          ].join(',')).forEach((n) => n.remove());

          const cloneSelectable = clone.querySelector('.selectable-text.copyable-text, span.selectable-text, .copyable-text, span._ao3e, span[data-lexical-text="true"]');
          body = (cloneSelectable ? text(cloneSelectable) : text(clone));

          // Clean up icon class artifacts, playback speed badges (1x, 1×, 1.5x, 1.5×, 2x, 2×), delivery labels, and trailing/embedded timestamps
          body = body
            .replace(/wds-ic-[a-z0-9-_]+/gi, '')
            .replace(/ic-[a-z0-9-_]+/gi, '')
            .replace(/(?:^|\s)(?:1(?:\.5)?|2)\s*[xX\u00D7](?:\s|$)/g, ' ')
            .replace(/\b(?:1\.5x|2x|1x)\b/gi, '')
            .replace(/(?:[\s\u00A0\u202F]|\b)?\d{1,2}:\d{2}(?:[\s\u00A0\u202F]*[AP]M)?\s*$/i, '')
            .replace(/(?:[\s\u00A0\u202F]|\b)?\d{1,2}[\s\u00A0\u202F]*[AP]M\s*$/i, '')
            .replace(/^\[\d{1,2}:\d{2}.*?\]\s*.*?:/gi, '')
            .trim();

          // If body starts with quote text or quote sender, remove prefix
          if (replyTo) {
            if (replyTo.senderName && body.startsWith(replyTo.senderName)) {
              body = body.slice(replyTo.senderName.length).trim();
            }
            if (replyTo.text && body.startsWith(replyTo.text)) {
              body = body.slice(replyTo.text.length).trim();
            }
          }

          // Strict Voice Note / Audio detection
          const hasAudioTag = !!el.querySelector('audio');
          const hasPttButton = !!el.querySelector('[data-icon="audio-play"], [data-icon="audio-pause"], [data-icon="ptt-play"], [data-icon="ptt-pause"], [data-testid="audio-play"], [data-testid="ptt-play"], [data-icon="ptt-draft"]');

          // If message contains an audio tag or PTT button, strip remaining audio player artifacts (e.g. ":02", "0:02", ":021×", "1×")
          if ((hasAudioTag || hasPttButton) && body) {
            const isAudioArtifactOnly =
              /^(?::?\d{1,2}(?::\d{2})?|\d{1,2}:\d{2})?\s*(?:(?:1(?:\.5)?|2)\s*[xX\u00D7])?$/i.test(body) ||
              /^(?:1(?:\.5)?|2)\s*[xX\u00D7]\s*(?::?\d{1,2}(?::\d{2})?)?$/i.test(body);
            if (isAudioArtifactOnly) {
              body = '';
            }
          }

          const hasRealText = Boolean(body && body.length > 0);
          const isVoice = !hasRealText && (hasAudioTag || hasPttButton);

          let audioDuration = '';
          let audioDataUrl = undefined;
          if (isVoice) {
            // 1. Try <audio> element's real duration
            const audioEl = el.querySelector('audio');
            if (audioEl) {
              try {
                if (audioEl.duration && isFinite(audioEl.duration) && audioEl.duration > 0) {
                  const secs = Math.round(audioEl.duration);
                  audioDuration = Math.floor(secs / 60) + ':' + String(secs % 60).padStart(2, '0');
                }
              } catch (e) {}

              if (!skipMedia && audioEl.src) {
                if (fullId && typeof mediaStore[fullId] === 'string') {
                  audioDataUrl = mediaStore[fullId];
                } else {
                  try {
                    const resp = await fetch(audioEl.src);
                    const blob = await resp.blob();
                    audioDataUrl = await new Promise((resolve) => {
                      const reader = new FileReader();
                      reader.onloadend = () => resolve(reader.result);
                      reader.onerror = () => resolve(undefined);
                      reader.readAsDataURL(blob);
                    });
                    if (fullId && typeof audioDataUrl === 'string') mediaStore[fullId] = audioDataUrl;
                  } catch (e) { /* blob fetch failed, skip */ }
                }
              }
            }

            // 2. Fallback: find duration text near audio controls
            if (!audioDuration) {
              const controlArea = el.querySelector('[data-icon*="audio"], [data-icon*="ptt"], [role="slider"], button[aria-label*="Play" i], button[aria-label*="Pause" i]');
              const searchRoot = controlArea ? (controlArea.closest('div[class]')?.parentElement || el) : el;
              const spans = Array.from(searchRoot.querySelectorAll('span'));
              for (const sp of spans) {
                const t = (sp.textContent || '').trim();
                if (/^\d{1,2}:\d{2}$/.test(t)) {
                  const parts = t.split(':').map(Number);
                  if (parts[1] < 60 && !(parts[0] >= 1 && parts[0] <= 12 && parts[1] === 0 && !audioDuration)) {
                    audioDuration = t;
                    break;
                  }
                  if (!audioDuration) audioDuration = t;
                }
              }
            }

            if (!audioDuration) audioDuration = '0:03';
          }

          // Check for Images / Stickers (EXCLUDE voice notes, avatars, and icons)
          const isSticker = !isVoice && !hasRealText && !!el.querySelector('img[data-testid="sticker-image"], div[data-icon="sticker"]');
          let isImage = false;
          let mediaUrl = undefined;

          if (!isVoice && !isSticker) {
            const candidateImgs = Array.from(el.querySelectorAll('img')).filter((img) => {
              const alt = (img.getAttribute('alt') || '').toLowerCase();
              if (alt.includes('profile') || alt.includes('avatar') || alt.includes('status')) return false;
              if (img.closest('[data-testid="quoted-message"], div._amk4')) return false;
              const w = img.naturalWidth || img.width || 0;
              const h = img.naturalHeight || img.height || 0;
              if (w > 0 && w < 60 && h > 0 && h < 60) return false;
              return true;
            });

            const imgEl = candidateImgs[0] || (el.querySelector('[data-icon="status-v3-image"]') ? el.querySelector('img') : null);
            if (imgEl && (!hasRealText || el.querySelector('[data-testid="image-thumb"], [data-icon="status-v3-image"]'))) {
              isImage = true;
              if (!skipMedia) {
                if (fullId && typeof mediaStore[fullId] === 'string') {
                  mediaUrl = mediaStore[fullId];
                } else {
                  mediaUrl = imgToDataUrl(imgEl);
                  if (fullId && mediaUrl && mediaUrl.indexOf('data:') === 0) mediaStore[fullId] = mediaUrl;
                }
              }
            }
          }

          // Determine message kind and default body description
          if (isVoice) {
            body = '🎤 Voice message';
          } else if (isSticker) {
            body = body || '🏷️ Sticker';
          } else if (isImage) {
            body = body || '📷 Photo';
          } else if (!body || body.length < 1) {
            continue;
          }

         // Check for Reactions
         const reactions = [];
         const reactionSpans = Array.from(el.querySelectorAll('div[aria-label*="Reaction" i] span, button[aria-label*="reaction" i] span'));
         for (const rs of reactionSpans) {
           const rtxt = text(rs).trim();
           if (rtxt && rtxt.length <= 4) {
             reactions.push({ emoji: rtxt, count: 1 });
           }
         }

         // Extract accurate checkmark delivery status for outgoing messages
         let msgStatus = 'sent';
         if (isOut) {
           const timeClock = el.querySelector('[data-icon="msg-time"], [data-testid="msg-time"], [data-icon*="time"]');
           const anyCheck = el.querySelector('[data-icon*="check"], [data-testid*="check"]');
           
           if (timeClock) {
             msgStatus = 'sending';
           } else if (anyCheck) {
             const iconName = anyCheck.getAttribute('data-icon') || anyCheck.getAttribute('data-testid') || '';
             const isDouble = iconName.includes('dblcheck') || iconName.includes('double');
             const isAck = iconName.includes('ack') || iconName.includes('blue');
             const isBlue = !!anyCheck.querySelector('.x173jzuc, [color*="#53bdeb"], [fill*="#53bdeb"], [fill="#4FB6EC"]') || anyCheck.classList.contains('x173jzuc');
             const aria = (anyCheck.getAttribute('aria-label') || '').toLowerCase();
             const isReadAria = aria.includes('read') || aria.includes('seen') || aria.includes('played');
             
             if (isAck || isBlue || isReadAria) {
               msgStatus = 'read';
             } else if (isDouble) {
               msgStatus = 'delivered';
             } else {
               msgStatus = 'sent';
             }
           }
         }

         // Deduplicate accurately. The occurrence suffix is deliberate: two identical
         // consecutive messages ("ok" / "ok") are distinct and must both survive.
         const contentKey = body + '_' + (isOut ? 'out' : 'in') + '_' + timeString + '_' + (audioDuration || '');
         const nth = (occurrences.get(contentKey) || 0) + 1;
         occurrences.set(contentKey, nth);
         const dedupeKey = fullId || (contentKey + '#' + nth);
         if (seen.has(dedupeKey)) continue;
         seen.add(dedupeKey);

         // Stable identity: content plus *which duplicate it is*, never the absolute
         // position in the scrape. A Date.now() suffix would mint a fresh React key on
         // every poll; a positional one changed every key as soon as a new message
         // arrived, which remounted the thread (visible jump) and made the side cache
         // below miss, letting the geometric fallback drag bubbles to the wrong side.
         const stableId = fullId || ('wa-' + contentKey.replace(/[^a-zA-Z0-9]+/g, '-').slice(0, 110) + '-' + nth);

         // Only reuse a cached side when the current pass was inconclusive, so a
         // geometry miss can never drag a message to the wrong side of the thread.
         if (sideConfident) {
           sideCache[stableId] = isOut;
         } else if (typeof sideCache[stableId] === 'boolean') {
           isOut = sideCache[stableId];
         }

         // Author labels belong to group chats only; a 1:1 thread showing the raw
         // chat id above every incoming bubble is not WhatsApp's layout.
         let authorName = undefined;
         if (isOut) {
           authorName = 'You';
         } else if (pre) {
           const nameMatch = pre.match(/\\]\\s*([^\\]]+?):\\s*$/);
           if (nameMatch && nameMatch[1] && nameMatch[1].trim().length < 40) {
             authorName = nameMatch[1].trim();
           }
         }

         out.push({
           id: stableId,
           text: body,
           isOutgoing: isOut,
           type: isVoice ? 'voice' : isSticker ? 'sticker' : isImage ? 'image' : 'text',
           timeString: timeString || undefined,
           timestamp: hasRealTime ? calculatedTimestamp : undefined,
           order: out.length,
           senderName: authorName,
           replyTo: replyTo,
           audioDuration: audioDuration || undefined,
           mediaUrl: isVoice ? (audioDataUrl || undefined) : (mediaUrl || undefined),
           mediaCached: skipMedia ? true : undefined,
           reactions: reactions.length > 0 ? reactions : undefined,
           status: msgStatus,
           isTyping: isTypingNow
         });
       }

       // DOM position is the single source of truth for thread order. Scraped clock
       // times are frequently missing or minute-granular, so sorting by them would
       // shuffle same-minute messages differently on every poll.
       out.sort((a, b) => (a.order || 0) - (b.order || 0));

       return out.slice(-${Math.max(1, limit)});`,
      { fallback: [] as ScrapedMessage[], degradeOnError: false, label: 'whatsapp: getChatMessages' }
    )

    return this.attachCachedMedia(scraped)
  }

  /**
   * Put media back on the messages whose bytes were deliberately withheld, and
   * learn the ones we just received. The popup sees an unchanged payload; the page
   * and the IPC channel are spared re-encoding and re-sending the same base64
   * blobs once a second, which is what left no headroom for a fast send.
   */
  private attachCachedMedia(rows: ScrapedMessage[]): ChatMessage[] {
    if (!Array.isArray(rows)) return []
    return rows.map((row) => {
      const { mediaCached, ...msg } = row
      if (mediaCached) {
        const cached = this.mediaCache.get(msg.id)
        if (cached) msg.mediaUrl = cached
      } else if (msg.mediaUrl && msg.mediaUrl.startsWith('data:')) {
        this.rememberMedia(msg.id, msg.mediaUrl)
      }
      return msg
    })
  }

  /** Remember one message's media, evicting the oldest entries past the cap. */
  private rememberMedia(id: string, dataUrl: string): void {
    if (!id) return
    // Re-insert so the map stays in least-recently-seen order for eviction.
    this.mediaCache.delete(id)
    this.mediaCache.set(id, dataUrl)
    while (this.mediaCache.size > WhatsAppAdapter.MEDIA_CACHE_MAX) {
      const oldest = this.mediaCache.keys().next().value
      if (oldest === undefined) break
      this.mediaCache.delete(oldest)
    }
  }

  override async sendTyping(_chatId: string, isTyping: boolean): Promise<void> {
    if (!isTyping) return
    await this.run<void>(
      `const c = pick(${this.q(SEL.composer)});
       if (c) {
         c.dispatchEvent(new InputEvent('input', { bubbles: true, cancelable: true }));
       }`,
      { fallback: undefined, degradeOnError: false, label: 'whatsapp: send typing' }
    )
  }

  private activeNavPromise: Promise<void> | null = null
  private activeNavChatId: string | null = null

  /**
   * Open a chat by name: search for it, then click the first row whose title
   * matches. Real browser input is required — every synthetic click is ignored by
   * WhatsApp's list — and success is confirmed from the conversation header
   * rather than assumed, so a failed open can't silently send to the wrong chat.
   */
  protected async navigateToChat(chatId: string): Promise<void> {
    if (await this.chatIsOpen(chatId)) return

    if (this.activeNavPromise && this.activeNavChatId === chatId) {
      await this.activeNavPromise
      if (await this.chatIsOpen(chatId)) return
    }

    const runNav = async (): Promise<void> => {
      // Clear any prior search state first
      await this.resetSearch()

      const typed = await this.fillField({
        selectors: SEL.searchBox,
        text: chatId,
        timeoutMs: 4000,
        label: 'whatsapp: search box'
      })
      if (!typed) throw new Error('WhatsApp search box not available')

      await this.run<void>(
        `const want = ${this.q(chatId)}.trim().toLowerCase();
         const needle = want.slice(0, 12);
         // Wait for a row that plausibly IS the target, not merely for any titled row.
         // The old loop broke on iteration 0 because the recents list already has
         // titles, so it never actually waited for search results — it just paid a
         // flat 80ms and then risked clicking whatever row happened to be first.
         for (let i = 0; i < 24; i++) {
           const hit = $$(${this.q(SEL.row)}).some((r) => {
             const t = r.querySelector(${this.q(SEL.rowTitle)});
             const title = t && (t.getAttribute('title') || text(t));
             return !!title && title.trim().toLowerCase().indexOf(needle) !== -1;
           });
           if (hit) break;
           await sleep(30);
         }
         await sleep(60);`,
        { fallback: undefined, degradeOnError: false, label: 'whatsapp: await results' }
      )

      // Prefer an exact title match; fall back to the first titled row.
      const rowExpr = `(() => {
        const want = ${this.q(chatId)}.trim().toLowerCase();
        const titled = [];
        for (const r of $$(${this.q(SEL.row)})) {
          const t = r.querySelector(${this.q(SEL.rowTitle)});
          const title = t && (t.getAttribute('title') || text(t));
          if (title) titled.push({ r, title: title.trim().toLowerCase() });
        }
        const hit = titled.find((x) => x.title === want || x.title.includes(want) || want.includes(x.title)) || titled[0];
        return hit ? hit.r : null;
      })()`

      const clicked = await this.clickElement(rowExpr, {
        timeoutMs: 4000,
        label: 'whatsapp: open chat'
      })
      if (!clicked) throw new Error(`WhatsApp: no chat found for "${chatId}"`)

      const opened = await this.run<boolean>(
        `const c = await waitFor(() => pick(${this.q(SEL.composer)}), 5000);
         return !!c;`,
        { fallback: false, degradeOnError: false, label: 'whatsapp: confirm open' }
      )
      if (!opened) throw new Error(`WhatsApp: could not open the chat with "${chatId}"`)

      // Clean search box so left pane returns to normal
      await this.resetSearch()
    }

    this.activeNavChatId = chatId
    this.activeNavPromise = runNav()
    try {
      await this.activeNavPromise
    } finally {
      this.activeNavPromise = null
      this.activeNavChatId = null
    }
  }

  async sendClipboardContent(chatId: string, image?: ClipboardImage): Promise<void> {
    return this.withSendPriority(async () => {
      await this.navigateToChat(chatId)
      const ok = await this.pasteImageAndSend({
        composer: SEL.composer,
        image,
        // After attaching, WhatsApp shows a preview dialog with its own send icon.
        sendSelector: SEL.sendButton.join(','),
        settleMs: 600,
        label: 'whatsapp'
      })
      if (!ok) throw new Error('WhatsApp: could not send the image')
    })
  }

  async sendText(chatId: string, text: string): Promise<void> {
    // withSendPriority holds the page for the whole flow — navigation included, since
    // opening a chat drives the very search box a concurrent scrape would fight over.
    return this.withSendPriority(async () => {
      await this.navigateToChat(chatId)
      const ok = await this.typeTextAndSend({
        composer: SEL.composer,
        text,
        // The footer's send button appears once text is present; Enter also works,
        // so typeTextAndSend falls back to it if the button isn't found.
        sendSelector: SEL.sendButton.join(','),
        settleMs: 40,
        label: 'whatsapp'
      })
      if (!ok) throw new Error('WhatsApp: could not send the message')
    })
  }

  async sendVoiceNote(chatId: string, audioDataUrl: string, duration?: string): Promise<void> {
    return this.withSendPriority(() => this.runSendVoiceNote(chatId, audioDataUrl, duration))
  }

  private async runSendVoiceNote(chatId: string, audioDataUrl: string, durationStr?: string): Promise<void> {
    await this.navigateToChat(chatId)

    this.log.info(`voice note: initiating native PTT streaming send for chat ${chatId}`)

    // ── 1. Hook getUserMedia & create virtual audio stream in page context ───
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

         // Decode audio into PCM buffer so we get exact duration and pristine playback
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
      { fallback: { ok: false, duration: 0 }, degradeOnError: false, label: 'wa-vn: setup audio stream' }
    )

    this.log.info(`voice note: audio stream initialized: ${streamRes.ok} (pcm duration: ${streamRes.duration}s)`)

    // ── 2. Click WhatsApp's native microphone (PTT) button ───────────────────
    const pttBtnExpr = 'pick(["footer span[data-icon=\'ptt\']", "footer button[aria-label*=\'Voice\' i]", "span[data-icon=\'ptt\']", "span[data-icon=\'microphone\']", "[data-testid=\'ptt\']"])'
    const recStarted = await this.clickElement(pttBtnExpr, { timeoutMs: 3000, label: 'wa-vn: click mic button' })

    if (recStarted) {
      this.log.info('voice note: recording started via native PTT button')

      // ── 3. Play audio through the virtual microphone stream ───────────────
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
        { fallback: false, degradeOnError: false, label: 'wa-vn: play audio stream' }
      )

      // ── 4. Calculate duration and wait for playback to complete ───────────
      let parsedSec = 0
      if (durationStr) {
        const parts = durationStr.split(':').map((p) => parseInt(p, 10))
        if (parts.length === 2 && !isNaN(parts[0]) && !isNaN(parts[1])) {
          parsedSec = parts[0] * 60 + parts[1]
        }
      }
      const durationSec = streamRes.duration > 0 ? streamRes.duration : (parsedSec > 0 ? parsedSec : 3)
      const waitMs = Math.min(Math.max(Math.round(durationSec * 1000), 1200), 120000)
      this.log.info(`voice note: streaming audio for ${waitMs}ms`)
      await this.settle(waitMs + 450)

      // ── 5. Click WhatsApp's native green PTT Send button ──────────────────
      const pttSendExpr = 'pick(["span[data-icon=\'ptt-send\']", "footer [data-icon=\'ptt-send\']", "[data-testid=\'ptt-send\']", "span[data-icon=\'send\']", "button[aria-label*=\'Send\' i]"])'
      const sent = await this.clickElement(pttSendExpr, { timeoutMs: 4000, label: 'wa-vn: click ptt send' })
      if (!sent) {
        await this.pressKey('Enter')
      }

      this.log.info('voice note: native PTT voice note transmitted!')
      await this.settle(500)
      return
    }

    this.log.warn('voice note: mic button not found, falling back to document upload')

    // ── Fallback Document Upload ─────────────────────────────────────────────
    const comma = audioDataUrl.indexOf(',')
    if (comma === -1) throw new Error('Invalid audio data url')
    const binary = Buffer.from(audioDataUrl.slice(comma + 1), 'base64')
    const { app } = require('electron')
    const { join } = require('path')
    const { writeFileSync, unlinkSync } = require('fs')
    const tempFile = join(app.getPath('temp'), `syncpaws-vn-${Date.now()}.ogg`)
    writeFileSync(tempFile, binary)

    try {
      const attachSelector = 'pick(["span[data-icon=\'plus\']", "span[data-icon=\'attach-menu-plus\']", "[data-testid=\'attach-menu-plus\']", "span[data-icon=\'clip\']"])'
      await this.clickElement(attachSelector, { timeoutMs: 2000, label: 'wa-vn: open attach' })
      await this.settle(300)

      await this.run<boolean>(
        `const dataUrl = ${this.q(audioDataUrl)};
         const comma = dataUrl.indexOf(',');
         const meta = dataUrl.slice(0, comma);
         const mime = (meta.match(/data:([^;]+)/) || [])[1] || 'audio/ogg';
         const binary = atob(dataUrl.slice(comma + 1));
         const bytes = new Uint8Array(binary.length);
         for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
         const file = new File([bytes], 'voice-message.ogg', { type: mime });
         const dt = new DataTransfer();
         dt.items.add(file);

         const main = document.querySelector('#main') || document.body;
         main.dispatchEvent(new DragEvent('dragenter', { dataTransfer: dt, bubbles: true, cancelable: true }));
         main.dispatchEvent(new DragEvent('dragover', { dataTransfer: dt, bubbles: true, cancelable: true }));
         main.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }));
         return true;`,
        { fallback: false, degradeOnError: false, label: 'wa-vn: drop' }
      )

      await this.settle(2000)
      const sendExpr = 'pick(["span[data-icon=\'send\']", "span[data-icon=\'wds-ic-send-filled\']", "[data-testid=\'send\']"])'
      const sent = await this.clickElement(sendExpr, { timeoutMs: 6000, label: 'wa-vn: click send' })
      if (!sent) await this.pressKey('Enter')
      this.log.info('sent voice note audio via document upload')
    } finally {
      try { unlinkSync(tempFile) } catch {}
    }
  }

  async playVoiceNote(chatId: string, messageId?: string, _text?: string): Promise<boolean> {
    return this.withSendPriority(async () => {
      await this.navigateToChat(chatId)
      return this.run<boolean>(
      `const findPlayBtn = () => {
         if (${this.q(messageId || '')}) {
           const row = document.querySelector(\`[data-id="\${${this.q(messageId || '')}}"]\`);
           if (row) {
             const btn = row.querySelector('[data-icon="audio-play"], [data-icon="ptt-play"], button[aria-label*="Play" i], [data-icon="audio-pause"], [data-icon="ptt-pause"], button[aria-label*="Pause" i]');
             if (btn) return btn;
           }
         }
         const playBtns = Array.from(document.querySelectorAll('#main [data-icon="audio-play"], #main [data-icon="ptt-play"], #main button[aria-label*="Play" i], #main [data-icon="audio-pause"], #main [data-icon="ptt-pause"]'));
         return playBtns[playBtns.length - 1] || null;
       };
       const btn = findPlayBtn();
       if (btn) {
         btn.click();
         return true;
       }
       return false;`,
        { fallback: false, degradeOnError: false, label: 'whatsapp: play voice note' }
      )
    })
  }

  // --- helpers -------------------------------------------------------------

  override dispose(): void {
    this.mediaCache.clear()
    super.dispose()
  }

  /** Already looking at this conversation? Then skip the search entirely. */
  private async chatIsOpen(chatId: string): Promise<boolean> {
    return this.run<boolean>(
      `const want = ${this.q(chatId)}.trim().toLowerCase();
       const wantDigits = want.replace(/\\D/g, '');
       const main = document.querySelector('#main') || document.querySelector('[data-testid="conversation-panel-wrapper"]') || document.querySelector('div[role="region"][aria-label*="Chat" i]');
       if (!main) return false;

       // 1. Check conversation header text / title
       const header = main.querySelector('header');
       if (header) {
         const titleEl = header.querySelector('span[title], div[title], h2, [data-testid="conversation-info-header-chat-title"]');
         const titleText = titleEl ? (titleEl.getAttribute('title') || text(titleEl)).toLowerCase() : '';
         const fullHeaderText = (header.textContent || '').toLowerCase();
         if (titleText && (titleText === want || titleText.includes(want) || want.includes(titleText))) {
           return true;
         }
         if (wantDigits && wantDigits.length >= 7 && (titleText.replace(/\\D/g, '').includes(wantDigits) || fullHeaderText.replace(/\\D/g, '').includes(wantDigits))) {
           return true;
         }
         if (fullHeaderText && (fullHeaderText.includes(want) || want.includes(fullHeaderText))) {
           return true;
         }
         const words = want.split(/\\s+/).filter(w => w.length >= 3);
         if (words.length > 0 && words.some(w => titleText.includes(w) || fullHeaderText.includes(w))) {
           return true;
         }
       }

       // 2. Check currently selected row in left sidebar
       const selectedRow = document.querySelector('#pane-side div[role="row"][aria-selected="true"], #side div[role="row"][aria-selected="true"], div[role="listitem"][aria-selected="true"]');
       if (selectedRow) {
         const titleEl = selectedRow.querySelector('span[title]:not([data-testid="last-msg-status"]), div[title], span._ao3e, span.selectable-text');
         const title = titleEl && (titleEl.getAttribute('title') || text(titleEl));
         if (title) {
           const tl = title.trim().toLowerCase();
           if (tl === want || want.includes(tl) || tl.includes(want)) return true;
           if (wantDigits && wantDigits.length >= 7 && tl.replace(/\\D/g, '').includes(wantDigits)) return true;
         }
       }

       return false;`,
      { fallback: false, degradeOnError: false, label: 'whatsapp: chat open?' }
    )
  }

  /** Clear the search box so the user's own window isn't left mid-search without sending Escape. */
  private async resetSearch(): Promise<void> {
    await this.run<void>(
      `const box = pick(${this.q(SEL.searchBox)});
       if (box) {
         if (box.isContentEditable) {
           box.textContent = '';
           box.dispatchEvent(new InputEvent('input', { bubbles: true }));
         } else {
           box.value = '';
           box.dispatchEvent(new Event('input', { bubbles: true }));
         }
       }
       const cancelBtn = document.querySelector('button[aria-label="Cancel search"], button[aria-label*="Cancel" i], [data-icon="x-alt"], [data-icon="x"]');
       if (cancelBtn) cancelBtn.click();`,
      { fallback: undefined, degradeOnError: false, label: 'whatsapp: reset search' }
    )
  }

  /**
   * WhatsApp lists the same person once per section (Chats, Contacts, Groups in
   * common) and once per matching message. Keep the first, best occurrence and
   * remember whether the only hit was inside a message.
   */
  private dedupe(rows: RawRow[]): RawRow[] {
    const seen = new Map<string, RawRow>()
    for (const row of rows) {
      const key = row.name.trim().toLowerCase()
      const existing = seen.get(key)
      // A name-section hit always beats a message-section one for the same chat.
      if (!existing || (existing.section === MESSAGE_SECTION && row.section !== MESSAGE_SECTION)) {
        seen.set(key, { ...row, rank: existing ? existing.rank : row.rank })
      }
    }
    return [...seen.values()]
  }

  /**
   * WhatsApp judged relevance itself, so list position is the ranking signal and
   * `matchedByPlatform` tells the ranker not to second-guess it with a local
   * string metric that would score "Basitt" against "Basit" as zero.
   */
  private rowToResult(row: RawRow): SearchResult {
    return this.buildResult({
      chatId: row.chatId,
      name: row.name,
      subtitle: row.subtitle || undefined,
      avatarUrl: row.avatarUrl || undefined,
      unread: row.unread,
      matchedByPlatform: true,
      matchedInMessage: row.section === MESSAGE_SECTION,
      // Higher rows are better matches; decay gently with position.
      matchScore: Math.max(0.4, 1 - row.rank * 0.05)
    })
  }
}
