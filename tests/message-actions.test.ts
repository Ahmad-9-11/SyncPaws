// @vitest-environment jsdom
/**
 * The message-action scripts, executed against a real DOM.
 *
 * `waMenuScript`, `waDeleteConfirmScript`, `waEditVerifyScript`, `tgMenuScript`,
 * `IG_ROW_SCAN` and `igDeleteScript` are source text that ships into WhatsApp's,
 * Instagram's and Telegram's own pages. They are run here the way a page runs
 * them, with the prelude's helpers bound to them exactly as `base-platform.ts`
 * defines them. That makes this a test of the shipping code rather than of a
 * paraphrase of it — and these scripts are the one place in the app where a
 * mistake is unrecoverable, because a mis-targeted delete takes someone else's
 * message with it.
 *
 * So most of what is asserted here is *refusal*. Every case that cannot
 * positively identify the row it was asked about comes back `{ ok: false }`
 * having pressed nothing, and a case whose action did not take effect never
 * reports success. The happy paths are here too, but they are the shorter half.
 *
 * The helpers are transcribed rather than imported because the prelude is a
 * string that ships into a page and never runs in this process — a shared import
 * would be a different thing from the one the page actually gets. Two deliberate
 * additions, both in `beforeEach`:
 *
 *  - `getClientRects` is stubbed. jsdom lays nothing out, so `offsetWidth`,
 *    `offsetHeight` and `getClientRects()` are all empty and the prelude's
 *    `visible()` would call every element hidden — every script below would then
 *    refuse, and refuse for the wrong reason, which is worse than not testing.
 *  - the per-test timeout is raised. Several of these scripts wait out a
 *    platform that never answers (up to ~5s for a delete that does not land), and
 *    that waiting is the behaviour under test, not slowness to be optimised away.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { IG_ROW_SCAN, igDeleteScript } from '@main/platforms/instagram'
import { TG_ADDRESSABLE, tgMenuScript } from '@main/platforms/telegram'
import { waDeleteConfirmScript, waEditVerifyScript, waMenuScript } from '@main/platforms/whatsapp'

vi.setConfig({ testTimeout: 30_000 })

// --- the prelude, transcribed from base-platform.ts ------------------------

const $ = (sel: string, root: ParentNode = document): Element | null => root.querySelector(sel)
const $$ = (sel: string, root: ParentNode = document): Element[] =>
  Array.from(root.querySelectorAll(sel))
const pick = (sels: readonly string[], root: ParentNode = document): Element | null => {
  for (const s of sels) {
    const el = root.querySelector(s)
    if (el) return el
  }
  return null
}
const pickAll = (sels: readonly string[], root: ParentNode = document): Element[] => {
  for (const s of sels) {
    const els = root.querySelectorAll(s)
    if (els.length) return Array.from(els)
  }
  return []
}
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
const text = (el: Element | null): string => (el && el.textContent ? el.textContent.trim() : '')
const visible = (el: Element | null): boolean =>
  !!(
    el &&
    ((el as HTMLElement).offsetWidth ||
      (el as HTMLElement).offsetHeight ||
      el.getClientRects().length)
  )
const waitFor = async (sel: string | (() => unknown), timeout = 8000): Promise<unknown> => {
  const start = Date.now()
  for (;;) {
    const el = typeof sel === 'function' ? sel() : $(sel)
    if (el) return el
    if (Date.now() - start >= timeout) return null
    await sleep(25)
  }
}
const waitUntil = async <T>(fn: () => T, timeout = 5000, interval = 40): Promise<T | null> => {
  const start = Date.now()
  for (;;) {
    try {
      const value = fn()
      if (value) return value
    } catch {
      /* a transient DOM state is "not ready yet", not a failure */
    }
    if (Date.now() - start >= timeout) return null
    await sleep(interval)
  }
}
const readField = (el: Element | null): string =>
  !el
    ? ''
    : ((el as HTMLElement).isContentEditable ? el.textContent : (el as HTMLInputElement).value) || ''
const focusField = (el: Element | null): boolean => !!el
const centerOf = (el: Element | null): { x: number; y: number } | null => {
  if (!el) return null
  const r = el.getBoundingClientRect()
  if (!r.width || !r.height) return null
  return { x: r.left + r.width / 2, y: r.top + r.height / 2 }
}

type EventCtor = new (type: string, init?: Record<string, unknown>) => Event

