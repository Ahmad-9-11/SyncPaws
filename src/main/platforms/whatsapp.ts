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
import { stripUnreadBadge } from '@shared/contact-index'
import { parseChatListTime, resolveChatListTimes } from '@shared/recency'
import type { ChatMessage, ClipboardImage, OutgoingMedia, SearchResult } from '@shared/types'
import type { MessageActionResult } from '@shared/ipc-channels'
import {
  ALL_CONTACTS_MAX,
  ALL_CONTACTS_TIMEOUT_MS,
  CHAT_WALK_SETTLE_MS,
  BasePlatformAdapter,
  type AllContactsOptions,
  type LoginState
} from './base-platform'
import {
  IN_PAGE_SCROLL_BACK_STEP,
  IN_PAGE_SCROLL_BOTTOM,
  IN_PAGE_SCROLL_RESTORE,
  IN_PAGE_SCROLL_STEP,
  type ScrollBackStep
} from './in-page-scroll'
import { IN_PAGE_TIME } from './in-page-time'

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
  /** Search input selectors (real input or contenteditable, strictly scoped to sidebar). */
  searchBox: [
    '#side div[contenteditable="true"][role="textbox"]',
    '#side div[contenteditable="true"][data-tab="3"]',
    '#side div[contenteditable="true"]',
    '#side [role="textbox"]',
    '#side [role="searchbox"]',
    '#side input[type="text"]',
    '#side input[aria-label*="Search" i]',
    '#side input',
    'div[data-testid="chat-list-search"] div[contenteditable="true"]',
    'div[data-testid="chat-list-search"] input',
    '#pane-side input[type="text"]'
  ],
  /** Rows in chat list */
  row: '#pane-side div[role="row"], #side div[role="row"], div[role="listitem"], div[data-testid="cell-frame-container"], #pane-side div[data-testid*="cell-frame"], #pane-side div[style*="translateY"]',
  /**
   * Where a chat row's *name* lives, most specific first.
   *
   * An ordered list, not one comma-joined selector, because `querySelector` given
   * a selector list returns the first match in **document order** — and the title
   * container is an ancestor of the title span inside it, so the container always
   * won. Its `textContent` includes WhatsApp's screen-reader unread badge, which
   * is where the name "2 unread messagesAnas" came from. Read through
   * {@link ROW_TITLE_LOOKUP}, never with a bare `querySelector`.
   *
   * Excludes the tick/status span, which also carries a title attribute.
   */
  rowTitle: [
    '[data-testid="cell-frame-title"] span[title]',
    '[data-testid="cell-frame-title"]',
    'span[title]._ao3e',
    'span[title]:not([data-testid="last-msg-status"])',
    'div[title]:not([data-testid="last-msg-status"])'
  ],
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
 * WhatsApp's push-to-talk control, and the button that transmits whatever it
 * recorded.
 *
 * Held as expressions rather than added to {@link SEL} because the voice-note
 * flow needs the *element* — measured, pressed, held for the length of the clip,
 * then released — where every other use of a selector list wants a click.
 */
const PTT_BUTTON =
  'pick(["footer span[data-icon=\'ptt\']", "footer button[aria-label*=\'Voice\' i]", "span[data-icon=\'ptt\']", "span[data-icon=\'microphone\']", "[data-testid=\'ptt\']"])'

const PTT_SEND =
  'pick(["span[data-icon=\'ptt-send\']", "footer [data-icon=\'ptt-send\']", "[data-testid=\'ptt-send\']", "span[data-icon=\'send\']", "button[aria-label*=\'Send\' i]"])'

/**
 * Peak sample amplitude below which a recording counts as silence.
 *
 * Samples are normalised floats, so this is 0.1% of full scale — far below
 * anything a working microphone produces (room tone alone sits orders of
 * magnitude above it) and far above the denormal noise of a genuinely empty
 * buffer. It exists to catch a recorder that received no audio at all, not to
 * judge whether someone spoke loudly enough.
 */
const SILENT_PEAK = 0.001

/**
 * Markup that exists only once WhatsApp has taken an attachment: the media
 * editor for photos and video, the caption dialog for documents.
 *
 * Deliberately specific rather than "any dialog". These selectors are what turns
 * "the file is attached and waiting to be sent" into something checkable, and a
 * loose selector that matched a pre-existing element would do the opposite —
 * report an attachment that never happened, then submit an empty composer and
 * call that a send. Every one of these names an element only a pending
 * attachment produces.
 */
const MEDIA_PREVIEW = [
  'div[data-testid="media-editor"]',
  'div[data-testid="media-caption-input-container"]',
  'div[data-testid="media-preview"]',
  'div[data-testid="document-preview"]',
  'div[data-animate-media-viewer="true"]'
] as const

/**
 * WhatsApp's search results are sectioned, and the section headers are rows too.
 * Their labels are the only way to tell a name hit from a message hit — messages
 * are listed under "Messages", where the row's title is the *chat* name but the
 * match was in its content.
 */
const MESSAGE_SECTION = 'messages'

/**
 * Where the chat list lives, outermost first. The walk measures these to find
 * whichever node actually scrolls, so this only has to contain the right
 * *container* — the specific scrolling child can change without touching this.
 */
const SCROLL_ROOTS = ['#pane-side', '#side'] as const

/**
 * Rows to read per step of a walk. Comfortably above the ~60 WhatsApp keeps
 * mounted, so a step never has to paginate its own window; the cost of a larger
 * number is nil, since the rows are being read anyway.
 */
const VIEWPORT_ROWS = 80

/**
 * Where the conversation itself lives, for the scroll-back walk.
 *
 * Ordered most specific first, because the walk takes the first of these that
 * measures as scrollable and otherwise scans its descendants — so a stable
 * container is worth naming ahead of the broad `#main` fallback.
 */
const CHAT_SCROLL_ROOTS = [
  'div[data-testid="conversation-panel-messages"]',
  '#main .copyable-area > div[tabindex]',
  '#main'
] as const

/** A message bubble, as WhatsApp Web renders one. */
const MESSAGE_ROWS = 'div.message-out, div.message-in, div[data-id^="true_"], div[data-id^="false_"], [data-testid="msg-container"]'

/**
 * Where WhatsApp's per-message menu items live, and the labels that select them.
 *
 * Matched on the item's *whole* normalised text rather than by position or
 * `data-icon`, because the menu's contents vary by build and by message type
 * (a text message offers Reply/Forward/Star where a voice note does not) — the
 * index of "Delete" is not stable, but its label is.
 */
const MENU_ITEM = '[role="menuitem"], [role="button"], li, button'

/** Bubble-relative, so a hover can only reveal the menu for the row it targets. */
const MESSAGE_CHEVRON = [
  '[data-icon="down-context"]',
  '[data-icon="ic-down-context"]',
  '[data-icon="menu-down"]',
  'div[role="button"][aria-label*="Context menu" i]',
  '[aria-label*="Context menu" i]',
  'div[role="button"][aria-label*="Menu" i]'
] as const

/**
 * How far back the scroll-back walk will go, and for how long.
 *
 * Bounded on both axes because the walk drives the user's own thread: a chat
 * with years behind it would otherwise be scrolled through indefinitely, and the
 * whole time a send is waiting. Four hundred messages is well past the point
 * where a swipe through a mini-chat is useful, and the caps are far more likely
 * to be reached than the wall clock.
 */
const HISTORY_MAX_MESSAGES = 400
const HISTORY_WALK_TIMEOUT_MS = 25_000
/** Steps without a new message before the thread is called exhausted. */
const HISTORY_IDLE_STEPS = 3
/**
 * Bubbles read per step. WhatsApp keeps a few dozen mounted around the viewport;
 * this is comfortably above that, so a step never paginates its own window.
 */
const HISTORY_STEP_WINDOW = 120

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
  /**
   * The row's timestamp **label**, exactly as the page renders it ("3:36 PM",
   * "Yesterday", "9/26/2026, 3:36 PM") — or `''` when the row carries none we
   * could read. Deliberately left unparsed here: `@shared/recency` owns that,
   * host-side, so one tested implementation serves every platform and no
   * adapter ever invents a timestamp of its own.
   */
  time: string
}

/**
 * In-page: read one chat row's name, without letting the unread badge into it.
 *
 * Two lookups, in this order, and both matter:
 *
 *  - `titleIn` walks {@link SEL.rowTitle} *in order* and takes the first selector
 *    that matches anywhere in the row. `querySelector` with a selector list does
 *    not do this — it returns the first match in document order, and since the
 *    title container is an ancestor of the title span, the container won every
 *    time. Everything downstream read the container's `textContent`, which
 *    carries WhatsApp's screen-reader unread badge: names came back as
 *    "2 unread messagesAnas".
 *  - `nameIn` prefers the element's own `title` attribute, and only falls back to
 *    its text with any unread badge removed. Reading a container verbatim is the
 *    second half of the same bug — the badge sits *before* the name inside it, so
 *    it was prefixed on rather than ignored.
 *
 * The damage was not cosmetic. Because the display name doubles as the chat id,
 * each unread count minted a *new* contact ("1 unread messageAnas",
 * "2 unread messagesAnas", …) — that is the "3-4 contacts of the same person"
 * report. And {@link FIND_ROW_EXPR} matches a row by its title, so a chat whose
 * title read as "2 unread messagesAnas" could never be found by the name the app
 * holds ("Anas"): `clean()` leaves `2unreadmessagesanas`, which is not `anas` and
 * shares no digit tail. Navigation to those chats failed, taking every send to
 * them with it.
 *
 * Exported for the DOM tests, which run it exactly as a page would.
 */
export const ROW_TITLE_LOOKUP = /* js */ `
  const titleIn = (row) => {
    for (const sel of ${JSON.stringify(SEL.rowTitle)}) {
      const el = row.querySelector(sel);
      if (el) return el;
    }
    return null;
  };
  // The badge's own text, as a prefix. Stripped unconditionally rather than only
  // when SEL.unread can be matched in the tree, because the two are independent
  // facts and only one of them has to hold for the name to be wrong: the badge
  // may be a plain span this build's selector list does not name (a clipped or
  // aria-hidden node still contributes its text), and the container may be
  // reached on a WhatsApp release whose markup differs from the one SEL.unread
  // was written against. Reading the text and removing the phrase costs nothing
  // and cannot be defeated by either.
  const UNREAD_TEXT = /^\\s*\\d*\\s*unread\\s+messages?\\s*/i;
  const stripBadge = (s) => {
    const t = (s || '').trim();
    if (!UNREAD_TEXT.test(t)) return t;
    const stripped = t.replace(UNREAD_TEXT, '').trim();
    return stripped.length > 0 ? stripped : t;
  };
  const nameIn = (el) => {
    if (!el) return '';
    const titled = (el.getAttribute('title') || '').trim();
    if (titled) return stripBadge(titled);
    // Only pay for the clone when there is a badge to strip; the titled path
    // above is the one nearly every row takes.
    if (!el.querySelector(${JSON.stringify(SEL.unread)})) return stripBadge(text(el));
    const clone = el.cloneNode(true);
    for (const badge of clone.querySelectorAll(${JSON.stringify(SEL.unread)})) badge.remove();
    return stripBadge(text(clone));
  };`

