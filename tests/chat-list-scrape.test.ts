// @vitest-environment jsdom
/**
 * The chat-list row readers, executed against a real DOM.
 *
 * `SCRAPE_ROWS` is source text that ships into WhatsApp's and Telegram's own
 * pages, so it is run here the way a page runs it: with the prelude's helpers
 * bound to it exactly as `base-platform.ts` defines them. That makes this a test
 * of the shipping code rather than of a paraphrase — and it is the only place
 * that can catch a mistake the type checker structurally cannot see, because
 * tsc validates a template literal's *shape* and never the JavaScript inside it.
 *
 * The rows below are written to mirror each client's real markup, including the
 * parts that exist specifically to be mistaken for a timestamp: the last-message
 * preview (which is titled and often contains digits), the delivery-status
 * tooltip, and the unread badge.
 */
import { describe, expect, it } from 'vitest'
import { SCRAPE_ROWS as TELEGRAM_SCRAPE } from '@main/platforms/telegram'
import { FIND_ROW_EXPR, SCRAPE_ROWS as WHATSAPP_SCRAPE } from '@main/platforms/whatsapp'
import { parseChatListTime, resolveChatListTimes } from '@shared/recency'

/** Saturday 3 October 2026, 14:30 local — shared with the parser's own tests. */
const NOW = new Date(2026, 9, 3, 14, 30, 0, 0).getTime()

interface RawRow {
  chatId: string
  name: string
  subtitle: string
  time: string
  section?: string
}

/**
 * Evaluate a scrape body with the prelude's helpers, exactly as the page would.
 * The helpers are transcribed from `base-platform.ts`; anything they do
 * differently here would be a difference in what this test proves.
 */
const runScrape = (script: string): RawRow[] =>
  new Function(
    '$$',
    'text',
    'pick',
    script
  )(
    (sel: string, root: ParentNode = document) => Array.from(root.querySelectorAll(sel)),
    (el: Element | null) => (el && el.textContent ? el.textContent.trim() : ''),
    (sels: string[], root: ParentNode = document) => {
      for (const sel of sels) {
        const el = root.querySelector(sel)
        if (el) return el
      }
      return null
    }
  ) as RawRow[]

const mount = (html: string): void => {
  document.body.innerHTML = html
}

/** One WhatsApp row: title, last-message preview, and a titled absolute datetime. */
const waRow = (name: string, preview: string, timeHtml: string, timeTitle = ''): string => `
  <div role="row">
    <div data-testid="cell-frame-container">
      <img src="https://pps.whatsapp.net/${name}.jpg" alt="profile">
      <div>
        <div data-testid="cell-frame-title"><span title="${name}">${name}</span></div>
        <div>
          <span dir="ltr"${timeTitle ? '' : ` title="${preview}"`}>${preview}</span>
          ${timeHtml}
        </div>
      </div>
    </div>
  </div>`

const NAME_SPAN = (name: string): string => `<span title="${name}">${name}</span>`

/**
 * One WhatsApp row carrying an **unread badge inside its title container**, the
 * shape the real client produces and the fixture above never did.
 *
 * The badge's text ("2 unread messages") sits *before* the name in document
 * order, and the container holding both is an ancestor of the name span. That
 * combination is what made `querySelector` pick the container and hand back
 * "2 unread messagesAnas" as the contact's name — see the tests below for what
 * that cost. `titled: false` drops the name span's `title` attribute, which is
 * how the badge-stripping fallback gets exercised rather than the ordered lookup
 * that short-circuits it.
 */
const waUnreadRow = (name: string, badge: string, titled = true): string => `
  <div role="row">
    <div data-testid="cell-frame-container">
      <div data-testid="cell-frame-title">
        <span aria-label="${badge}" data-icon="unread-count">${badge}</span>
        ${titled ? NAME_SPAN(name) : `<span>${name}</span>`}
      </div>
      <div><span dir="ltr">see you</span><span>13:36</span></div>
    </div>
  </div>`

/**
 * Run an in-page expression that needs only `$$` and `text`, and hand back what
 * it evaluates to. The explicit `return` matters: these expressions are IIFEs,
 * and a bare `new Function` body would evaluate one and discard the result —
 * which makes every assertion on it vacuously true.
 */
const runExpr = <T>(script: string): T =>
  new Function(
    '$$',
    'text',
    `return ${script}`
  )(
    (sel: string, root: ParentNode = document) => Array.from(root.querySelectorAll(sel)),
    (el: Element | null) => (el && el.textContent ? el.textContent.trim() : '')
  ) as T