/**
 * An event constructor that tolerates the `window` a script actually sees.
 *
 * jsdom validates `MouseEventInit.view` against a real `Window`, but under this
 * environment the global `window` (and `document.defaultView`, which is the same
 * object) is a plain proxy rather than one — so `new MouseEvent('click', {view: window})`
 * throws, and every script's event dispatch goes through a `try {} catch {}` and
 * is therefore swallowed in silence. Not one synthetic click would land, and every
 * listener-driven case below would fail while looking like a refusal. In a real
 * browser none of this happens.
 *
 * Fixing it here rather than in the scripts is deliberate: `view: window` is
 * correct, and no script reads `event.view`, so retrying without it changes
 * nothing about what is being tested.
 */
const tolerantEventCtor = (Real: EventCtor): EventCtor => {
  // A function expression is newable at runtime, but TypeScript infers only a
  // call signature for it, so the constructor type is asserted rather than
  // implied.
  const Wrapped = function (type: string, init: Record<string, unknown> = {}) {
    try {
      return new Real(type, init)
    } catch {
      const withoutView = { ...init }
      delete withoutView.view
      return new Real(type, withoutView)
    }
  }
  return Wrapped as unknown as EventCtor
}

const REAL_MOUSE_EVENT = MouseEvent as unknown as EventCtor
const REAL_POINTER_EVENT = (window as unknown as { PointerEvent: EventCtor }).PointerEvent

/**
 * Run a script body the way `run()` does: as the body of an async IIFE, with the
 * prelude in scope. The shape matters — `run()` wraps the body, so a body written
 * as a bare expression would be evaluated and discarded and every assertion on
 * its result would be vacuously true. These bodies `return`, and so does this.
 */
const runScript = <T>(script: string): Promise<T> => {
  const scriptWindow: Record<string, unknown> = Object.create(window as object)
  scriptWindow.PointerEvent = tolerantEventCtor(REAL_POINTER_EVENT)
  // eslint-disable-next-line no-new-func
  const fn = new Function(
    'window',
    'MouseEvent',
    '$',
    '$$',
    'pick',
    'pickAll',
    'sleep',
    'text',
    'visible',
    'waitFor',
    'waitUntil',
    'readField',
    'focusField',
    'centerOf',
    `return (async () => {\n${script}\n})()`
  )
  return fn(
    scriptWindow,
    tolerantEventCtor(REAL_MOUSE_EVENT),
    $,
    $$,
    pick,
    pickAll,
    sleep,
    text,
    visible,
    waitFor,
    waitUntil,
    readField,
    focusField,
    centerOf
  ) as Promise<T>
}

interface Outcome {
  ok: boolean
  error?: string
  opened?: boolean
}

const mount = (html: string): void => {
  document.body.innerHTML = html
}

/**
 * Listeners are attached through `on` so they can all be torn down together.
 *
 * Clearing `document.body` is not enough on its own: a listener bound to
 * `document`, or to `document.body` itself, outlives the element swap. A handler
 * wired up by one test would still be there to answer the next one's synthetic
 * click, and a menu conjured by a previous test is exactly the kind of stray DOM
 * that makes a refusal case pass — or fail — for a reason that has nothing to do
 * with the script under test.
 */
let listeners: AbortController

const on = (target: EventTarget, type: string, fn: (event: Event) => void): void => {
  target.addEventListener(type, fn, { signal: listeners.signal })
}

beforeEach(() => {
  listeners = new AbortController()
  document.body.innerHTML = ''
  Element.prototype.getClientRects = function () {
    return [{ width: 100, height: 20 }] as unknown as DOMRectList
  }
})

afterEach(() => {
  listeners.abort()
  vi.restoreAllMocks()
})

// --- WhatsApp --------------------------------------------------------------

/**
 * A conversation that is genuinely open, with one bubble in it.
 *
 * `#main > header > span[title]` is what `OPEN_CHAT_EXPR` reads to decide that
 * the intended chat, and not some other one, is the chat on screen. A fixture
 * without it would make every script below refuse — for the wrong reason.
 */
const waThread = (chat: string, bubble: string): string => `
  <div id="main">
    <header><span title="${chat}">${chat}</span></header>
    <div id="conversation">${bubble}</div>
    <div id="menus"></div>
  </div>`

