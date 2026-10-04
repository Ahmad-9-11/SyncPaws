/**
 * A send that did not happen must not be reported as one that did.
 *
 * The report this pins down: "my first text message doesn't get sent — after the
 * first one all the messages get sent". The first send of a conversation is the
 * one that fails, because it is the only one where the composer has just been
 * reached by a click rather than still holding focus from the last send, and
 * where the platform's send button is still re-rendering from empty to filled.
 *
 * What made that a *silent* loss rather than an error is that neither
 * `submitComposer` nor `typeTextAndSend` ever looked at what happened: one
 * returned `true` unconditionally, the other discarded even that and logged
 * 'sent text message' regardless. The user got no message and no explanation.
 *
 * These tests hold the new contract in place — the composer is the witness, and
 * a send is only a success when it comes back empty — and, just as importantly,
 * hold the *old* contract in place for the image and audio paths, where the
 * composer is empty either way and an honest check is not available.
 */
import { describe, expect, it } from 'vitest'
import {
  BasePlatformAdapter,
  type AdapterContext,
  type PlatformSurface
} from '@main/platforms/base-platform'
import { PLATFORM_META } from '@shared/defaults'
import type { WebContents } from 'electron'

function makeLogger(): AdapterContext['logger'] {
  const noop = (): void => undefined
  const logger = { debug: noop, info: noop, warn: noop, error: noop, scoped: () => logger }
  return logger as unknown as AdapterContext['logger']
}

/**
 * A page stand-in that answers the two scripts the submit path actually asks.
 *
 * Distinguishing them by their source is deliberate: these tests are about which
 * question the adapter asks the page, and answering a script we did not expect
 * would be answering a question nobody asked. Any other script gets `null`, which
 * is what a page with nothing to say returns.
 */
function fakePage(opts: {
  /** Whether the send button is on screen and measureable. */
  sendButton: boolean
  /**
   * What the composer reads as, in order, one entry per confirmation the adapter
   * asks for. The last entry repeats.
   *
   * One entry per *confirmation*, not per in-page poll: the polling loop lives
   * inside the page script, so however long the page takes to settle is a single
   * round trip from out here — which is the whole point of writing it that way.
   */
  composerReads: boolean[]
}): {
  surface: PlatformSurface
  pressedKeys: string[]
  clicks: Array<{ x: number; y: number }>
  confirmations: () => number
} {
  const pressedKeys: string[] = []
  const clicks: Array<{ x: number; y: number }> = []
  let confirmations = 0

  const surface: PlatformSurface = {
    id: 'whatsapp',
    webContents: { on: () => undefined } as unknown as WebContents,
    loadURL: async () => undefined,
    getURL: () => PLATFORM_META.whatsapp.webUrl,
    isReady: () => true,
    canInput: () => true,
    pasteClipboard: () => undefined,
    reveal: () => undefined,
    hide: () => undefined,
    insertText: async () => undefined,
    pressKey: async (key: string) => {
      pressedKeys.push(key)
    },
    clickAt: async (x: number, y: number) => {
      clicks.push({ x, y })
    },
    executeJavaScript: async <T>(code: string): Promise<T> => {
      // The send-button measurement: it is the only script that measures a box.
      if (code.includes('!visible(b)')) {
        return (opts.sendButton ? { x: 40, y: 50 } : null) as T
      }
      // The confirmation that the composer came back empty.
      if (code.includes('readField(el).trim().length === 0')) {
        const answers = opts.composerReads
        const answer = answers[Math.min(confirmations, answers.length - 1)] ?? false
        confirmations += 1
        return answer as T
      }
      return null as T
    }
  }

  return { surface, pressedKeys, clicks, confirmations: () => confirmations }
}

/**
 * Reaches the protected submit helpers. Everything platform-specific is a stub —
 * these tests are about whether a submit is *checked*, not about any platform's
 * DOM.
 */
