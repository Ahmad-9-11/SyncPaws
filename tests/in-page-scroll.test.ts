// @vitest-environment jsdom
/**
 * The backward scroll step, executed against a real DOM.
 *
 * `IN_PAGE_SCROLL_BACK_STEP` ships as source text into WhatsApp's own page, so it
 * runs here the way a page runs it: with the prelude's helpers bound to it
 * exactly as `base-platform.ts` defines them. tsc validates a template literal's
 * *shape* and never the JavaScript inside it, so this is the only place that can
 * catch a mistake in it at all — and the mistake this file exists for is subtle
 * enough that it would otherwise ship.
 *
 * It is not a mirror of the chat-list walk with the sign flipped. A client that
 * prepends older history keeps the reader's place by pushing `scrollTop` back
 * *down* afterwards, so a thread parked at 0 still has messages behind it, and a
 * step that decides "no more history" from the offset alone stops the walk at the
 * first screenful — which is precisely the bug where the user can only ever see
 * the newest few messages. The scroller below is written to behave that way,
 * because that is what makes these assertions mean anything.
 */
import { describe, expect, it } from 'vitest'
import { IN_PAGE_SCROLL_BACK_STEP, IN_PAGE_SCROLL_BOTTOM } from '@main/platforms/in-page-scroll'

/** The prelude's helpers, transcribed from `base-platform.ts`. */
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

const waitUntil = async (
  fn: () => unknown,
  timeout = 5000,
  interval = 40
): Promise<unknown> => {
  const start = Date.now()
  for (;;) {
    try {
      const value = fn()
      if (value) return value
    } catch {
      /* not ready yet */
    }
    if (Date.now() - start >= timeout) return null
    await sleep(interval)
  }
}

interface Step {
  rows: string[]
  atTop: boolean
  changed: boolean
  top: number
}

const runStep = (script: string): Promise<Step> =>
  new Function('$', '$$', 'sleep', 'waitUntil', `return (async () => { ${script} })()`)(
    (sel: string, root: ParentNode = document) => root.querySelector(sel),
    (sel: string, root: ParentNode = document) => Array.from(root.querySelectorAll(sel)),
    sleep,
    waitUntil
  ) as Promise<Step>

/**
 * Give an element the scroll geometry jsdom does not compute.
 *
 * jsdom performs no layout, so `scrollHeight` and `clientHeight` are both 0 and
 * every element measures as unscrollable — which would make the finder below
 * return null and the whole test vacuous. `scrollTop` is backed by a real field
 * so assignments are observable, as they are in a browser.
 */
const makeScrollable = (
  el: Element,
  geometry: { scrollHeight: number; clientHeight: number; top?: number }
): void => {
  let top = geometry.top ?? 0
  Object.defineProperty(el, 'scrollHeight', { value: geometry.scrollHeight, configurable: true })
  Object.defineProperty(el, 'clientHeight', { value: geometry.clientHeight, configurable: true })
  Object.defineProperty(el, 'scrollTop', {
    get: () => top,
    set: (value: number) => {
      top = value
    },
    configurable: true
  })
}

/** Body of the step under test: two rows, so "which rows are mounted" is observable. */
const ROWS_SCRIPT = `
  return $$('.message-in, .message-out').map((el) => el.getAttribute('data-id'));
`

const mount = (html: string): void => {
  document.body.innerHTML = html
}

const step = (settleMs = 60): Promise<Step> =>
  runStep(IN_PAGE_SCROLL_BACK_STEP(['#main'], '.message-in, .message-out', ROWS_SCRIPT, settleMs))