const waBubble = (id: string, body: string, chevron = true): string => `
  <div class="message-out" data-id="${id}">
    <span class="selectable-text">${body}</span>
    ${chevron ? '<div role="button" data-icon="down-context" aria-label="Context menu"></div>' : ''}
  </div>`

describe('WhatsApp menu script', () => {
  it('refuses a synthesized id without touching the page', async () => {
    // The scrape mints `wa-…` content keys when WhatsApp's own `data-id` could
    // not be read. Such an id names a *kind* of message, not one row, so acting
    // on it would delete whichever message happened to match.
    mount(waThread('Anas', waBubble('wa-ok-out-1', 'ok')))

    const outcome = await runScript<Outcome>(
      waMenuScript({ chatId: 'Anas', messageId: 'wa-ok-out-1', words: ['delete'] })
    )

    expect(outcome.ok).toBe(false)
    expect(outcome.error).toContain('will not risk touching it')
  })

  it('refuses when the message is not on screen', async () => {
    mount(waThread('Anas', waBubble('true_AAA', 'ok')))

    const outcome = await runScript<Outcome>(
      waMenuScript({ chatId: 'Anas', messageId: 'true_BBB', words: ['delete'] })
    )

    expect(outcome.ok).toBe(false)
    expect(outcome.error).toContain('not on screen')
  })

  it('refuses when a different chat is the one open', async () => {
    // The safety argument in one line: every row this script can see belongs to
    // whatever thread is mounted, so an id from another conversation has to stop
    // here rather than match something coincidentally similar.
    mount(waThread('Someone Else', waBubble('true_AAA', 'ok')))

    const outcome = await runScript<Outcome>(
      waMenuScript({ chatId: 'Anas', messageId: 'true_AAA', words: ['delete'] })
    )

    expect(outcome.ok).toBe(false)
    expect(outcome.error).toContain('different chat')
  })

  it('opens the menu from the hover chevron', async () => {
    mount(waThread('Anas', waBubble('true_AAA', 'ok')))
    document.getElementById('menus')!.innerHTML = '<div role="menuitem">Delete message</div>'

    const outcome = await runScript<Outcome>(
      waMenuScript({ chatId: 'Anas', messageId: 'true_AAA', words: ['delete', 'delete message'] })
    )

    expect(outcome.ok).toBe(true)
    expect(outcome.opened).toBe(true)
  })

  it('refuses, having pressed nothing, when there is no menu at all', async () => {
    // No chevron, and nothing to open by right-click. Nothing on the page may be
    // pressed: a stray click in the thread is how the wrong thing gets hit.
    mount(waThread('Anas', waBubble('true_AAA', 'ok', false)))
    const clicked = vi.fn()
    on(document, 'click', clicked)

    const outcome = await runScript<Outcome>(
      waMenuScript({ chatId: 'Anas', messageId: 'true_AAA', words: ['delete'] })
    )

    expect(outcome.ok).toBe(false)
    expect(outcome.error).toContain('did not offer its message menu')
    expect(clicked).not.toHaveBeenCalled()
  })

  it('presses the menu item it opened, and not a neighbour that shares a word', async () => {
    mount(waThread('Anas', waBubble('true_AAA', 'ok')))
    // WhatsApp wraps a label in nested spans; the row's own text is the label.
    document.getElementById('menus')!.innerHTML = `
      <div role="menuitem"><span>Reply</span></div>
      <div role="menuitem"><span>Delete message</span></div>`
    const pressed: string[] = []
    for (const el of $$('#menus [role="menuitem"]')) {
      on(el, 'click', () => pressed.push(text(el)))
    }

    const outcome = await runScript<Outcome>(
      waMenuScript({ chatId: 'Anas', messageId: 'true_AAA', words: ['delete', 'delete message'] })
    )

    expect(outcome.ok).toBe(true)
    expect(pressed).toEqual(['Delete message'])
  })
})