/**
 * In-page row reader shared by search and recents. WhatsApp gives rows no stable
 * identity, so the display name doubles as the chat id — which is also what its
 * search box takes to re-find the chat when sending.
 *
 * `limit` bounds the scrape; `trackSections` records which "Chats"/"Contacts"/
 * "Messages" heading each row fell under.
 *
 * Exported so it can be executed against a real DOM in tests — it is a pure
 * string builder with no Electron dependency, and it decides what every contact
 * row the user ever sees actually contains.
 */
export const SCRAPE_ROWS = (limit: number, trackSections: boolean): string => /* js */ `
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
  // SEL.row is a *fallback* list — alternatives to be tried in turn, the way
  // pick() uses it. $$ unions it instead, and in WhatsApp a single chat row
  // matches several entries at once: its own role="row", its cell-frame
  // container, and its cell-frame title. Left alone that emitted every chat two
  // to three times, which both inflated the payload and — because the rank
  // counter advances once per emitted row rather than per chat — silently
  // divided the effective limit by three. A real row is an outermost match, so
  // drop anything nested inside another match.
  const matched = $$(${JSON.stringify(SEL.row)});
  const matchedSet = new Set(matched);
  const rows = matched.filter((el) => {
    for (let parent = el.parentElement; parent; parent = parent.parentElement) {
      if (matchedSet.has(parent)) return false;
    }
    return true;
  });

  // --- the row's name -------------------------------------------------------
  ${ROW_TITLE_LOOKUP}

  // --- the row's timestamp label -------------------------------------------
  // WhatsApp re-creates the span that holds the time on every repaint and its
  // class names are hashed, so neither can be keyed off — the label is found by
  // its *content*. The shapes that count as a time, and the reading of them, are
  // single-sourced with Telegram in in-page-time.ts.
  ${IN_PAGE_TIME}
  const timeOf = (row, nameEl, subtitleText) => {
    // The name and the last-message preview are both titled on a chat row, and
    // the preview's title carries whatever digits the message happened to
    // contain — so both are ruled out by identity, not by shape.
    const skip = (el) => {
      if (nameEl && (el === nameEl || nameEl.contains(el))) return true;
      if (el.closest('[data-testid*="status"], [data-testid*="unread"], [data-icon]')) return true;
      const value = text(el);
      return !!value && value === subtitleText;
    };
    return spTimeFromTitle(row, skip) || spTimeFromLeaves(row, skip, '');
  };

  const out = [];
  let section = '';
  for (const it of rows) {
    const titleEl = titleIn(it);
    if (!titleEl) {
      // A row with no title is a section heading ("Chats", "Messages", ...).
      ${trackSections ? 'const label = text(it); if (label) section = label.toLowerCase();' : ''}
      continue;
    }
    const name = nameIn(titleEl);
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
      section: ${trackSections ? 'section' : "''"},
      time: timeOf(it, titleEl, subtitle)
    });
    if (out.length >= ${limit}) break;
  }
  return out;`

/**
 * In-page normaliser for a contact/chat title.
 *
 * WhatsApp renders the same person slightly differently in the chat list, in
 * search results and in the conversation header — bidi control characters, a
 * non-breaking space, or punctuation varying between "+1 (555) 010-9999" and
 * "+1 555 010 9999". Both sides of every comparison are folded through this
 * first, so a mismatch is a genuine mismatch rather than a formatting artefact.
 */
const CLEAN_NAME = /* js */ `
  const clean = (s) => (s || '')
    .toLowerCase()
    .replace(/[\\u200B-\\u200F\\u202A-\\u202E\\uFEFF\\u00A0]/g, '')
    .replace(/[\\(\\)\\[\\]\\{\\}\\-_,.]/g, ' ')
    .replace(/\\s+/g, ' ')
    .trim();`

/**
 * The single definition of "this title refers to that chat", shared by the
 * header check and the row finder so the two can never drift apart and disagree
 * about which conversation is open — the one bug here that silently sends a
 * message to the wrong person.
 *
 * Three passes, strongest first: exact cleaned match; then an alphanumeric-only
 * comparison, which forgives punctuation entirely; then, for phone-numbered
 * contacts, a digits-only tail match (≥7 digits so it can't collapse two short
 * names onto each other).
 */
const NAME_MATCHES = /* js */ `
  const matches = (titleText, want, wNorm, wantDigits) => {
    if (!titleText || !want) return false;
    if (titleText === want) return true;
    const tNorm = titleText.replace(/[^a-z0-9]/g, '');
    if (tNorm && wNorm && tNorm === wNorm) return true;
    if (wantDigits && wantDigits.length >= 7) {
      const digits = titleText.replace(/\\D/g, '');
      if (digits && (digits === wantDigits || digits.endsWith(wantDigits) || wantDigits.endsWith(digits))) return true;
    }
    return false;
  };`

/**
 * Self-contained expression: is the conversation currently mounted in `#main`
 * the one named `chatId`? Deliberately evaluated *inside* the page so callers
 * can wrap it in `waitUntil` and poll it without a host round trip per attempt.
 */
const OPEN_CHAT_EXPR = (chatId: string): string => `(() => {
  ${CLEAN_NAME}
  const raw = ${JSON.stringify(chatId)};
  const want = clean(raw);
  if (!want) return false;
  const wantDigits = raw.replace(/\\D/g, '');
  const wNorm = want.replace(/[^a-z0-9]/g, '');
  ${NAME_MATCHES}
  const main = document.querySelector('#main') || document.querySelector('[data-testid="conversation-panel-wrapper"]') || document.querySelector('div[role="region"][aria-label*="Chat" i]');
  if (!main) return false;
  const header = main.querySelector('header');
  if (!header) return false;
  // Anything in the header that could be carrying the conversation's name.
  const titleEls = header.querySelectorAll(
    '[data-testid="conversation-info-header-chat-title"], div[role="button"] span, span[dir="auto"], span[dir="ltr"], span._ao3e, span[title], [title], h2 span, h2, h1, span'
  );
  for (const el of titleEls) {
    const tAttr = clean((el.getAttribute('title') || '').trim());
    if (tAttr) {
      if (tAttr === want || matches(tAttr, want, wNorm, wantDigits)) return true;
      if (tAttr.startsWith(want) || (want.length >= 3 && tAttr.includes(want))) return true;
    }
    const tText = clean((typeof text === 'function' ? text(el) : (el.textContent || '')).trim());
    if (tText) {
      if (tText === want || matches(tText, want, wNorm, wantDigits)) return true;
      if (tText.startsWith(want) || (want.length >= 3 && tText.includes(want))) return true;
    }
  }
  const infoBtn = header.querySelector('[data-testid="conversation-header"], div[role="button"], div[tabindex="0"]');
  if (infoBtn) {
    const rawLines = String(infoBtn.innerText || infoBtn.textContent || '').split('\\n').map(clean).filter(Boolean);
    for (const line of rawLines) {
      if (line === want || matches(line, want, wNorm, wantDigits)) return true;
      if (line.startsWith(want) || (want.length >= 3 && line.includes(want))) return true;
    }
  }
  const headerClean = clean(typeof text === 'function' ? text(header) : (header.textContent || ''));
  if (headerClean === want) return true;
  if (matches(headerClean, want, wNorm, wantDigits)) return true;
  if (want && (headerClean.includes(want) || headerClean.startsWith(want))) return true;
  if (wNorm && wNorm.length >= 2 && headerClean.replace(/[^a-z0-9]/g, '').includes(wNorm)) return true;
  if (wantDigits && wantDigits.length >= 7) {
    const hDigits = headerClean.replace(/\\D/g, '');
    if (hDigits && (hDigits === wantDigits || hDigits.endsWith(wantDigits) || wantDigits.endsWith(hDigits) || hDigits.includes(wantDigits))) {
      return true;
    }
  }
  return false;
})()`

/**
 * Self-contained expression yielding the chat-list row whose title refers to
 * `chatId`, or null. Used both to detect a row and to measure it for a real
 * click.
 *
 * Reads the title through {@link ROW_TITLE_LOOKUP} rather than a bare
 * `querySelector`, and that is load-bearing rather than tidy: matching a row by
 * a title that read as "2 unread messagesAnas" against the name "Anas" fails
 * every way `matches` can compare them, so those chats could not be navigated to
 * at all — and since every send navigates first, nothing sent to them arrived.
 *
 * Exported for the DOM tests, alongside {@link SCRAPE_ROWS}.
 */
export const FIND_ROW_EXPR = (chatId: string): string => `(() => {
  ${CLEAN_NAME}
  const raw = ${JSON.stringify(chatId)};
  const want = clean(raw);
  if (!want) return null;
  const wantDigits = raw.replace(/\\D/g, '');
  const wNorm = want.replace(/[^a-z0-9]/g, '');
  ${NAME_MATCHES}
  ${ROW_TITLE_LOOKUP}
  for (const r of $$(${JSON.stringify(SEL.row)})) {
    const titleEl = titleIn(r);
    if (!titleEl) continue;
    if (matches(clean(nameIn(titleEl)), want, wNorm, wantDigits)) return r;
  }
  return null;
})()`

/**
 * What the in-page scrape returns. `mediaCached` means "you already have this
 * message's picture/voice bytes, so they were deliberately left out of the
 * payload" — see {@link WhatsAppAdapter.attachCachedMedia}.
 */
interface ScrapedMessage extends ChatMessage {
  mediaCached?: boolean
}

/**
 * Open one message's own action menu, as in-page source.
 *
 * Three things about this script are deliberate:
 *
 *  1. It locates the row by WhatsApp's own `data-id`, the same value the
 *     scrape stored as `ChatMessage.id`, so an id always resolves back to the
 *     row it came from. A synthesized content key (`wa-…`) names a *kind* of
 *     message, not one row, and is refused outright — a mis-aimed delete is the
 *     one mistake SyncPaws cannot undo.
 *  2. Hover is dispatched as a full pointer/mouse sequence rather than
 *     `mouseenter` alone. React's synthetic hover is driven by `mouseover`, and
 *     WhatsApp's chevron only exists in the layout once it has fired.
 *  3. Right-click is kept as a second route to the same menu. The hover chevron
 *     is what the user sees in the real app, but it is not always reachable by
 *     synthetic events, and the context menu carries the same Delete/Edit items.
 *
 * Module-level and exported so it can be executed against a real DOM in tests —
 * it is the string that actually ships, and what it refuses to do is as much a
 * part of the contract as what it does.
 */