describe('WhatsApp row reader', () => {
  it('reads the absolute datetime from the time span, not the preview beside it', () => {
    mount(`
      <div id="pane-side">
        ${waRow('Alice', 'call me at 12:30', '<span dir="auto" title="9/26/2026, 3:36 PM">9/26</span>')}
      </div>`)

    const [row] = runScrape(WHATSAPP_SCRAPE(8, false))

    expect(row.name).toBe('Alice')
    expect(row.subtitle).toBe('call me at 12:30')
    // The preview is titled, and its title contains a clock reading. Reading it
    // would give this chat a recency with no relation to when it was last used.
    expect(row.time).toBe('9/26/2026, 3:36 PM')
  })

  it('reads a bare visible label when the row has no titled datetime', () => {
    mount(`
      <div id="pane-side">
        <div role="row">
          <div data-testid="cell-frame-container">
            <div data-testid="cell-frame-title">${NAME_SPAN('Carol')}</div>
            <div><span dir="ltr">ok</span><span>15:36</span></div>
          </div>
        </div>
      </div>`)

    const [row] = runScrape(WHATSAPP_SCRAPE(8, false))

    expect(row.time).toBe('15:36')
  })

  it('ignores the delivery-status tooltip, which is a title but not a time', () => {
    mount(`
      <div id="pane-side">
        <div role="row">
          <div data-testid="cell-frame-container">
            <div data-testid="cell-frame-title">${NAME_SPAN('Bob')}</div>
            <div>
              <span dir="ltr">hey</span>
              <span data-testid="last-msg-status" title="Delivered">ok</span>
            </div>
          </div>
        </div>
      </div>`)

    const [row] = runScrape(WHATSAPP_SCRAPE(8, false))

    // No label at all, rather than "Delivered" read as one. The resolver anchors
    // this row to a readable neighbour, which is a miss the user never sees.
    expect(row.time).toBe('')
  })

  it('emits one row per chat, though a chat matches several row selectors at once', () => {
    // The real trigger for this: SEL.row is a *fallback* list written for pick(),
    // and a WhatsApp chat matches three of its entries at once — its own
    // role="row", the cell-frame container inside it, and the cell-frame title
    // inside that. Unioning them (which is what $$ does) emitted every chat three
    // times here, and since the rank counter advances per *emitted* row, the
    // caller's limit was silently divided by three: the "only shows 5 contacts"
    // bug. Only the outermost match is a real row.
    mount(`
      <div id="pane-side">
        ${waRow('Alice', 'hi', '<span>13:36</span>')}
        ${waRow('Bob', 'yo', '<span>13:35</span>')}
      </div>`)

    const rows = runScrape(WHATSAPP_SCRAPE(8, false))

    expect(rows.map((row) => row.name)).toEqual(['Alice', 'Bob'])
  })

  it('bounds the scrape by chats, not by matches', () => {
    // The same bug seen from the other end: with the union in place, a limit of 2
    // bought the caller *two thirds of one chat*. A limit is a promise about how
    // many contacts come back.
    mount(`
      <div id="pane-side">
        ${waRow('Alice', 'a', '<span>13:36</span>')}
        ${waRow('Bob', 'b', '<span>13:35</span>')}
        ${waRow('Carol', 'c', '<span>13:34</span>')}
      </div>`)

    const rows = runScrape(WHATSAPP_SCRAPE(2, false))

    expect(rows.map((row) => row.name)).toEqual(['Alice', 'Bob'])
  })

  it('records which search section each row came from', () => {
    mount(`
      <div id="pane-side">
        <div role="row"><span>Messages</span></div>
        ${waRow('Alice', 'see you', '<span dir="auto" title="9/26/2026, 3:36 PM">9/26</span>')}
      </div>`)

    const [row] = runScrape(WHATSAPP_SCRAPE(8, true))

    expect(row.name).toBe('Alice')
    expect(row.section).toBe('messages')
  })

  it('produces labels the parser turns into real times', () => {
    mount(`
      <div id="pane-side">
        ${waRow('Alice', 'see you', '<span dir="auto" title="9/26/2026, 3:36 PM">9/26</span>')}
        <div role="row">
          <div data-testid="cell-frame-container">
            <div data-testid="cell-frame-title">${NAME_SPAN('Bob')}</div>
            <div><span dir="ltr">hey</span><span data-testid="last-msg-status" title="Delivered">ok</span></div>
          </div>
        </div>
        <div role="row">
          <div data-testid="cell-frame-container">
            <div data-testid="cell-frame-title">${NAME_SPAN('Carol')}</div>
            <div><span dir="ltr">ok</span><span>13:36</span></div>
          </div>
        </div>
      </div>`)

    const rows = runScrape(WHATSAPP_SCRAPE(8, false))
    const times = resolveChatListTimes(
      rows.map((row) => row.time),
      NOW
    )

    expect(rows.map((row) => row.name)).toEqual(['Alice', 'Bob', 'Carol'])
    expect(times[0]).toBe(new Date(2026, 8, 26, 15, 36).getTime())
    // A clock time is read as *today*, which is the one reading the resolver can
    // anchor to — a label later than now would roll back a day, and that rule has
    // its own tests in recency.test.ts.
    expect(times[2]).toBe(new Date(2026, 9, 3, 13, 36).getTime())
    // Bob's label was unreadable, so he is anchored to Carol — the newest row
    // below him — and cannot claim a recency beyond hers.
    expect(times[1]).toBe(times[2] + 60_000)
  })

  it('keeps the unread badge out of the contact name', () => {
    mount(`
      <div id="pane-side">
        ${waUnreadRow('Anas', '2 unread messages')}
        ${waUnreadRow('Umaima Bhai', '1 unread message', false)}
      </div>`)

    const rows = runScrape(WHATSAPP_SCRAPE(8, false))

    // Both rows, not just the titled one. The first is the ordered lookup
    // preferring the name span's own `title`; the second has no `title` to
    // prefer, so its container is read with the badge removed. Reading that
    // container verbatim is what produced "2 unread messagesAnas".
    expect(rows.map((row) => row.name)).toEqual(['Anas', 'Umaima Bhai'])
    expect(rows.map((row) => row.chatId)).toEqual(['Anas', 'Umaima Bhai'])
  })

  it('gives one contact the same id whatever its unread count', () => {
    // The "3-4 contacts of the same person" report, at its source. The chat id
    // *is* the display name, so a name that moved with the unread count minted a
    // fresh contact per count — and `walkChatList` de-duplicates on `chatId`, so
    // nothing downstream could collapse them back into one person.
    mount(`
      <div id="pane-side">
        ${waUnreadRow('Anas', '1 unread message')}
        ${waUnreadRow('Anas', '5 unread messages')}
      </div>`)

    const rows = runScrape(WHATSAPP_SCRAPE(8, false))

    expect(rows.map((row) => row.chatId)).toEqual(['Anas', 'Anas'])
  })

  it('still finds a row whose title container carries an unread badge', () => {
    // The send path, at its source. A send navigates first and navigation matches
    // the row by its title, so a title reading "2 unread messagesAnas" never
    // matched the "Anas" the app holds: `clean()` yields `2unreadmessagesanas`,
    // which is neither an exact nor an alphanumeric match, and shares no digit
    // tail. Those chats could not be opened at all — which is the shape of "it
    // does get sent but nothing arrives".
    mount(`
      <div id="pane-side">
        ${waUnreadRow('Anas', '2 unread messages')}
      </div>`)

    // Asserted on the element itself, not just on non-nullness: `undefined`
    // satisfies `not.toBeNull()`, so a runner that dropped the IIFE's result
    // would make this pass while proving nothing.
    expect(runExpr<Element | null>(FIND_ROW_EXPR('Anas'))?.getAttribute('role')).toBe('row')
    expect(runExpr<Element | null>(FIND_ROW_EXPR('Nobody'))).toBeNull()
  })
})