describe('WhatsApp delete confirmation', () => {
  it('presses delete-for-everyone when that is what was asked for', async () => {
    mount(waThread('Anas', waBubble('true_AAA', 'ok')))
    document.getElementById('menus')!.innerHTML =
      '<div role="menuitem">Delete for me</div><div role="menuitem">Delete for everyone</div>'
    const pressed: string[] = []
    for (const el of $$('#menus [role="menuitem"]')) {
      on(el, 'click', () => {
        pressed.push(text(el))
        document.querySelector('[data-id="true_AAA"]')?.remove()
      })
    }

    const outcome = await runScript<Outcome>(
      waDeleteConfirmScript({ messageId: 'true_AAA', forEveryone: true })
    )

    expect(outcome).toEqual({ ok: true })
    expect(pressed).toEqual(['Delete for everyone'])
  })

  it('says so rather than quietly deleting for me when only that is offered', async () => {
    // WhatsApp drops the "for everyone" option once a message is too old. Doing
    // the narrower delete instead would be doing something the user did not ask
    // for, under a label containing the word they did.
    mount(waThread('Anas', waBubble('true_AAA', 'ok')))
    document.getElementById('menus')!.innerHTML = '<div role="menuitem">Delete for me</div>'
    const pressed = vi.fn()
    on(document, 'click', pressed)

    const outcome = await runScript<Outcome>(
      waDeleteConfirmScript({ messageId: 'true_AAA', forEveryone: true })
    )

    expect(outcome.ok).toBe(false)
    expect(outcome.error).toContain('only lets this one be deleted for you')
    expect(pressed).not.toHaveBeenCalled()
  })

  it('does not report success when the message is still there', async () => {
    // The button exists and is pressed, but the bubble survives — a build whose
    // delete did not take, or a click that landed on nothing. Reporting `ok` here
    // is precisely the failure this design exists to prevent.
    mount(waThread('Anas', waBubble('true_AAA', 'ok')))
    document.getElementById('menus')!.innerHTML = '<div role="menuitem">Delete for everyone</div>'

    const outcome = await runScript<Outcome>(
      waDeleteConfirmScript({ messageId: 'true_AAA', forEveryone: true })
    )

    expect(outcome.ok).toBe(false)
    expect(outcome.error).toContain('Nothing was deleted here')
  })

  it('accepts a one-step build that deletes with no dialog', async () => {
    // Some builds delete straight from the menu. No confirm row ever appears,
    // and the only honest test is whether the bubble left.
    mount(waThread('Anas', waBubble('true_AAA', 'ok')))
    setTimeout(() => document.querySelector('[data-id="true_AAA"]')?.remove(), 0)

    const outcome = await runScript<Outcome>(
      waDeleteConfirmScript({ messageId: 'true_AAA', forEveryone: true })
    )

    expect(outcome).toEqual({ ok: true })
  })
})

describe('WhatsApp edit verification', () => {
  it('holds only once the bubble itself carries the new text', async () => {
    mount(waThread('Anas', waBubble('true_AAA', 'old text')))

    const before = await runScript<boolean>(
      waEditVerifyScript({ messageId: 'true_AAA', next: 'new text' })
    )
    expect(before).toBe(false)

    document.querySelector('[data-id="true_AAA"] .selectable-text')!.textContent = 'new text'
    const after = await runScript<boolean>(
      waEditVerifyScript({ messageId: 'true_AAA', next: 'new text' })
    )
    expect(after).toBe(true)
  })
})

// --- Instagram -------------------------------------------------------------

/**
 * Instagram thread rows, in the shape `IG_ROW_SCAN` looks for.
 *
 * `x1lliihq` is the class the real client puts on an outgoing row, and the scan
 * has no other way to read direction — so the fixture carries it rather than a
 * flag of our own that the shipping code would not understand. `data-mark` is
 * the test's own label for telling two otherwise identical rows apart; the scan
 * never reads it.
 */
const igRow = (body: string, outgoing: boolean, mark: string): string => `
  <div role="listitem" data-mark="${mark}"${outgoing ? ' class="x1lliihq"' : ''}>
    <span dir="auto">${body}</span>
    <div role="button" aria-label="More"></div>
  </div>`

const scanIds = async (): Promise<string[]> => {
  const entries = await runScript<Array<{ id: string }>>(
    `const scanRows = ${IG_ROW_SCAN};\nreturn scanRows();`
  )
  return entries.map((e) => e.id)
}

const marks = (): string[] => $$('[data-mark]').map((el) => el.getAttribute('data-mark') || '')