class ProbeAdapter extends BasePlatformAdapter {
  constructor() {
    super(PLATFORM_META.whatsapp)
  }

  async isLoggedIn(): Promise<boolean> {
    return true
  }
  async search(): Promise<import('@shared/types').SearchResult[]> {
    return []
  }
  async getRecentChats(): Promise<import('@shared/types').SearchResult[]> {
    return []
  }
  async sendClipboardContent(): Promise<void> {}
  async sendText(): Promise<void> {}
  protected async navigateToChat(): Promise<void> {}

  async submit(
    sendSelector?: string,
    composerSelectors?: readonly string[]
  ): Promise<boolean> {
    return this.submitComposer(sendSelector, composerSelectors)
  }
}

async function initWith(page: ReturnType<typeof fakePage>): Promise<ProbeAdapter> {
  const adapter = new ProbeAdapter()
  const ctx = { logger: makeLogger(), onStatusChange: () => undefined } satisfies AdapterContext
  await adapter.initialize(page.surface, ctx)
  return adapter
}

const SEND = 'button[aria-label="Send"]'
const COMPOSER = ['div[contenteditable="true"]']

describe('submitComposer — a text send is confirmed, not assumed', () => {
  it('reports success when the composer comes back empty', async () => {
    const page = fakePage({ sendButton: true, composerReads: [true] })
    const adapter = await initWith(page)

    await expect(adapter.submit(SEND, COMPOSER)).resolves.toBe(true)
    adapter.dispose()
  })

  it('reports failure when the composer keeps the message', async () => {
    // The heartbeat of the whole fix: this is the first message of a conversation
    // that never left. Previously this returned `true` and the caller logged
    // 'sent text message', so the user saw a checkmark and the contact saw
    // nothing.
    const page = fakePage({ sendButton: false, composerReads: [false] })
    const adapter = await initWith(page)

    await expect(adapter.submit(SEND, COMPOSER)).resolves.toBe(false)
    // It did try: Enter first, then the send button it could not measure.
    expect(page.pressedKeys).toContain('Enter')
    adapter.dispose()
  })

  it('re-checks after falling back to the button, and accepts a late send', async () => {
    // Enter is not trusted on its own: the composer is read again after the
    // button fallback, which is what lets a send that only takes on the second
    // attempt be reported as the success it is rather than as a failure.
    const page = fakePage({ sendButton: false, composerReads: [false, true] })
    const adapter = await initWith(page)

    await expect(adapter.submit(SEND, COMPOSER)).resolves.toBe(true)
    expect(page.confirmations()).toBe(2)
    adapter.dispose()
  })

  it('prefers the measured button and confirms the click', async () => {
    const page = fakePage({ sendButton: true, composerReads: [true] })
    const adapter = await initWith(page)

    await adapter.submit(SEND, COMPOSER)
    expect(page.clicks).toEqual([{ x: 40, y: 50 }])
    // With the click confirmed there is no reason to also press Enter, which
    // would risk a second dispatch.
    expect(page.pressedKeys).not.toContain('Enter')
    adapter.dispose()
  })
})

describe('submitComposer — the attachment paths keep their old contract', () => {
  it('still reports success for a send it cannot check', async () => {
    // Images and audio leave the composer empty either way, so emptiness proves
    // nothing about them and the check is deliberately not applied. This is the
    // behaviour the image path has always had, and it is load-bearing: it is the
    // path that already works.
    const page = fakePage({ sendButton: true, composerReads: [false] })
    const adapter = await initWith(page)

    await expect(adapter.submit(SEND)).resolves.toBe(true)
    adapter.dispose()
  })

  it('does not ask the page about a composer it was not given', async () => {
    const page = fakePage({ sendButton: false, composerReads: [false] })
    const adapter = await initWith(page)

    await expect(adapter.submit(SEND)).resolves.toBe(true)
    expect(page.confirmations()).toBe(0)
    adapter.dispose()
  })
})