describe('IN_PAGE_SCROLL_BACK_STEP', () => {
  it('reads the rows before scrolling, and moves up by rather less than a viewport', async () => {
    mount(`
      <div id="main">
        <div id="pane">
          <div class="message-in" data-id="m3">three</div>
          <div class="message-in" data-id="m4">four</div>
        </div>
      </div>
    `)
    const pane = document.querySelector('#pane') as HTMLElement
    makeScrollable(pane, { scrollHeight: 1000, clientHeight: 400, top: 500 })

    const result = await step()

    // The rows come back as they were *before* the scroll, so the host reads the
    // window it asked about rather than the one that replaced it.
    expect(result.rows).toEqual(['m3', 'm4'])
    expect(result.top).toBe(500)
    // 500 - (400 - 24): a viewport less a small overlap, so a row straddling the
    // boundary is read on both sides of it rather than on neither.
    expect(pane.scrollTop).toBe(124)
  })

  it('finds the scroller by measuring, since the root itself does not scroll', async () => {
    mount(`
      <div id="main">
        <header>Chat</header>
        <div id="pane"><div class="message-in" data-id="m1">one</div></div>
        <footer></footer>
      </div>
    `)
    // #main is the root and does not scroll; the pane nested inside it does.
    makeScrollable(document.querySelector('#main') as HTMLElement, {
      scrollHeight: 800,
      clientHeight: 800
    })
    const pane = document.querySelector('#pane') as HTMLElement
    makeScrollable(pane, { scrollHeight: 1000, clientHeight: 400, top: 300 })

    await step()

    expect(pane.scrollTop).toBe(0)
  })

  it('asks the client for more even when the offset cannot move', async () => {
    mount(`
      <div id="main">
        <div id="pane">
          <div class="message-in" data-id="m1">one</div>
          <div class="message-in" data-id="m2">two</div>
        </div>
      </div>
    `)
    const pane = document.querySelector('#pane') as HTMLElement
    makeScrollable(pane, { scrollHeight: 1000, clientHeight: 400, top: 0 })

    // A client that loads older history in response to the scroll *event* and
    // then restores the reader's place by pushing the offset back down. Nothing
    // here changes `scrollTop` from 0, which is exactly the case a step written
    // around the offset alone gets wrong.
    let fired = 0
    pane.addEventListener('scroll', () => {
      fired += 1
      const older = document.createElement('div')
      older.className = 'message-in'
      older.setAttribute('data-id', 'm0')
      pane.insertBefore(older, pane.firstChild)
    })

    const result = await step()

    expect(fired).toBeGreaterThan(0)
    expect(result.changed).toBe(true)
    // Prepending is progress, so the walk must not stop even though the offset
    // is still at the top.
    expect(result.atTop).toBe(false)
  })

  it('calls the thread finished only at the top with nothing left to prepend', async () => {
    mount(`
      <div id="main">
        <div id="pane"><div class="message-in" data-id="m1">one</div></div>
      </div>
    `)
    const pane = document.querySelector('#pane') as HTMLElement
    makeScrollable(pane, { scrollHeight: 1000, clientHeight: 400, top: 0 })

    const result = await step()

    expect(result.changed).toBe(false)
    expect(result.atTop).toBe(true)
  })

  it('does not call a thread finished while there is still room above', async () => {
    mount(`
      <div id="main">
        <div id="pane"><div class="message-in" data-id="m1">one</div></div>
      </div>
    `)
    const pane = document.querySelector('#pane') as HTMLElement
    // Rows that are already fully scrolled away from the top: the client has more
    // history, it just has not had a reason to render it yet.
    makeScrollable(pane, { scrollHeight: 4000, clientHeight: 400, top: 3600 })

    const result = await step()

    expect(result.atTop).toBe(false)
  })

  it('reports atTop rather than throwing when nothing in the page scrolls', async () => {
    mount(`<div id="main"><div class="message-in" data-id="m1">one</div></div>`)

    const result = await step()

    expect(result.rows).toEqual(['m1'])
    expect(result.atTop).toBe(true)
    expect(result.changed).toBe(false)
  })
})

describe('IN_PAGE_SCROLL_BOTTOM', () => {
  it('puts the thread back at the newest message', async () => {
    mount(`
      <div id="main">
        <div id="pane"><div class="message-in" data-id="m1">one</div></div>
      </div>
    `)
    const pane = document.querySelector('#pane') as HTMLElement
    makeScrollable(pane, { scrollHeight: 4000, clientHeight: 400, top: 120 })

    await runStep(IN_PAGE_SCROLL_BOTTOM(['#main']))

    // A history walk ends deep in last month otherwise, in a window the user may
    // be looking at.
    expect(pane.scrollTop).toBe(4000)
  })

  it('is harmless when nothing in the page scrolls', async () => {
    mount(`<div id="main"></div>`)
    await expect(runStep(IN_PAGE_SCROLL_BOTTOM(['#main']))).resolves.toBe(true)
  })
})