describe('Instagram row identity', () => {
  it('gives a row the same id whatever is added above it', async () => {
    // The bug this id scheme replaced: the scrape counted a message's ordinal
    // *within the window it asked for*, so one new message pushed the window's
    // start forward, dropped the earliest row, and rewrote the ids of identical
    // messages still on screen — churning every React key in the thread for
    // messages that had not changed.
    mount(`
      <div id="thread">
        ${igRow('ok', true, 'a')}
        ${igRow('hi', false, 'b')}
        ${igRow('ok', true, 'c')}
      </div>`)

    const before = await scanIds()
    document.getElementById('thread')!.insertAdjacentHTML('afterbegin', igRow('brand new', false, 'z'))
    const after = await scanIds()

    expect(before).toEqual(['ig-dom-ok-out-1', 'ig-dom-hi-in-1', 'ig-dom-ok-out-2'])
    // The same three ids, unchanged, plus the new row's. Nothing churned.
    expect(after).toEqual(['ig-dom-brand-new-in-1', ...before])
  })

  it('keeps identical messages apart by direction as well as by text', async () => {
    mount(`
      <div id="thread">
        ${igRow('ok', true, 'a')}
        ${igRow('ok', false, 'b')}
      </div>`)

    expect(await scanIds()).toEqual(['ig-dom-ok-out-1', 'ig-dom-ok-in-1'])
  })

  it('skips read receipts, which are not messages', async () => {
    mount(`
      <div id="thread">
        ${igRow('ok', true, 'a')}
        <div role="listitem"><span dir="auto">Seen</span></div>
      </div>`)

    expect(await scanIds()).toEqual(['ig-dom-ok-out-1'])
  })
})