export function waMenuScript(opts: {
  chatId: string
  messageId: string
  /** Normalised labels that identify the menu item to press. */
  words: readonly string[]
}): string {
  return `const main = document.querySelector('#main') || document.querySelector('[data-testid="conversation-panel-wrapper"]');
     if (!main) return { ok: false, error: 'The conversation is not open in WhatsApp.' };
     if (!(${OPEN_CHAT_EXPR(opts.chatId)})) return { ok: false, error: 'A different chat is open in WhatsApp.' };

     const want = ${JSON.stringify(opts.messageId)};
     if (!/^(true|false)_/.test(want)) {
       return { ok: false, error: 'SyncPaws cannot pin this message to a row on the page, so it will not risk touching it.' };
     }

     const findByDataId = (id) => {
       const nodes = document.querySelectorAll('[data-id]');
       for (const el of nodes) if (el.getAttribute('data-id') === id) return el;
       return null;
     };
     const bubbleFor = (id) => {
       const el = findByDataId(id);
       return el ? (el.closest('.message-out, .message-in') || el) : null;
     };
     const rectOf = (el) => { const r = el.getBoundingClientRect(); return { x: r.left, y: r.top, h: r.height }; };

     const row = bubbleFor(want);
     if (!row) return { ok: false, error: 'That message is not on screen in WhatsApp right now.' };
     // Anchored where the row was when we found it. Every route below clicks
     // something measured from this row, so if the thread shifts underneath us
     // — a new message, a scroll — the coordinates are aimed at whatever moved
     // into that spot, which may be someone else's message.
     const anchor = rectOf(row);
     const stable = () => {
       const el = bubbleFor(want);
       if (!el) return true;
       const r = rectOf(el);
       return Math.abs(r.x - anchor.x) < 2 && Math.abs(r.y - anchor.y) < 2 && Math.abs(r.h - anchor.h) < 2;
     };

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
     const hover = (el) => {
       const pt = centerOf(el) || { x: 0, y: 0 };
       for (const t of ['pointerover', 'pointerenter', 'mouseover', 'mouseenter', 'mousemove']) fire(el, t, pt);
     };
     const press = (el) => {
       const pt = centerOf(el) || { x: 0, y: 0 };
       for (const t of ['pointerover', 'mouseover', 'pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click']) fire(el, t, pt);
     };

     // WhatsApp wraps menu labels in nested spans and appends shortcut hints,
     // so compare on letters and single spaces rather than on raw text.
     const norm = (s) => (s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
     const WORDS = ${JSON.stringify(opts.words)};
     const findItem = () => {
       const nodes = document.querySelectorAll(${JSON.stringify(MENU_ITEM)});
       for (const el of nodes) {
         if (!visible(el)) continue;
         if (WORDS.indexOf(norm(el.textContent)) >= 0) return el;
       }
       return null;
     };

     // Route 1 — the hover chevron, which is what the real app shows.
     hover(row);
     const chevron = await waitUntil(() => pick(${JSON.stringify(MESSAGE_CHEVRON)}, row), 700, 40);
     let item = null;
     if (chevron) {
       if (!stable()) return { ok: false, error: 'The conversation moved while SyncPaws was reaching for this message, so it stopped.' };
       press(chevron);
       item = await waitUntil(findItem, 900, 40);
     }

     // Route 2 — right-click. One event instead of reveal-then-click, and it
     // opens the same set of actions.
     if (!item) {
       if (!stable()) return { ok: false, error: 'The conversation moved while SyncPaws was reaching for this message, so it stopped.' };
       const pt = centerOf(row) || { x: 0, y: 0 };
       try {
         row.dispatchEvent(new MouseEvent('contextmenu', {
           bubbles: true, cancelable: true, view: window, composed: true,
           clientX: pt.x, clientY: pt.y, button: 2
         }));
       } catch (e) {}
       item = await waitUntil(findItem, 1000, 40);
     }

     if (!item) return { ok: false, error: 'WhatsApp did not offer its message menu. Open the chat in WhatsApp and try again.' };
     press(item);
     return { ok: true, opened: true };`
}

/**
 * Answer WhatsApp's "delete for everyone / delete for me" question, as in-page
 * source.
 *
 * Only the button the user actually asked for is pressed — if the build offers
 * the narrower option alone, the action reports why rather than quietly doing
 * something else that happens to contain the same word. Success is the bubble
 * leaving WhatsApp's own DOM, never the keystroke that was meant to cause it.
 */
export function waDeleteConfirmScript(opts: { messageId: string; forEveryone: boolean }): string {
  return `const findById = (id) => { const nodes = document.querySelectorAll('[data-id]');
     for (const el of nodes) if (el.getAttribute('data-id') === id) return el; return null; };
   const bubbleFor = (id) => { const el = findById(id); return el ? (el.closest('.message-out, .message-in') || el) : null; };
   const want = ${JSON.stringify(opts.messageId)};
   const norm = (s) => (s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
   const byWord = (word) => {
     const nodes = document.querySelectorAll(${JSON.stringify(MENU_ITEM)});
     for (const el of nodes) {
       if (!visible(el)) continue;
       if (norm(el.textContent) === word) return el;
     }
     return null;
   };
   const fire = (el) => {
     const c = centerOf(el) || { x: 0, y: 0 };
     for (const t of ['pointerover', 'mouseover', 'pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click']) {
       try { el.dispatchEvent(new MouseEvent(t, { bubbles: true, cancelable: true, view: window, composed: true, clientX: c.x, clientY: c.y, button: 0, buttons: (t === 'mousedown') ? 1 : 0 })); } catch (e) {}
     }
   };
   const WANT_WORD = ${JSON.stringify(opts.forEveryone ? 'delete for everyone' : 'delete for me')};
   const OTHER_WORD = ${JSON.stringify(opts.forEveryone ? 'delete for me' : '')};

   const target = await waitUntil(() => byWord(WANT_WORD), 2500, 50);
   if (!target) {
     if (OTHER_WORD && await waitUntil(() => byWord(OTHER_WORD), 150, 50)) {
       return { ok: false, error: 'WhatsApp only lets this one be deleted for you — it is past the window for everyone.' };
     }
     // No dialog at all: this build (or this message) deletes in one step.
     if (await waitUntil(() => !bubbleFor(want), 1200, 60)) return { ok: true };
     return { ok: false, error: 'WhatsApp did not ask to confirm, and the message is still there.' };
   }
   fire(target);
   if (await waitUntil(() => !bubbleFor(want), 5000, 80)) return { ok: true };
   return { ok: false, error: 'WhatsApp did not remove the message. Nothing was deleted here.' };`
}

/**
 * Confirm an edit landed, as in-page source.
 *
 * The bubble's own text is the evidence: WhatsApp renders the new body into the
 * same `data-id` row, so waiting for it to hold `next` is a statement about the
 * message rather than about the Enter key that was pressed at it.
 */