describe('Telegram row reader', () => {
  it('reads the time element, keeping the name and preview out of the running', () => {
    mount(`
      <div class="chat-list">
        <div class="ListItem">
          <img src="https://cdn.telegram.org/dana.jpg">
          <div class="info">
            <div class="title"><span class="fullName">Dana</span></div>
            <div class="subtitle">see you then</div>
            <span class="time">14:32</span>
          </div>
        </div>
      </div>`)

    const [row] = runScrape(TELEGRAM_SCRAPE(8))

    expect(row.name).toBe('Dana')
    expect(row.subtitle).toBe('see you then')
    expect(row.time).toBe('14:32')
  })

  it('falls back to a content scan when no element is marked as the time', () => {
    mount(`
      <div class="chat-list">
        <div class="ListItem">
          <div class="info">
            <div class="title"><span class="fullName">Eve</span></div>
            <div class="subtitle">ok</div>
            <span class="date">Yesterday</span>
          </div>
        </div>
      </div>`)

    const [row] = runScrape(TELEGRAM_SCRAPE(8))

    expect(row.time).toBe('Yesterday')
  })

  it('never offers the contact name up as the timestamp', () => {
    mount(`
      <div class="chat-list">
        <div class="ListItem">
          <div class="info">
            <div class="title"><span class="fullName">Frank</span></div>
            <div class="subtitle">hi</div>
          </div>
        </div>
      </div>`)

    const [row] = runScrape(TELEGRAM_SCRAPE(8))

    expect(row.name).toBe('Frank')
    // "Frank" and "hi" are both short alphabetic leaves that pass the shape gate,
    // so both have to be excluded explicitly — by name and as the snippet.
    expect(row.time).toBe('')
  })

  it('separates a real time from the preview beside it', () => {
    mount(`
      <div class="chat-list">
        <div class="ListItem">
          <div class="info">
            <div class="title"><span class="fullName">Gina</span></div>
            <div class="subtitle">call me at 12:30</div>
            <span class="time">09:15</span>
          </div>
        </div>
      </div>`)

    const [row] = runScrape(TELEGRAM_SCRAPE(8))

    expect(row.time).toBe('09:15')
    expect(parseChatListTime(row.time, NOW)).toBe(new Date(2026, 9, 3, 9, 15).getTime())
  })
})