describe('Instagram delete', () => {
  /**
   * Drive the rows' "More" buttons the way the client does: pressing one
   * materialises a menu, and what pressing *that* does is the case under test.
   *
   * Presses are labelled by where they came from, because "the menu row was
   * pressed once and then the dialog once" is a different state of the world from
   * "the menu row was pressed twice" — and the second is the bug this script was
   * written to avoid.
   */
  const wireMenu = (opts: {
    /** Text of the row Instagram offers in the menu. */
    item: string
    /** What pressing it does: nothing, remove the message, or ask first. */
    onItem: 'nothing' | 'delete' | 'confirm'
  }): { pressed: string[] } => {
    const pressed: string[] = []
    const root = document.body
    on(root, 'click', (e) => {
      const el = e.target as Element
      if (!el || el.getAttribute('aria-label') !== 'More') return
      const menu = document.createElement('div')
      menu.setAttribute('role', 'menu')
      menu.innerHTML = `<div role="button">${opts.item}</div>`
      const row = el.closest('div[role="listitem"]')
      root.appendChild(menu)
      on(menu.querySelector('[role="button"]')!, 'click', (ev) => {
        pressed.push(`menu:${text(ev.currentTarget as Element)}`)
        if (opts.onItem === 'delete') row?.remove()
        if (opts.onItem === 'confirm') {
          // The real client swaps the menu out in place for the question it is
          // asking — which is why the script cannot treat "a menu is open" as
          // "a dialog is open".
          menu.remove()
          const dialog = document.createElement('div')
          dialog.setAttribute('role', 'dialog')
          dialog.innerHTML = '<button>Unsend</button>'
          on(dialog.querySelector('button')!, 'click', () => {
            pressed.push('dialog:Unsend')
            row?.remove()
          })
          root.appendChild(dialog)
        }
      })
    })
    return { pressed }
  }

  it('refuses when the message is not on screen', async () => {
    mount(`<div id="thread">${igRow('ok', true, 'a')}</div>`)

    const outcome = await runScript<Outcome>(
      igDeleteScript({ messageId: '', text: 'nowhere', isOutgoing: true, fromEnd: 0 })
    )

    expect(outcome.ok).toBe(false)
    expect(outcome.error).toContain('not on screen')
  })

  it('names the right reason when Instagram offers no unsend on your own message', async () => {
    mount(
      `<div id="thread"><div role="listitem" class="x1lliihq"><span dir="auto">ok</span></div></div>`
    )

    const outcome = await runScript<Outcome>(
      igDeleteScript({ messageId: '', text: 'ok', isOutgoing: true, fromEnd: 0 })
    )

    expect(outcome.ok).toBe(false)
    expect(outcome.error).toContain('did not offer to unsend')
  })

  it('names the other reason when the message is someone else’s', async () => {
    // Instagram's web client has never let you remove a message someone else
    // sent, so this is a truth about the platform rather than a failure to find
    // a button. The two refusals read very differently to the person who asked,
    // which is why one is chosen by direction rather than written once.
    mount(`<div id="thread"><div role="listitem"><span dir="auto">hi</span></div></div>`)

    const outcome = await runScript<Outcome>(
      igDeleteScript({ messageId: '', text: 'hi', isOutgoing: false, fromEnd: 0 })
    )

    expect(outcome.ok).toBe(false)
    expect(outcome.error).toContain('someone else sent')
  })

  it('unsends the message, and reports success only once it is gone', async () => {
    mount(`<div id="thread">${igRow('ok', true, 'a')}</div>`)
    wireMenu({ item: 'Unsend', onItem: 'delete' })

    const outcome = await runScript<Outcome>(
      igDeleteScript({ messageId: '', text: 'ok', isOutgoing: true, fromEnd: 0 })
    )

    expect(outcome).toEqual({ ok: true })
    expect(marks()).toEqual([])
  })

  it('answers the confirmation Instagram asks before it unsends', async () => {
    mount(`<div id="thread">${igRow('ok', true, 'a')}</div>`)
    const { pressed } = wireMenu({ item: 'Unsend', onItem: 'confirm' })

    const outcome = await runScript<Outcome>(
      igDeleteScript({ messageId: '', text: 'ok', isOutgoing: true, fromEnd: 0 })
    )

    expect(outcome).toEqual({ ok: true })
    // The menu row, then the confirm button. Not the menu row twice: the menu
    // that was already open when the row was pressed is not the question.
    expect(pressed).toEqual(['menu:Unsend', 'dialog:Unsend'])
    expect(marks()).toEqual([])
  })

  it('refuses, having pressed the row exactly once, when no confirmation comes', async () => {
    mount(`<div id="thread">${igRow('ok', true, 'a')}</div>`)
    const { pressed } = wireMenu({ item: 'Unsend', onItem: 'nothing' })

    const outcome = await runScript<Outcome>(
      igDeleteScript({ messageId: '', text: 'ok', isOutgoing: true, fromEnd: 0 })
    )

    expect(outcome.ok).toBe(false)
    expect(outcome.error).toContain('did not confirm')
    // Exactly one press. Pressing the same destructive row a second time because
    // we mistook the menu for the confirmation is how a "no" becomes a "yes".
    expect(pressed).toEqual(['menu:Unsend'])
    expect(marks()).toEqual(['a'])
  })

  it('tells two identical messages apart by counting back from the newest', async () => {
    // An id from Instagram's own API is a real item id the rendered thread
    // carries nowhere, so the row has to be found by its content — and a thread
    // can hold the same words twice. `fromEnd` is what says which one is meant.
    mount(`<div id="thread">${igRow('ok', true, 'first')}${igRow('ok', true, 'second')}</div>`)
    wireMenu({ item: 'Unsend', onItem: 'delete' })

    const newest = await runScript<Outcome>(
      igDeleteScript({ messageId: '', text: 'ok', isOutgoing: true, fromEnd: 0 })
    )

    expect(newest).toEqual({ ok: true })
    expect(marks()).toEqual(['first'])
  })

  it('reaches the older of two identical messages when told to', async () => {
    mount(`<div id="thread">${igRow('ok', true, 'first')}${igRow('ok', true, 'second')}</div>`)
    wireMenu({ item: 'Unsend', onItem: 'delete' })

    const older = await runScript<Outcome>(
      igDeleteScript({ messageId: '', text: 'ok', isOutgoing: true, fromEnd: 1 })
    )

    expect(older).toEqual({ ok: true })
    expect(marks()).toEqual(['second'])
  })

  it('acts on the row its own id names, not on a lookalike', async () => {
    mount(`<div id="thread">${igRow('ok', true, 'first')}${igRow('ok', true, 'second')}</div>`)
    wireMenu({ item: 'Unsend', onItem: 'delete' })

    const outcome = await runScript<Outcome>(
      igDeleteScript({ messageId: 'ig-dom-ok-out-1', text: '', isOutgoing: true, fromEnd: 0 })
    )

    expect(outcome).toEqual({ ok: true })
    expect(marks()).toEqual(['second'])
  })
})

// --- Telegram --------------------------------------------------------------

const tgBubble = (id: string, body: string, outgoing = true): string => `
  <div class="Message${outgoing ? ' own' : ''}" id="${id}">
    <div class="text-content">${body}</div>
    <div class="btn-icon" data-icon="more"></div>
  </div>`