export function waEditVerifyScript(opts: { messageId: string; next: string }): string {
  return `const want = ${JSON.stringify(opts.messageId)};
   const next = ${JSON.stringify(opts.next)};
   const findByDataId = (id) => { const nodes = document.querySelectorAll('[data-id]');
     for (const el of nodes) if (el.getAttribute('data-id') === id) return el; return null; };
   const held = () => {
     const el = findByDataId(want);
     return !!(el && (el.textContent || '').includes(next));
   };
   return Boolean(await waitUntil(held, 5000, 80));`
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

  /**
   * Older messages read back per chat, oldest first.
   *
   * Held here rather than in the popup because the popup *replaces* its list
   * with each poll's payload — bar the optimistic sends it is still reconciling
   * — so history that lived only in the renderer would be wiped by the next
   * scrape, 1.2 seconds later. Returning the merged thread from every read is
   * what makes loaded history stay loaded.
   */
  private historyCache = new Map<string, ChatMessage[]>()

  /**
   * Chats whose scroll-back walk has run.
   *
   * The walk takes seconds and scrolls the user's own thread, so it happens once
   * per chat per launch rather than once per poll. Cleared again if the walk gave
   * up before it could report anything, so a chat opened while a send was busy
   * still gets its history on a later attempt.
   */
  private historyWalked = new Set<string>()

  /** The walk in flight, so a poll storm cannot start a second one. */
  private historyWalk: Promise<void> | null = null

  /**
   * Last scrape diagnosis logged per chat, so a poll that reports the same
   * problem every second says it once. Keyed by the whole diagnosis, not by
   * chat: a chat that breaks *differently* has something new to say.
   */
  private lastScrapeDiag = new Map<string, string>()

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

    // A popup keystroke must never get in front of a send. Both drive WhatsApp's
    // *same* sidebar search box on the page's single main thread, so a search
    // landing first makes every step of the send queue behind it — which is what
    // turned an instant send into a multi-second one. So the search yields first.
    //
    // It then runs *regardless* of whether the send finished. Bailing out here
    // would have been cheaper, but an empty array is not "deferred" to the popup —
    // it is "no contact matches", and the user would watch their results vanish
    // mid-send with no way to tell the two apart. A late answer beats a wrong one.
    await this.waitForSendIdle(1500)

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
    const now = Date.now()
    return this.dedupe(rows).map((row) => this.rowToResult(row, now))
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
    return this.rowsToResults(rows)
  }

  /**
   * Every chat in the user's WhatsApp, by scrolling past what the virtualised
   * list has mounted.
   *
   * This is the answer to "I only see five contacts": `getRecentChats` is capped
   * by the ~60 rows WhatsApp keeps in the DOM, so on a real account it returns
   * the top of the list and there is no way to ask for more. Walking the list is
   * the only way to see the rest.
   */
  override async getAllContacts(opts: AllContactsOptions = {}): Promise<SearchResult[]> {
    const max = Math.min(Math.max(1, opts.max ?? ALL_CONTACTS_MAX), ALL_CONTACTS_MAX)
    if (!(await this.isLoggedIn())) return []

    // A walk scrolls the user's own chat list for several seconds — every send
    // waiting behind it. Yield first; and if a send is *already* running, hand
    // back the shallow list instead of queueing: a short list now is what the
    // user can act on, and the next walk will pick up the rest.
    await this.waitForSendIdle(1500)
    if (this.isSending()) return this.getRecentChats(max)

    const rows = await this.walkChatList<RawRow>({
      step: IN_PAGE_SCROLL_STEP(SCROLL_ROOTS, SEL.row, SCRAPE_ROWS(VIEWPORT_ROWS, false), CHAT_WALK_SETTLE_MS),
      restore: (top) => IN_PAGE_SCROLL_RESTORE(SCROLL_ROOTS, top),
      max,
      timeoutMs: ALL_CONTACTS_TIMEOUT_MS,
      // Batches are converted as they arrive so the popup can fill in during the
      // walk. Their timestamps come from the rows found so far, which is the same
      // reading the final list gets — only over a shorter list.
      onProgress: (batch) => opts.onBatch?.(this.rowsToResults(batch)),
      label: 'whatsapp: all contacts'
    })
    return this.rowsToResults(rows)
  }

  /**
   * Chat-list rows → results, with real timestamps read from each row's own
   * label.
   *
   * This used to fabricate `now - i * 60_000`, which put *every* WhatsApp row
   * within a few minutes of now — so in the merged cross-platform list a WhatsApp
   * chat from last month permanently outranked an Instagram chat messaged this
   * morning, whose times come from a real API. The order the user saw was
   * therefore "all of WhatsApp, then everyone else", which is the opposite of
   * "recent ones on top".
   *
   * `resolveChatListTimes` returns the parsed time wherever a label yielded one,
   * and — only for a row we could not read — a position anchored to a *readable
   * neighbour*. An unreadable label can therefore never claim recency, which is
   * the property the old code violated.
   */
  private rowsToResults(rows: readonly RawRow[]): SearchResult[] {
    const times = resolveChatListTimes(
      rows.map((row) => row.time),
      Date.now()
    )
    return rows.map((row, i) => {
      const name = stripUnreadBadge(row.name)
      return this.buildResult({
        chatId: stripUnreadBadge(row.chatId),
        name,
        // A preview equal to the name is not a preview — it is what the row's
        // second line degrades to when the badge was read as the title and the
        // name was left to be mistaken for the message. Dropping it is honest
        // about having no preview rather than showing the contact to themselves.
        subtitle: row.subtitle && row.subtitle !== name ? row.subtitle : undefined,
        avatarUrl: row.avatarUrl || undefined,
        unread: row.unread,
        matchScore: 1,
        lastActivityAt: times[i]
      })
    })
  }

  /**
   * Fetch the conversation thread, including as much of its history as has been
   * read back so far.
   *
   * Every early return here used to be a bare `[]`, and that is the worst
   * possible answer for a reader: the controller treats an empty list as "no
   * change" and re-serves its cache, so a scrape that never ran, a chat that was
   * never open, and a conversation with nothing in it were all the same silent
   * nothing. A message that does not arrive must say *why*, at least in the log,
   * or there is nothing to act on.
   */
  override async getChatMessages(chatId: string, limit = 35): Promise<ChatMessage[]> {
    if (!(await this.isLoggedIn())) {
      // Warn, not debug: this is not a transient state to be filtered out of the
      // log by default. A signed-out session produces an empty thread forever, and
      // it is one of the few failures that looks exactly like "my messages are not
      // showing up" while nothing else in the app reports anything wrong.
      //
      // Said once per run of being signed out, through the same de-duplicating map
      // the scrape diagnosis uses — a poll that reports the same condition every
      // second is a warning nobody reads — and a successful read replaces the
      // signature, so signing back in and out again speaks up again.
      if (this.lastScrapeDiag.get(chatId) !== 'not-signed-in') {
        this.lastScrapeDiag.set(chatId, 'not-signed-in')
        this.log.warn(`whatsapp: no messages read for ${chatId} — the account is not signed in`)
      }
      return []
    }

    // The mini-chat polls this roughly once a second. A send is the one thing the
    // user is actually waiting on, so it gets the page to itself: stand down while
    // one is in flight rather than queueing a heavy scrape in front of its steps.
    // Returning empty is safe — the controller falls back to its message cache and
    // the popup keeps rendering exactly what it already had.
    await this.waitForSendIdle(3000)
    if (this.isSending()) {
      this.log.debug('whatsapp: no messages read — a send holds the page')
      return []
    }

    try {
      const open = await this.chatIsOpen(chatId)
      if (!open) {
        // Opening a chat drives the same search box a send needs; never race it.
        if (this.isSending()) {
          this.log.debug(`whatsapp: no messages read — send started while opening ${chatId}`)
          return []
        }
        await this.navigateToChat(chatId)
      }
    } catch (err) {
      this.log.warn(`whatsapp: could not open ${chatId} to read its messages`, err)
      return []
    }

    const scraped = await this.run<ScrapedMessage[]>(this.scrapeMessagesScript(chatId, limit), {
      fallback: [] as ScrapedMessage[],
      degradeOnError: false,
      label: 'whatsapp: getChatMessages'
    })

    // Ask the page what it made of that pass. This is the only account of a read
    // that came back empty or short — a bubble the parser ate, a guard that
    // refused, a voice note whose audio never reached the DOM all leave no other
    // trace — and it is what makes "my messages are not showing up" actionable
    // instead of a report with nothing attached to it.
    await this.reportScrapeDiag(chatId, scraped.length)

    const live = this.attachCachedMedia(scraped)
    if (scraped.length > 0) this.scheduleHistoryWalk(chatId)
    return this.withHistory(chatId, live)
  }

  /**
   * Delete one message.
   *
   * Success is only reported on evidence — the bubble is gone from WhatsApp's
   * own DOM — never on "the menu item was clicked". A click that lands on a
   * mis-aimed row is exactly the failure this guards, and reporting it as done
   * would be the worst possible answer.
   */
  override async deleteMessage(
    chatId: string,
    messageId: string,
    forEveryone: boolean
  ): Promise<MessageActionResult> {
    if (!(await this.isLoggedIn())) {
      return { ok: false, error: 'WhatsApp is not signed in.' }
    }
    // Opening a menu drives the same page a send needs; a send is what the user
    // is actually waiting on, so it keeps the page to itself.
    await this.waitForSendIdle(3000)
    if (this.isSending()) {
      return { ok: false, error: 'A message is being sent — try again in a moment.' }
    }

    return this.withSendPriority(async () => {
      try {
        if (!(await this.chatIsOpen(chatId))) {
          await this.navigateToChat(chatId)
          if (!(await this.awaitChatOpen(chatId, 6000))) {
            return { ok: false, error: `Could not open the chat in WhatsApp.` }
          }
        }

        const opened = await this.run<{ ok: boolean; error?: string }>(
          waMenuScript({ chatId, messageId, words: ['delete', 'delete message'] }),
          { fallback: { ok: false, error: 'WhatsApp did not respond.' }, degradeOnError: false, label: 'whatsapp: open message menu' }
        )
        if (!opened.ok) return { ok: false, error: opened.error }

        // WhatsApp asks which delete you meant. Pick the one the user asked for;
        // if the build only offers the narrower one, say so rather than quietly
        // doing something else with the same word in it.
        const outcome = await this.run<{ ok: boolean; error?: string }>(
          waDeleteConfirmScript({ messageId, forEveryone }),
          { fallback: { ok: false, error: 'WhatsApp did not respond.' }, degradeOnError: false, label: 'whatsapp: delete message' }
        )

        if (outcome.ok) this.log.info(`deleted a message in ${chatId}`)
        else this.log.debug(`did not delete a message in ${chatId}: ${outcome.error}`)
        return outcome
      } catch (err) {
        this.log.warn(`whatsapp: could not delete a message in ${chatId}`, err)
        return { ok: false, error: 'Something went wrong while deleting. Nothing was removed.' }
      }
    })
  }

  /**
   * Rewrite an already-sent message.
   *
   * Two steps, because WhatsApp's own edit flow is two steps: choosing *Edit
   * message* puts the old text into WhatsApp's composer, and submitting it is a
   * send. The first step is the atomic menu script; the second goes through the
   * ordinary composer. Verification is on the outcome — the bubble's own text
   * changing — not on the keystrokes in between.
   */
  override async editMessage(
    chatId: string,
    messageId: string,
    text: string
  ): Promise<MessageActionResult> {
    const next = text.trim()
    if (!next) return { ok: false, error: 'An edited message cannot be empty.' }
    if (!(await this.isLoggedIn())) {
      return { ok: false, error: 'WhatsApp is not signed in.' }
    }
    await this.waitForSendIdle(3000)
    if (this.isSending()) {
      return { ok: false, error: 'A message is being sent — try again in a moment.' }
    }

    return this.withSendPriority(async () => {
      try {
        if (!(await this.chatIsOpen(chatId))) {
          await this.navigateToChat(chatId)
          if (!(await this.awaitChatOpen(chatId, 6000))) {
            return { ok: false, error: 'Could not open the chat in WhatsApp.' }
          }
        }

        const opened = await this.run<{ ok: boolean; error?: string }>(
          waMenuScript({ chatId, messageId, words: ['edit', 'edit message'] }),
          { fallback: { ok: false, error: 'WhatsApp did not respond.' }, degradeOnError: false, label: 'whatsapp: open edit menu' }
        )
        if (!opened.ok) return { ok: false, error: opened.error }

        // WhatsApp pre-fills its composer with the message being edited. That is
        // the only thing that tells us the menu item took, and it is worth
        // waiting for: typing into a composer that is *not* in edit mode would
        // send a brand new message instead of changing this one.
        const inEditMode = await this.run<boolean>(
          `const el = pick(${this.q(SEL.composer)});
           if (!el) return false;
           return Boolean(await waitUntil(() => readField(el).trim().length > 0, 3000, 50));`,
          { fallback: false, degradeOnError: false, label: 'whatsapp: awaiting edit mode' }
        )
        if (!inEditMode) {
          // Put the menu away rather than leaving the chat with a stray open menu.
          await this.pressKey('Escape')
          return { ok: false, error: 'WhatsApp did not open that message for editing.' }
        }

        const typed = await this.fillField({
          selectors: SEL.composer,
          text: next,
          timeoutMs: 4000,
          label: 'whatsapp: edit message text'
        })
        if (!typed) {
          await this.pressKey('Escape')
          return { ok: false, error: 'Could not put the new text into WhatsApp’s message box.' }
        }
        await this.pressKey('Enter')

        const applied = await this.run<boolean>(
          waEditVerifyScript({ messageId, next }),
          { fallback: false, degradeOnError: false, label: 'whatsapp: verify edit' }
        )

        if (applied) this.log.info(`edited a message in ${chatId}`)
        else this.log.debug(`did not edit a message in ${chatId}`)
        return applied
          ? { ok: true }
          : { ok: false, error: 'WhatsApp did not take the change. The message is unchanged here.' }
      } catch (err) {
        this.log.warn(`whatsapp: could not edit a message in ${chatId}`, err)
        return { ok: false, error: 'Something went wrong while editing. The message is unchanged.' }
      }
    })
  }

  /**
   * The in-page half of a message read, as source text.
   *
   * A method rather than an inline literal because the scroll-back walk re-runs
   * exactly this: history is only useful if it is parsed the same way the live
   * window is, down to the message ids — those are what let the two merge rather
   * than duplicate — and two copies of a four-hundred-line parser is how they
   * drift apart.
   *
   * `limit` bounds how many bubbles are parsed, not how many are on screen; the
   * walk passes a much larger one so a step reads its whole window.
   */
  private scrapeMessagesScript(chatId: string, limit: number): string {
    const knownMedia = this.q([...this.mediaCache.keys()])

    return `const main = document.querySelector('#main') || document.querySelector('[data-testid="conversation-panel-wrapper"]') || document.querySelector('div[role="region"][aria-label*="Chat" i]');
       if (!main) { window.__spScrapeDiag = { reason: 'no-conversation-pane' }; return []; }

       // Never scrape an unrelated open chat. This guard used to be a separate
       // host-side check immediately before the scrape — which left a window in
       // which a concurrent navigation could swap the conversation *after* the
       // check passed and *before* the read, returning another person's messages
       // as if they were this chat's. Asserting it inside the same script closes
       // that window and saves a round trip on every poll.
       if (!(${OPEN_CHAT_EXPR(chatId)})) { window.__spScrapeDiag = { reason: 'another-chat-open', want: ${JSON.stringify(chatId)} }; return []; }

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

       // Check if current chat is a group chat; in 1:1 chats author labels are never rendered
       const isGroupChat = ${this.q(chatId)}.includes('@g.us') || (() => {
         const header = main.querySelector('header');
         if (!header) return false;
         return !!header.querySelector('[data-testid="group-chat-pfp"]') || !!header.querySelector('span[title*=", "]');
       })();

       const rawMessageNodes = Array.from(main.querySelectorAll('div.message-out, div.message-in, div[data-id^="true_"], div[data-id^="false_"], [data-testid="msg-container"]'));
        const rows = [];
        const seenNodes = new Set();
        for (const node of rawMessageNodes) {
          const msgEl = node.closest('.message-out, .message-in, [data-id^="true_"], [data-id^="false_"]') || node;
          const parentMsg = msgEl.parentElement?.closest('.message-out, .message-in, [data-id^="true_"], [data-id^="false_"]');
          if (parentMsg && parentMsg !== msgEl) continue;
          if (!seenNodes.has(msgEl)) {
            seenNodes.add(msgEl);
            rows.push(msgEl);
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

        /**
         * Bubbles that yielded nothing readable, and why.
         *
         * Reported back through the page's own __spScrapeDiag global rather than
         * swallowed, because a message that vanishes without a trace is
         * indistinguishable from a message that never arrived — which is exactly
         * how a whole category of inbound messages (documents, videos, locations,
         * and any text whose selector has moved) stayed invisible with nothing to
         * go on.
         */
        const dropped = [];

        /**
         * Voice notes whose audio could not be read.
         *
         * WhatsApp Web builds the blob source for a voice note lazily, so a note
         * the user has never played may have no audio element at all — and the
         * popup then falls back to driving WhatsApp's own play button, which is a
         * different experience (no seeking, no speed, and it depends on that
         * hidden view being able to make sound). That fallback is silent by
         * design, which made "I cannot hear voice notes" impossible to tell apart
         * from "the bytes were read and something downstream ate them". Counted
         * here so the host can say which.
         *
         * (No backticks in this block: it is inside a template literal, where a
         * backtick ends the string. Comments are not exempt.)
         */
        const voiceMiss = [];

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
          const isOutFromId = fullId.startsWith('true_');
          const isInFromId = fullId.startsWith('false_');
          const skipMedia = !!fullId && knownMedia.has(fullId);

          // Definitive outgoing determination:
          // In WhatsApp Web, .message-out is ALWAYS sent by user (right side, green).
          // .message-in is ALWAYS received from contact (left side, white).
          let isOut = false;
          if (el.classList.contains('message-out') || el.closest('.message-out') || isOutFromId) {
            isOut = true;
          } else if (el.classList.contains('message-in') || el.closest('.message-in') || isInFromId) {
            isOut = false;
          } else if (el.querySelector('[data-testid="tail-out"], [data-icon*="check"], [data-testid*="check"], [data-icon="msg-time"]')) {
            isOut = true;
          } else if (el.querySelector('[data-testid="tail-in"]')) {
            isOut = false;
          } else {
            try {
              const r = el.getBoundingClientRect();
              const mr = main.getBoundingClientRect();
              isOut = (r.left + (r.width * 0.5)) > (mr.left + (mr.width * 0.5));
            } catch (e) {
              isOut = false;
            }
          }
          const sideConfident = true;

          const pre = (el.getAttribute('data-pre-plain-text') || el.closest('[data-pre-plain-text]')?.getAttribute('data-pre-plain-text') || el.querySelector('[data-pre-plain-text]')?.getAttribute('data-pre-plain-text') || '').trim();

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
                text: qText.replace(/\\s*\\d{1,2}:\\d{2}(\\s*[AP]M)?\\s*$/i, '').trim()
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
            .replace(/(?:^|\\s)(?:1(?:\\.5)?|2)\\s*[xX\u00D7](?:\\s|$)/g, ' ')
            .replace(/\\b(?:1\\.5x|2x|1x)\\b/gi, '')
            .replace(/(?:[\\s\u00A0\u202F]|\\b)?\\d{1,2}:\\d{2}(?:[\\s\u00A0\u202F]*[AP]M)?\\s*$/i, '')
            .replace(/(?:[\\s\u00A0\u202F]|\\b)?\\d{1,2}[\\s\u00A0\u202F]*[AP]M\\s*$/i, '')
            .replace(/^\\[\\d{1,2}:\\d{2}.*?\\]\\s*.*?:/gi, '')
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
          const hasPttButton = !!el.querySelector(
            'button[aria-label*="Play" i], button[aria-label*="Pause" i], [data-icon="play"], [data-icon="pause"], [data-icon*="audio"], [data-icon*="ptt"], [data-testid*="audio"], [data-testid*="ptt"], [role="slider"], div[aria-label*="Voice" i], div[aria-label*="Audio" i], div[aria-label*="reproduzir" i]'
          );
          const hasRealSelectableText = !!el.querySelector('.selectable-text.copyable-text, span.selectable-text, span[data-lexical-text="true"]');

          // Check if body is duration-only (e.g. ":01", ":07", "0:05", "1:23")
          const isDurationOnlyText = /^(?::?\\d{1,2}(?::\\d{2})?|\\d{1,2}:\\d{2})\\s*(?:(?:1(?:\\.5)?|2)\\s*[xX\u00D7])?$/i.test(body);

          let isVoice = false;
          let audioDuration = '';

          if ((hasAudioTag || hasPttButton || isDurationOnlyText) && (!hasRealSelectableText || isDurationOnlyText)) {
            isVoice = true;
            if (isDurationOnlyText) {
              const rawDur = body.replace(/(?:^|\\s)(?:1(?:\\.5)?|2)\\s*[xX\u00D7].*$/i, '').trim();
              audioDuration = rawDur.startsWith(':') ? ('0' + rawDur) : rawDur;
            }
            body = '🎤 Voice message';
          }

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
            }

            // Bytes already captured for this note — by an earlier poll, or by
            // playVoiceNote reading them out of the page while WhatsApp had the
            // audio loaded. Deliberately checked *before* the <audio> element,
            // and not nested inside it: WhatsApp builds a note's blob source
            // lazily, so a note that has not been played has no <audio> at all,
            // and gating the cache on one existing threw away the very bytes
            // this is here to keep.
            if (!skipMedia && fullId && typeof mediaStore[fullId] === 'string') {
              audioDataUrl = mediaStore[fullId];
            } else if (!skipMedia && audioEl && audioEl.src) {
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

            // 2. Fallback: find duration text near audio controls
            if (!audioDuration) {
              const controlArea = el.querySelector('[data-icon*="audio"], [data-icon*="ptt"], [role="slider"], button[aria-label*="Play" i], button[aria-label*="Pause" i]');
              const searchRoot = controlArea ? (controlArea.closest('div[class]')?.parentElement || el) : el;
              const spans = Array.from(searchRoot.querySelectorAll('span'));
              for (const sp of spans) {
                const t = (sp.textContent || '').trim();
                if (/^\\d{1,2}:\\d{2}$/.test(t) || /^:\\d{2}$/.test(t)) {
                  audioDuration = t.startsWith(':') ? ('0' + t) : t;
                  break;
                }
              }
            }

            if (!audioDuration) audioDuration = '0:03';

            if (!audioDataUrl) voiceMiss.push(fullId || 'no-id');
          }

          // Check for Images / Stickers (EXCLUDE voice notes, avatars, and icons)
          const isSticker = !isVoice && !hasRealSelectableText && !!el.querySelector('img[data-testid="sticker-image"], div[data-icon="sticker"]');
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
            if (imgEl && (!hasRealSelectableText || el.querySelector('[data-testid="image-thumb"], [data-icon="status-v3-image"]'))) {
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
            // Nothing classified this bubble and the cleaned text came back empty.
            // This used to skip the bubble, which deleted the message from the thread
            // with no trace anywhere — so a moved selector, a document, a video or
            // a location pin all presented identically: as a message that never
            // arrived. Try the bubble's own raw text first (a selector that has
            // moved should cost formatting, not the message), then name the kind
            // from whatever the bubble still advertises about itself.
            const raw = String(el.innerText || el.textContent || '').replace(/\\s+/g, ' ').trim();
            if (raw) {
              body = raw.slice(0, 2000);
            } else {
              const label = [
                el.getAttribute('aria-label') || '',
                ...Array.from(el.querySelectorAll('[aria-label], [data-icon], [data-testid]'))
                  .slice(0, 16)
                  .map((n) => [n.getAttribute('aria-label'), n.getAttribute('data-icon'), n.getAttribute('data-testid')].join(' '))
              ].join(' ').toLowerCase();
              const kind =
                /document|\\.pdf|\\.docx?|\\.xlsx?|attachment/.test(label) ? '📄 Document'
                : /video|\\.mp4|gif/.test(label) ? '🎬 Video'
                : /live location|location|map/.test(label) ? '📍 Location'
                : /contact|vcard/.test(label) ? '👤 Contact'
                : /poll/.test(label) ? '📊 Poll'
                : /deleted/.test(label) ? '🚫 Deleted message'
                : /sticker/.test(label) ? '🏷️ Sticker'
                : '';
              if (!kind) {
                dropped.push((fullId || 'no-id') + ':' + label.slice(0, 80));
                continue;
              }
              body = kind;
            }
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
         } else if (isGroupChat && pre) {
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

       // What this pass actually did, for the host to read when a poll comes back
       // empty or short. A bubble that yielded nothing is the one failure that
       // leaves no other trace: it is gone from the result, and there is no error
       // anywhere to say it existed.
       window.__spScrapeDiag = {
         reason: 'ok',
         bubbles: rows.length,
         parsed: out.length,
         dropCount: dropped.length,
         dropped: dropped.slice(0, 8),
         voiceMissCount: voiceMiss.length,
         voiceMiss: voiceMiss.slice(0, 8)
       };

       return out.slice(-${Math.max(1, limit)});`
  }

  /**
   * Say what the page made of a read, when there is something worth saying.
   *
   * Every other failure in this adapter announces itself — a throw, a degraded
   * report, a `false` from a probe. A scrape that ran perfectly and matched
   * nothing does not, and neither does a bubble the parser ate, so "the user is
   * not seeing their messages" arrived with nothing attached to it. The scrape
   * stamps `__spScrapeDiag` on every pass precisely so this can tell those apart,
   * and the difference is the whole fix: a guard refusing says the wrong chat is
   * open, `parsed: 0` out of `bubbles: 40` says the bubble parser is eating them,
   * and a non-zero `voiceMiss` says the audio never made it into the DOM.
   *
   * Logged only when the picture changes, because this runs on a ~1s poll and a
   * warning repeated every second is a warning nobody reads. The signature is
   * the whole diagnosis, so a chat that stays broken stays quiet and one that
   * breaks differently speaks up.
   */
  private async reportScrapeDiag(chatId: string, read: number): Promise<void> {
    const diag = await this.run<Record<string, unknown> | null>(
      `return window.__spScrapeDiag || null;`,
      { fallback: null, degradeOnError: false, timeoutMs: 3000, label: 'whatsapp: scrape diagnosis' }
    )
    if (!diag) {
      // No stamp at all: the script never reached its own first line, so the
      // round trip failed rather than the page being empty.
      this.log.warn(`whatsapp: read of ${chatId} returned ${read} and the page was not reached`)
      return
    }

    const refused = diag.reason !== 'ok'
    const bubbles = Number(diag.bubbles) || 0
    const parsed = Number(diag.parsed) || 0
    const dropCount = Number(diag.dropCount) || 0
    const voiceMiss = Number(diag.voiceMissCount) || 0

    const signature = JSON.stringify(diag)
    if (this.lastScrapeDiag.get(chatId) === signature) return
    this.lastScrapeDiag.set(chatId, signature)

    if (refused) {
      this.log.warn(`whatsapp: read of ${chatId} refused by the page — ${signature}`)
    } else if (bubbles > 0 && parsed < bubbles) {
      this.log.warn(
        `whatsapp: ${chatId} read ${parsed} of ${bubbles} bubbles ` +
          `(${bubbles - parsed} lost, ${dropCount} named as unreadable) — ${signature}`
      )
    } else if (voiceMiss > 0) {
      // Not a failure — the popup falls back to WhatsApp's own player — but it is
      // the difference between the good tier and the tolerable one, and the only
      // way to know it is happening at all.
      this.log.info(
        `whatsapp: ${chatId} has ${voiceMiss} voice note(s) with no audio in the page; ` +
          `they will play through WhatsApp instead`
      )
    } else {
      this.log.debug(`whatsapp: read ${parsed} messages from ${chatId}`)
    }
  }

  /**
   * Fold the history read back so far in front of this poll's live window.
   *
   * Merged by message id, and the live window wins: those ids come from
   * WhatsApp's own `data-id`, so a message the walk found and the live read found
   * again is one message, and the live copy is the one carrying the current
   * status tick.
   */
  private withHistory(chatId: string, live: ChatMessage[]): ChatMessage[] {
    const older = this.historyCache.get(chatId)
    if (!older || older.length === 0) return live
    const liveIds = new Set(live.map((message) => message.id))
    const carried = older.filter((message) => !liveIds.has(message.id))
    if (carried.length === 0) return live
    return [...carried, ...live]
  }

  /**
   * Start reading a chat's history back, once, in the background.
   *
   * Deliberately not awaited by the read that triggers it. The walk takes
   * seconds and scrolls the user's own thread, and the caller is a poll that has
   * to answer in milliseconds — so the live window is returned immediately and
   * history appears through {@link withHistory} on a later poll. That also means
   * the walk can never be the reason a first paint is late.
   */
  private scheduleHistoryWalk(chatId: string): void {
    if (this.historyWalked.has(chatId) || this.historyWalk) return
    this.historyWalked.add(chatId)
    this.historyWalk = this.walkHistory(chatId)
      .catch((err) => {
        this.log.debug('whatsapp: history walk failed', err)
      })
      .finally(() => {
        this.historyWalk = null
      })
  }

  /**
   * Scroll the thread back, reading each window on the way, until it runs out or
   * the budget does.
   *
   * `historyWalked` is released on every early exit that produced no history, so
   * a walk that stood down for a send gets its chance on a later poll rather than
   * being lost for the rest of the session.
   */
  private async walkHistory(chatId: string): Promise<void> {
    // A walk scrolls the thread the user is typing into. Yield to a send in
    // flight exactly as the chat-list walk does, and hand back if one starts.
    await this.waitForSendIdle(1500)
    if (this.isSending()) {
      this.historyWalked.delete(chatId)
      return
    }

    const seen = new Set<string>()
    /** One batch per step, newest window first; reversed at the end. */
    const batches: ChatMessage[][] = []
    let idleSteps = 0
    const deadline = Date.now() + HISTORY_WALK_TIMEOUT_MS

    try {
      for (;;) {
        if (this.isSending()) break
        if (Date.now() > deadline) break

        const step = await this.run<ScrollBackStep | null>(
          IN_PAGE_SCROLL_BACK_STEP(
            CHAT_SCROLL_ROOTS,
            MESSAGE_ROWS,
            this.scrapeMessagesScript(chatId, HISTORY_STEP_WINDOW),
            CHAT_WALK_SETTLE_MS
          ),
          { fallback: null, degradeOnError: false, timeoutMs: 9000, label: 'whatsapp: history step' }
        )
        if (!step || !Array.isArray(step.rows)) break

        const batch: ChatMessage[] = []
        for (const message of this.attachCachedMedia(step.rows as ScrapedMessage[])) {
          if (!message.id || seen.has(message.id)) continue
          seen.add(message.id)
          batch.push(message)
        }

        if (batch.length > 0) {
          batches.push(batch)
          idleSteps = 0
          this.historyCache.set(chatId, this.flattenHistory(batches))
        } else {
          idleSteps += 1
        }

        if (seen.size >= HISTORY_MAX_MESSAGES) break
        if (idleSteps >= HISTORY_IDLE_STEPS) break
        // Parked at the top with nothing prepended: the thread has no more.
        if (step.atTop && batch.length === 0) break
      }
    } finally {
      // The walk has been driving the user's own conversation. Leaving it scrolled
      // up into last month, in a window they may be looking at, is a visible bug
      // rather than a tidy-up detail — the same reason the chat-list walk restores
      // its offset.
      await this.run<void>(IN_PAGE_SCROLL_BOTTOM(CHAT_SCROLL_ROOTS), {
        fallback: undefined,
        degradeOnError: false,
        label: 'whatsapp: history restore'
      })
    }

    if (batches.length === 0) {
      this.historyWalked.delete(chatId)
      this.log.debug(`whatsapp: no history read back for ${chatId}`)
    } else {
      this.log.info(`whatsapp: read ${seen.size} messages back for ${chatId}`)
    }
  }

  /**
   * Steps are gathered newest-window-first and each window is already in reading
   * order, so the thread is the batches reversed. Trimmed from the front, which
   * drops the *oldest* messages and keeps the cap from ever cutting a window the
   * user is looking at.
   */
  private flattenHistory(batches: readonly ChatMessage[][]): ChatMessage[] {
    const ordered = batches.slice().reverse().flat()
    return ordered.length > HISTORY_MAX_MESSAGES
      ? ordered.slice(ordered.length - HISTORY_MAX_MESSAGES)
      : ordered
  }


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

    while (this.activeNavPromise) {
      try {
        await this.activeNavPromise
      } catch {
        // ignore errors from previous nav
      }
      if (await this.chatIsOpen(chatId)) return
    }

    const runNav = async (): Promise<void> => {
      // 1. FAST PATH — the target may already be rendered in the chat list. One
      //    round trip both decides *and* measures it: `clickElement` evaluates the
      //    row expression, and returns false when it finds nothing. The previous
      //    separate existence probe meant this (heaviest) DOM query ran twice on
      //    every send, and paid a round trip to be told "no".
      //
      //    `timeoutMs: 0` is deliberate and load-bearing: clickElement waits for
      //    the element until its timeout, and this is a *probe*, not a wait. A
      //    positive value here — even 1 — buys a 25ms poll tick to be told what
      //    it already knows, on every send, in the common case where the row
      //    simply is not in the DOM (WhatsApp's list is virtualised). Zero is
      //    "evaluate once, do not spin": exactly the old semantics, minus the
      //    tick.
      if (await this.clickElement(FIND_ROW_EXPR(chatId), { timeoutMs: 0, label: 'whatsapp: click visible chat' })) {
        if (await this.awaitChatOpen(chatId, 2500)) return
      }

      // 2. SEARCH PATH — focus WhatsApp's sidebar search box and search the target.
      //    The 80ms pause lives inside resetSearch so the clear has been processed
      //    before we type, without costing a separate round trip.
      await this.resetSearch(80)

      const typed = await this.fillField({
        selectors: SEL.searchBox,
        text: chatId,
        timeoutMs: 4000,
        label: 'whatsapp: search box'
      })
      if (!typed) throw new Error('WhatsApp search box not available')

      // WhatsApp's React / Lexical search handler only runs its query off a native
      // event, so the dispatch is still required — but the settle, the poll and the
      // presence check now share ONE round trip instead of one round trip per
      // attempt plus a 100ms sleep alongside each. At 40ms in-page granularity this
      // finds the row sooner than the old 100ms cadence ever could.
      const found = await this.run<boolean>(
        `const box = pick(${this.q(SEL.searchBox)});
         if (box) {
           box.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true, inputType: 'insertText', data: ${this.q(chatId)} }));
           box.dispatchEvent(new Event('change', { bubbles: true }));
         }
         return Boolean(await waitUntil(() => (${FIND_ROW_EXPR(chatId)}), 4500, 40));`,
        { fallback: false, degradeOnError: false, label: 'whatsapp: await row' }
      )

      if (!found) {
        await this.resetSearch()
        throw new Error(`WhatsApp: no chat found matching "${chatId}"`)
      }

      if (!(await this.clickElement(FIND_ROW_EXPR(chatId), { timeoutMs: 4000, label: 'whatsapp: open chat' }))) {
        await this.resetSearch()
        throw new Error(`WhatsApp: could not click chat for "${chatId}"`)
      }

      // Verify the *conversation header* actually matches before we hand the
      // composer to the caller: a click that landed on the wrong row must fail
      // loudly here rather than send the user's message to the wrong person.
      const opened = await this.awaitChatOpen(chatId, 4000)

      // Clean search box so left pane returns to normal
      await this.resetSearch()

      if (!opened) {
        // Say what the header actually showed, because this failure has two
        // causes that are indistinguishable from the sentence alone: the click
        // opened nothing, or it opened the right chat under a title this cannot
        // read. One is a click problem and the other is a selector problem, and
        // the fix for each is in a different place.
        this.log.warn(`whatsapp: ${await this.describeHeader()}`)
        throw new Error(`WhatsApp: opened chat did not match target "${chatId}"`)
      }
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
        // After attaching, WhatsApp replaces its footer with a media editor that
        // carries its own send icon — which is what `preview` is here to witness.
        // Without it the pause before submitting was a flat 600ms sleep and the
        // submit was a guess: if the editor had not rendered yet there was no
        // send button to click, so `submitComposer` fell through to Enter, which
        // the editor ignores. The image then sat unsent in a preview dialog the
        // user never saw. Given the selectors, the pause becomes a poll that
        // returns the moment the editor is really up, so the budget is only spent
        // when the attach actually is slow.
        preview: MEDIA_PREVIEW,
        sendSelector: SEL.sendButton.join(','),
        settleMs: 3000,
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

  /**
   * Send a file the user picked — a photo, a video, a document — by handing it
   * to WhatsApp's own composer and letting WhatsApp's own preview send it.
   */
  async sendMedia(chatId: string, media: OutgoingMedia): Promise<void> {
    return this.withSendPriority(async () => {
      await this.navigateToChat(chatId)
      const ok = await this.attachMediaAndSend({
        composer: SEL.composer,
        media,
        preview: MEDIA_PREVIEW,
        // The media editor and the document dialog both carry WhatsApp's own send
        // button; Enter alone does not submit either of them.
        sendSelector: SEL.sendButton.join(','),
        label: 'whatsapp'
      })
      if (!ok) throw new Error(`WhatsApp: could not send ${media.name}`)
    })
  }

  async sendVoiceNote(chatId: string, audioDataUrl: string, duration?: string): Promise<void> {
    return this.withSendPriority(() => this.runSendVoiceNote(chatId, audioDataUrl, duration))
  }

  /**
   * Send a voice note by driving WhatsApp's own microphone button.
   *
   * Two routes, in order of how good the result is:
   *
   *  1. **Push-to-talk**, which produces a real voice note — waveform, duration,
   *     working play button — because it is WhatsApp's own recorder doing the work
   *     and all SyncPaws does is stand in for the microphone.
   *  2. **Attaching the audio as a file**, which WhatsApp Web renders as a
   *     playable audio message. Worse-looking, still listenable, and it works when
   *     the recorder cannot be driven at all.
   *
   * What this deliberately no longer does is *report success* for a recording the
   * first route never actually made. The previous version pressed the mic button
   * with a single click — a press and a release in the same tick, which for a
   * push-to-talk control is a recording zero milliseconds long — and then declared
   * victory regardless. That is the shape of the reported bug exactly: a voice note
   * that would not play, and was gone from the chat on the next visit, because
   * there was never any audio in it.
   */
  private async runSendVoiceNote(chatId: string, audioDataUrl: string, durationStr?: string): Promise<void> {
    // Refuse a clip with nothing in it before touching the page. A silent
    // recording has a duration, decodes and uploads perfectly well, so both routes
    // below will happily deliver it and the user only discovers it is empty when
    // they play it back — a voice note that arrives, looks right, and has no voice.
    // Measured here rather than trusted, and reported as a failure with a reason.
    const clip = await this.probeAudioClip(audioDataUrl, 'wa-vn')
    if (!clip) {
      throw new Error('WhatsApp: the recording was empty (no audio reached the recorder)')
    }
    if (clip.peak < SILENT_PEAK) {
      this.log.warn(`wa-vn: recording is silent (peak ${clip.peak.toFixed(5)}), not sending`)
      throw new Error('WhatsApp: the recording came out silent — please record again')
    }

    await this.navigateToChat(chatId)

    // Counted before the mic is touched, because the thread is the only witness a
    // voice note has. Both of the flow's own checkpoints are unreliable in the
    // direction that matters: the send control can be legitimately absent (see
    // below), and the composer says nothing at all about an audio message. The
    // count is what turns "I could not confirm this" into "it is in the chat".
    const outgoingBefore = await this.countOutgoingBubbles(chatId)

    const recorded = await this.sendVoiceNoteViaPushToTalk({
      micExpr: PTT_BUTTON,
      sendExpr: PTT_SEND,
      audioDataUrl,
      durationStr,
      // WhatsApp's mic is press-and-hold: the release *is* the send, and no send
      // control is ever rendered for it. The full wait would be 1.2 seconds of
      // dead time after every single voice note, right at the point the user is
      // watching for their message to appear — so it is cut to a beat long enough
      // to catch a control that somehow did render, and the note itself is
      // confirmed from the thread a moment later either way.
      sendControlMs: 250,
      label: 'wa-vn'
    })
    if (recorded) return

    // Push-to-talk did not hand us a recording to confirm — and that is not the
    // same thing as nothing having been sent. WhatsApp's mic is press-and-hold,
    // so releasing it *is* the send: the note is already on its way and the send
    // control the check above waited for is never rendered. Treating a missing
    // control as a failure is what reported a delivered note as failed, and it is
    // also what made the fallback below run on top of it.
    if (outgoingBefore >= 0 && (await this.awaitNewOutgoingBubble(chatId, outgoingBefore, 7000))) {
      this.log.info('wa-vn: the release sent the note — confirmed in the thread')
      return
    }

    const outgoingAfter = await this.countOutgoingBubbles(chatId)
    if (outgoingBefore >= 0 && outgoingAfter > outgoingBefore) {
      this.log.info('wa-vn: outgoing bubble count increased — confirmed sent')
      return
    }

    this.log.warn('wa-vn: push-to-talk unavailable — attaching the audio as a file instead')
    if (!(await this.attachAudioAndSend(audioDataUrl))) {
      throw new Error('WhatsApp: the voice note could not be sent')
    }
  }

  /**
   * How many messages the user has sent in the open thread, or `-1` when the
   * page cannot answer — no `#main`, or a different chat mounted in it.
   *
   * Counts *every* outgoing bubble, not just the ones that look like voice notes.
   * That is deliberate, and it is the whole fix: this is the confirmation for a
   * push-to-talk recording, and the earlier version asked what a *settled* note
   * looks like — a play control, a waveform slider, a duration label — about a
   * note one second old. WhatsApp mounts those after it mounts the bubble, so
   * the count sat still for the entire confirmation window while the note was
   * already rendered and already on its way. The send then fell through to the
   * file route, which had nothing to send, and threw — reporting a voice note
   * the recipient had already heard as "could not be sent".
   *
   * Outgoing only, which is what makes it safe to compare: an incoming message
   * arriving mid-wait cannot create a `div.message-out`, so inbound traffic
   * cannot stand in for the user's own note no matter how busy the chat is.
   *
   * `-1` is a distinct answer from `0` and must stay that way — an unreadable
   * page and a page with no sent messages in it are different facts, and only
   * one of them is safe to compare against.
   */
  private async countOutgoingBubbles(_chatId: string): Promise<number> {
    return this.run<number>(
      `const main = document.querySelector('#main') || document.querySelector('[data-testid="conversation-panel-wrapper"]') || document.querySelector('div[role="region"][aria-label*="Chat" i]');
       if (!main) return -1;
       let n = 0;
       for (const el of main.querySelectorAll('div.message-out, div[data-id^="true_"]')) {
         // Inner quote wrappers carry the same class; only the outermost bubble is
         // a message, which is the same rule the scraper applies to its rows.
         if (el.parentElement && el.parentElement.closest('.message-out, .message-in, [data-id^="true_"], [data-id^="false_"]')) continue;
         n++;
       }
       return n;`,
      { fallback: -1, degradeOnError: false, label: 'wa-vn: count outgoing' }
    )
  }

  /**
   * Wait for the thread to show one more outgoing bubble than \`baseline\`.
   *
   * The poll runs inside the page rather than as a host-side loop, because the
   * wait is the one part of a voice-note send that is measured in seconds: a
   * round trip per tick would pay the IPC and script-parse cost of a whole
   * scrape every tick, on the thread WhatsApp is using to upload the note.
   * One round trip total, and it returns the moment the bubble appears.
   *
   * 120ms between ticks rather than 250: this is the *last* thing between the
   * user releasing the mic and seeing their note in the thread, so a quarter of
   * a second of granularity was a quarter of a second of the note looking like it
   * had not sent. The count is a bounded DOM query, cheap enough to run twice as
   * often.
   */
  private async awaitNewOutgoingBubble(
    _chatId: string,
    baseline: number,
    timeoutMs = 9000
  ): Promise<boolean> {
    return await this.run<boolean>(
      `const main = document.querySelector('#main') || document.querySelector('[data-testid="conversation-panel-wrapper"]') || document.querySelector('div[role="region"][aria-label*="Chat" i]');
       if (!main) return false;
       const count = () => {
         let n = 0;
         for (const el of main.querySelectorAll('div.message-out, div[data-id^="true_"]')) {
           if (el.parentElement && el.parentElement.closest('.message-out, .message-in, [data-id^="true_"], [data-id^="false_"]')) continue;
           n++;
         }
         return n;
       };
       return Boolean(await waitUntil(() => count() > ${baseline}, ${timeoutMs}, 120));`,
      {
        fallback: false,
        degradeOnError: false,
        timeoutMs: timeoutMs + 4000,
        label: 'wa-vn: confirm sent'
      }
    )
  }

  /**
   * Hand the audio to WhatsApp's composer as a file and send it.
   *
   * This is the same *paste onto the composer* route images take, deliberately.
   * The previous version clicked a guessed attach button (`span[data-icon='plus']`)
   * and then dropped the file on `#main`; that icon no longer exists in current
   * WhatsApp Web, so `clickElement` timed out and the whole send threw before the
   * drop ever ran — the fallback that existed to rescue a failed recording was
   * itself the reason no voice note arrived. Worse, when the drop *did* fire it
   * produced nothing checkable, and the send was reported as successful anyway.
   *
   * So: one proven mechanism, and a preview to verify it against. WhatsApp only
   * renders its media editor once it has genuinely accepted the file, which makes
   * "the editor appeared" the honest precondition for submitting, and "the editor
   * went away" the honest proof that the submit worked.
   *
   * The file is built inside the page straight from the data URL; nothing is ever
   * written to disk.
   */
  private async attachAudioAndSend(audioDataUrl: string): Promise<boolean> {
    const pasted = await this.run<boolean>(
      `const file = await fileFromDataUrl(${this.q(audioDataUrl)}, 'voice-message.webm', 'audio/webm');
       if (!file) return false;
       const c = await waitFor(() => pick(${this.q(SEL.composer)}), 6000);
       if (!c) return false;
       focusField(c);
       if (!pasteFile(c, file)) return false;
       return Boolean(await waitUntil(() => pick(${this.q(MEDIA_PREVIEW)}), 4000, 60));`,
      { fallback: false, degradeOnError: false, label: 'wa-vn: attach audio' }
    )
    if (!pasted) {
      this.log.warn('wa-vn: WhatsApp did not take the audio file')
      return false
    }

    await this.submitComposer(SEL.sendButton.join(','))

    // The editor going away is the proof, and it is the only one available here:
    // the composer is empty either way for an attachment, so unlike a text send it
    // cannot witness anything. Without this the fallback reported success purely
    // because it had clicked something.
    const sent = await this.run<boolean>(
      `return Boolean(await waitUntil(() => !pick(${this.q(MEDIA_PREVIEW)}), 4000, 80));`,
      { fallback: false, degradeOnError: false, label: 'wa-vn: confirm audio sent' }
    )
    if (sent) this.log.info('wa-vn: audio sent as a file attachment')
    else this.log.warn('wa-vn: the audio preview never closed — nothing was sent')
    return sent
  }

  async playVoiceNote(chatId: string, messageId?: string, _text?: string): Promise<boolean> {
    return this.withSendPriority(async () => {
      await this.navigateToChat(chatId)
      const started = await this.run<boolean>(
        `const BTN = '[data-icon="audio-play"], [data-icon="ptt-play"], button[aria-label*="Play" i], [data-icon="audio-pause"], [data-icon="ptt-pause"], button[aria-label*="Pause" i]';
         const id = ${this.q(messageId || '')};
         if (id && !id.startsWith('vn-') && !id.startsWith('opt-')) {
           const anchor = document.querySelector('[data-id="' + id + '"]');
           if (anchor) {
             const btn = anchor.matches(BTN) ? anchor : anchor.querySelector(BTN);
             if (btn) {
               btn.click();
               return true;
             }
           }
         }
         // Fallback: if id is optimistic or anchor was not found by data-id,
         // the newest note in #main is the target candidate
         const playBtns = Array.from(document.querySelectorAll('#main [data-icon="audio-play"], #main [data-icon="ptt-play"], #main button[aria-label*="Play" i], #main [data-icon="audio-pause"], #main [data-icon="ptt-pause"], #main button[aria-label*="Pause" i]'));
         const last = playBtns[playBtns.length - 1];
         if (!last) return false;
         last.click();
         return true;`,
        { fallback: false, degradeOnError: false, label: 'whatsapp: play voice note' }
      )

      if (!started) return false

      // Having pressed WhatsApp's own play control, its page is now holding the
      // audio this note was hiding. Read the bytes out while they exist and
      // remember them, so every later tap is a real player — seekable, and
      // repeatable with the network out — instead of a remote control for a
      // view the user cannot see. Best-effort: the note is playing either way,
      // and failing to capture is not a failed play.
      if (messageId) await this.captureVoiceNoteAudio(messageId)
      return true
    })
  }

  /**
   * Read a voice note's bytes out of WhatsApp's page and keep them.
   *
   * WhatsApp Web builds a note's blob source lazily, which is the whole reason
   * a received voice note could not be played from inside SyncPaws: an unplayed
   * note has no audio in the DOM to read, so the popup had nothing to play and
   * fell back to clicking WhatsApp's own button in a view the user never sees.
   * The bytes only exist for as long as that playback does, so they are taken
   * now and handed to {@link mediaCache}, which is what `attachCachedMedia`
   * serves from on every subsequent read.
   *
   * Written into the page's own `__spMedia` store as well as the host cache:
   * that is the store the scraper consults, so storing here means an ordinary
   * poll picks this note up even when WhatsApp has since torn the <audio> down.
   */
  private async captureVoiceNoteAudio(messageId: string): Promise<void> {
    if (this.mediaCache.has(messageId)) return
    try {
      const dataUrl = await this.run<string | null>(
        `const id = ${this.q(messageId)};
         const anchor = document.querySelector('[data-id="' + id + '"]');
         const scope = anchor || document.querySelector('#main');
         if (!scope) return null;
         // The source is attached a beat after the play control is pressed.
         const audio = await waitUntil(() => {
           const a = scope.querySelector('audio');
           return a && (a.currentSrc || a.src) ? a : null;
         }, 5000, 120);
         if (!audio) return null;
         try {
           const resp = await fetch(audio.currentSrc || audio.src);
           const blob = await resp.blob();
           const url = await new Promise((resolve) => {
             const reader = new FileReader();
             reader.onloadend = () => resolve(reader.result);
             reader.onerror = () => resolve(null);
             reader.readAsDataURL(blob);
           });
           if (typeof url !== 'string' || url.length === 0) return null;
           window.__spMedia = window.__spMedia || {};
           window.__spMedia[id] = url;
           return url;
         } catch (e) { return null; }`,
        { fallback: null, degradeOnError: false, timeoutMs: 9000, label: 'whatsapp: capture voice note' }
      )
      if (!dataUrl) {
        this.log.debug(`whatsapp: no audio to capture for ${messageId} yet`)
        return
      }
      this.rememberMedia(messageId, dataUrl)
      this.log.info(`whatsapp: captured the audio for a voice note; it plays locally from now on`)
    } catch (err) {
      this.log.debug('whatsapp: capturing a voice note failed', err)
    }
  }

  // --- helpers -------------------------------------------------------------

  override dispose(): void {
    this.mediaCache.clear()
    super.dispose()
  }

  /**
   * What the conversation header is actually showing, for a failed open check.
   *
   * The open check answers yes or no about a name, and "no" is the same word
   * whether the click opened nothing or opened the right chat under a title it
   * could not read. This is the missing half of that answer: the header's own
   * title attributes, its text, and how many bubbles the pane is holding — which
   * together say which of the two happened, and whether there was anything to
   * read at all.
   */
  private async describeHeader(): Promise<string> {
    return await this.run<string>(
      `const main = document.querySelector('#main') || document.querySelector('[data-testid="conversation-panel-wrapper"]');
       if (!main) return 'open check failed and there is no conversation pane at all (#main is missing)';
       const header = main.querySelector('header');
       if (!header) return 'open check failed and the conversation pane has no header';
       const titled = Array.from(header.querySelectorAll('[title]'))
         .map((el) => (el.getAttribute('title') || '').trim())
         .filter(Boolean)
         .slice(0, 6);
       const bubbles = main.querySelectorAll('div.message-in, div.message-out').length;
       return 'open check failed - header titles ' + JSON.stringify(titled) +
         ', header text ' + JSON.stringify(text(header).slice(0, 80)) +
         ', ' + bubbles + ' bubbles in the pane';`,
      {
        fallback: 'open check failed and the header could not be read',
        degradeOnError: false,
        timeoutMs: 4000,
        label: 'whatsapp: describe header'
      }
    )
  }

  /** Is the conversation currently mounted in `#main` the one named `chatId`? */
  private async chatIsOpen(chatId: string): Promise<boolean> {    return this.run<boolean>(`return Boolean(${OPEN_CHAT_EXPR(chatId)});`, {
      fallback: false,
      degradeOnError: false,
      label: 'whatsapp: chat open?'
    })
  }

  /**
   * Wait for a chat to finish opening, in ONE round trip. The page polls its own
   * header at 50ms until it matches or the budget runs out, so the host pays a
   * single `executeJavaScript` instead of a round trip plus a sleep per attempt.
   */
  private awaitChatOpen(chatId: string, timeoutMs: number): Promise<boolean> {
    return this.run<boolean>(
      `return Boolean(await waitUntil(() => (${OPEN_CHAT_EXPR(chatId)}), ${timeoutMs}, 50));`,
      { fallback: false, degradeOnError: false, label: 'whatsapp: await chat open' }
    )
  }

  /**
   * Clear the search box so the user's own window isn't left mid-search without
   * sending Escape.
   *
   * `settleMs` folds a post-clear pause into this *same* round trip. The search
   * path needs that pause — WhatsApp's React/Lexical box must have processed the
   * clear before new text is typed, or the two runs concatenate — and taking it
   * here rather than as a following `settle()` call saves a host round trip on
   * the critical path of every send. Cleanup calls pass 0.
   *
   * The pause is only waited out when the box actually held something. Sends
   * almost always arrive here with it already empty — the previous navigation's
   * own cleanup ended by clearing it — and an empty box has no *text* clear for
   * WhatsApp's Lexical handler to process, which is the only thing the pause
   * exists for. Skipping it removes 80ms of dead time from the critical path of
   * every send after the first. Gating on the box rather than on the cancel
   * button is deliberate: that button's selectors are broad enough to match
   * unrelated sidebar icons, so "was it there" says nothing about whether
   * anything changed.
   */
  private async resetSearch(settleMs = 0): Promise<void> {
    await this.run<void>(
      `const box = pick(${this.q(SEL.searchBox)});
       let cleared = false;
       if (box) {
         if (box.isContentEditable) {
           if ((box.textContent || '').length > 0) { cleared = true; }
           box.textContent = '';
           box.dispatchEvent(new InputEvent('input', { bubbles: true }));
         } else {
           if ((box.value || '').length > 0) { cleared = true; }
           box.value = '';
           box.dispatchEvent(new Event('input', { bubbles: true }));
         }
       }
       const cancelBtn = document.querySelector('#side button[aria-label*="Cancel" i], #side [data-icon="x-alt"], #side [data-icon="x"], #side [data-icon="back"]');
       if (cancelBtn) cancelBtn.click();
       ${settleMs > 0 ? `if (cleared) await sleep(${settleMs});` : ''}`,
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
      // Key on the *repaired* name, so a badge-carrying row and its clean twin
      // are one result rather than two. Since the restored name is what the row
      // is emitted with, keying on the raw one would collapse nothing and hand
      // the popup a pair of near-identical hits for the same person.
      const name = stripUnreadBadge(row.name)
      const repaired: RawRow = { ...row, name, chatId: stripUnreadBadge(row.chatId) }
      const key = name.trim().toLowerCase()
      const existing = seen.get(key)
      // A name-section hit always beats a message-section one for the same chat.
      if (!existing || (existing.section === MESSAGE_SECTION && row.section !== MESSAGE_SECTION)) {
        seen.set(key, { ...repaired, rank: existing ? existing.rank : row.rank })
      }
    }
    return [...seen.values()]
  }

  /**
   * WhatsApp judged relevance itself, so list position is the ranking signal and
   * `matchedByPlatform` tells the ranker not to second-guess it with a local
   * string metric that would score "Basitt" against "Basit" as zero.
   *
   * Per-row parsing only — deliberately *not* `resolveChatListTimes`. Search
   * results are ordered by relevance, not recency, so anchoring an unreadable row
   * to the row below it would assert an ordering the list does not carry. Here an
   * unparsed label simply yields no timestamp. Instagram's search results already
   * carry theirs, so this is also what stops WhatsApp's from being the only
   * platform with no recency signal to break ties with.
   */
  private rowToResult(row: RawRow, now: number): SearchResult {
    const name = stripUnreadBadge(row.name)
    return this.buildResult({
      chatId: stripUnreadBadge(row.chatId),
      name,
      subtitle: row.subtitle && row.subtitle !== name ? row.subtitle : undefined,
      avatarUrl: row.avatarUrl || undefined,
      unread: row.unread,
      lastActivityAt: parseChatListTime(row.time, now),
      matchedByPlatform: true,
      matchedInMessage: row.section === MESSAGE_SECTION,
      // Higher rows are better matches; decay gently with position.
      matchScore: Math.max(0.4, 1 - row.rank * 0.05)
    })
  }
}