describe('Telegram message identity', () => {
  it('addresses the ids Telegram itself puts on a bubble', async () => {
    // `/a/` puts the message id on the element, `/k/` on `data-mid`. Those are
    // the ids that can be resolved back to a row, so they are the ids to act on.
    const addressable = await runScript<(id: string) => boolean>(
      `const addr = ${TG_ADDRESSABLE};\nreturn addr;`
    )

    expect(addressable('message-12345')).toBe(true)
    expect(addressable('42')).toBe(true)
    // The content-derived fallback names a kind of message, not one row. It is
    // refused rather than guessed at.
    expect(addressable('tg-ok-out-1')).toBe(false)
    expect(addressable('')).toBe(false)
  })
})

describe('Telegram menu script', () => {
  it('refuses a content-derived id without touching the page', async () => {
    mount(`<div id="MiddleColumn">${tgBubble('message-1', 'ok')}</div>`)

    const outcome = await runScript<Outcome>(
      tgMenuScript({ messageId: 'tg-ok-out-1', words: ['delete'] })
    )

    expect(outcome.ok).toBe(false)
    expect(outcome.error).toContain('will not risk touching it')
  })

  it('refuses when the message is not on screen', async () => {
    mount(`<div id="MiddleColumn">${tgBubble('message-1', 'ok')}</div>`)

    const outcome = await runScript<Outcome>(
      tgMenuScript({ messageId: 'message-999', words: ['delete'] })
    )

    expect(outcome.ok).toBe(false)
    expect(outcome.error).toContain('not on screen')
  })

  it('opens the menu from the bubble’s own hover chevron', async () => {
    mount(`<div id="MiddleColumn">${tgBubble('message-1', 'ok')}</div>`)
    const pressed: string[] = []
    on(document, 'click', (e) => {
      const el = e.target as Element
      if (!el || el.getAttribute?.('data-icon') !== 'more') return
      const menu = document.createElement('div')
      menu.innerHTML = '<button>Delete message</button>'
      on(menu.querySelector('button')!, 'click', (ev) =>
        pressed.push(text(ev.currentTarget as Element))
      )
      document.body.appendChild(menu)
    })

    const outcome = await runScript<Outcome>(
      tgMenuScript({ messageId: 'message-1', words: ['delete', 'delete message'] })
    )

    expect(outcome).toEqual({ ok: true })
    expect(pressed).toEqual(['Delete message'])
  })

  it('finds the bubble by data-mid when the id is not the element’s own', async () => {
    // The /k/ client's shape: the id is still Telegram's, so it is addressable —
    // it just is not what `getElementById` can reach.
    mount(
      `<div id="MiddleColumn"><div class="Message" data-mid="77"><div class="text-content">ok</div></div></div>`
    )

    const outcome = await runScript<Outcome>(tgMenuScript({ messageId: '77', words: ['delete'] }))

    // Refused because this fixture's bubble has no chevron and no menu, which is
    // the point: it got as far as looking, so the row itself was found.
    expect(outcome.ok).toBe(false)
    expect(outcome.error).toContain('did not offer its message menu')
  })

  it('falls back to the context menu when no chevron is reachable', async () => {
    mount(
      `<div id="MiddleColumn"><div class="Message" id="message-1"><div class="text-content">ok</div></div></div>`
    )
    // The right-click route. Telegram opens the same menu from a contextmenu
    // event, and a synthetic hover does not always reveal the chevron.
    on(document, 'contextmenu', () => {
      const menu = document.createElement('div')
      menu.innerHTML = '<button>Delete</button>'
      document.body.appendChild(menu)
    })

    const outcome = await runScript<Outcome>(
      tgMenuScript({ messageId: 'message-1', words: ['delete', 'delete message'] })
    )

    expect(outcome).toEqual({ ok: true })
  })

  it('refuses when neither route produces a menu', async () => {
    mount(
      `<div id="MiddleColumn"><div class="Message" id="message-1"><div class="text-content">ok</div></div></div>`
    )

    const outcome = await runScript<Outcome>(
      tgMenuScript({ messageId: 'message-1', words: ['delete'] })
    )

    expect(outcome.ok).toBe(false)
    expect(outcome.error).toContain('did not offer its message menu')
  })
})
