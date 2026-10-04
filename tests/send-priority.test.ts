/**
 * The send-priority contract, and the one behaviour the app's send latency
 * rests on: a user-initiated send owns the platform's page, and every
 * background read steps aside until it is done.
 *
 * Chromium runs the send's round trips and a scrape's on the page's *single*
 * main thread. A scrape that gets there first makes every step of the send queue
 * behind it, which is what turned an instant send into a multi-second one — so
 * the ordering here is not a nicety, it is the fix. These tests pin it down at
 * both levels: the primitive in {@link BasePlatformAdapter}, and the real
 * WhatsApp adapter that consumes it.
 */
import { afterEach, describe, expect, it } from 'vitest'
import {
  BasePlatformAdapter,
  type AdapterContext,
  type PlatformSurface
} from '@main/platforms/base-platform'
import { WhatsAppAdapter } from '@main/platforms/whatsapp'
import { PLATFORM_META } from '@shared/defaults'
import type { WebContents } from 'electron'

/** A promise plus its settlement handles, for holding a send open mid-flight. */
function deferred<T = void>(): {
  promise: Promise<T>
  resolve: (value: T) => void
  reject: (reason: unknown) => void
} {
  let resolve!: (value: T) => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

/** Let queued microtasks and one macrotask run. */
const settleMicrotasks = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))

// ---------------------------------------------------------------------------
// The primitive
// ---------------------------------------------------------------------------

/**
 * A concrete adapter that exists only to reach the protected send-priority
 * helpers. Everything platform-specific is a stub: these tests are about the
 * bookkeeping around a send, not about any platform's DOM.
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

  /** Re-expose the protected surface under names the tests can call. */
  asSend<T>(run: () => Promise<T>): Promise<T> {
    return this.withSendPriority(run)
  }
  sending(): boolean {
    return this.isSending()
  }
  idle(timeoutMs?: number): Promise<void> {
    return this.waitForSendIdle(timeoutMs)
  }
}

describe('withSendPriority', () => {
  it('is idle at rest, and marks the page busy for the whole send', async () => {
    const adapter = new ProbeAdapter()
    expect(adapter.sending()).toBe(false)

    const gate = deferred()
    const send = adapter.asSend(async () => {
      expect(adapter.sending()).toBe(true)
      await gate.promise
      // Still busy across the awaits, not merely at the entry point.
      expect(adapter.sending()).toBe(true)
    })

    await settleMicrotasks()
    expect(adapter.sending()).toBe(true)

    gate.resolve()
    await send
    expect(adapter.sending()).toBe(false)
  })

  it('releases the page when the send throws, and re-throws', async () => {
    // A failed send that left the adapter "busy" forever would starve every
    // background read for the rest of the session — the mini-chat would simply
    // stop updating, with no error to explain why.
    const adapter = new ProbeAdapter()
    await expect(
      adapter.asSend(async () => {
        throw new Error('WhatsApp: no chat found')
      })
    ).rejects.toThrow('no chat found')

    expect(adapter.sending()).toBe(false)
  })

  it('keeps the page held while a nested send is still running', async () => {
    // `sendVoiceNote` delegates to an inner priority block. If the inner return
    // released the page, the reader would resume while the voice note was still
    // being recorded — the exact race the priority exists to prevent.
    const adapter = new ProbeAdapter()
    const inner = deferred()

    const outer = adapter.asSend(() => adapter.asSend(async () => inner.promise))

    await settleMicrotasks()
    // Inner block has returned? No — it is still awaiting. The depth is 2.
    expect(adapter.sending()).toBe(true)

    inner.resolve()
    await outer
    expect(adapter.sending()).toBe(false)
  })

  it('does not let a nested return release an outer hold', async () => {
    const adapter = new ProbeAdapter()
    const after = deferred()

    const outer = adapter.asSend(async () => {
      await adapter.asSend(async () => {}) // returns while the outer still runs
      expect(adapter.sending()).toBe(true)
      await after.promise
    })

    await settleMicrotasks()
    expect(adapter.sending()).toBe(true)

    after.resolve()
    await outer
    expect(adapter.sending()).toBe(false)
  })

  it('is still usable after a send fails', async () => {
    // Guards the depth counter against going negative: if it did, `isSending`
    // would read false forever and no send would ever hold the page again.
    const adapter = new ProbeAdapter()
    await adapter.asSend(async () => {
      throw new Error('boom')
    }).catch(() => undefined)

    const gate = deferred()
    const send = adapter.asSend(() => gate.promise)
    await settleMicrotasks()
    expect(adapter.sending()).toBe(true)
    gate.resolve()
    await send
    expect(adapter.sending()).toBe(false)
  })
})

describe('waitForSendIdle', () => {
  it('resolves immediately when nothing is being sent', async () => {
    const adapter = new ProbeAdapter()
    await expect(adapter.idle()).resolves.toBeUndefined()
  })

  it('holds a reader until the send ends, then releases it', async () => {
    const adapter = new ProbeAdapter()
    const gate = deferred()
    const send = adapter.asSend(() => gate.promise)

    await settleMicrotasks()
    let resumed = false
    const reader = adapter.idle().then(() => {
      resumed = true
    })

    await settleMicrotasks()
    expect(resumed).toBe(false)

    gate.resolve()
    await send
    await reader
    expect(resumed).toBe(true)
  })

  it('wakes every waiting reader, not just the first', async () => {
    const adapter = new ProbeAdapter()
    const gate = deferred()
    const send = adapter.asSend(() => gate.promise)

    await settleMicrotasks()
    const readers = [adapter.idle(), adapter.idle(), adapter.idle()]
    gate.resolve()
    await send
    // A release loop that resolved only waiters[0] would leave two of these
    // hanging until their timeouts — and every subsequent reader behind them.
    await expect(Promise.all(readers)).resolves.toEqual([undefined, undefined, undefined])
  })

  it('gives up after its timeout, so a wedged send cannot starve the reader', async () => {
    // The alternative — waiting forever — means one hung send silently stops the
    // mini-chat from ever updating again.
    const adapter = new ProbeAdapter()
    const gate = deferred()
    const send = adapter.asSend(() => gate.promise)

    await settleMicrotasks()
    await adapter.idle(20)
    // Released by the timeout, while the send is demonstrably still in flight.
    expect(adapter.sending()).toBe(true)

    gate.resolve()
    await send
  })

  it('releases a reader that had already timed out without disturbing the rest', async () => {
    const adapter = new ProbeAdapter()
    const gate = deferred()
    const send = adapter.asSend(() => gate.promise)

    await settleMicrotasks()
    await adapter.idle(20) // times out; its wake stays queued in the adapter
    const late = adapter.idle()
    gate.resolve()
    await send
    await expect(late).resolves.toBeUndefined()
  })
})

// ---------------------------------------------------------------------------
// The real adapter, on a fake page
// ---------------------------------------------------------------------------

/**
 * A page stand-in that can be *parked*: while parked, every script waits on a
 * gate the test controls, so a send can be observed mid-flight instead of
 * racing to its own conclusion. It also records any script that reaches the page
 * while a send is parked — which is precisely the interference being tested for.
 */
function fakeWhatsAppSurface(): {
  surface: PlatformSurface
  /** Hold every subsequent script until {@link release}. */
  park: () => void
  release: () => void
  /** Mark the point from which scripts are attributable to the search. */
  markSearchStarted: () => void
  /** Scripts that reached the page while a send was parked. */
  interference: () => string[]
  /** Total scripts that reached the page, parked or not. */
  pageCalls: () => number
} {
  const state = {
    parked: false,
    gate: Promise.resolve(),
    searchStarted: false,
    interference: [] as string[],
    pageCalls: 0
  }

  let openGate: () => void = () => {}

  const surface: PlatformSurface = {
    id: 'whatsapp',
    // The adapter only ever subscribes to load events on this.
    webContents: { on: () => undefined } as unknown as WebContents,
    loadURL: async () => undefined,
    getURL: () => PLATFORM_META.whatsapp.webUrl,
    isReady: () => true,
    canInput: () => true,
    pasteClipboard: () => undefined,
    reveal: () => undefined,
    hide: () => undefined,
    insertText: async () => undefined,
    pressKey: async () => undefined,
    clickAt: async () => undefined,
    executeJavaScript: async <T>(code: string): Promise<T> => {
      state.pageCalls++
      if (state.parked) {
        if (state.searchStarted) state.interference.push(code)
        await state.gate
      }
      return null as T
    }
  }

  return {
    surface,
    park: () => {
      const gate = deferred()
      openGate = () => gate.resolve()
      state.gate = gate.promise
      state.parked = true
    },
    release: () => {
      state.parked = false
      openGate()
    },
    markSearchStarted: () => {
      state.searchStarted = true
    },
    interference: () => state.interference,
    pageCalls: () => state.pageCalls
  }
}

/**
 * The real adapter, with its login poll pushed far out of the test's way — the
 * poll is a genuine timer that would otherwise fire mid-test and look like a
 * competing page read.
 */
class SlowPollWhatsApp extends WhatsAppAdapter {
  constructor() {
    super()
    this.loginPollFastMs = 600_000
    this.loginPollSlowMs = 600_000
  }
}

describe('WhatsApp adapter — a keystroke never gets in front of a send', () => {
  let adapter: SlowPollWhatsApp | null = null

  afterEach(() => {
    adapter?.dispose()
    adapter = null
  })

  async function initWith(page: ReturnType<typeof fakeWhatsAppSurface>): Promise<SlowPollWhatsApp> {
    const created = new SlowPollWhatsApp()
    const ctx = {
      logger: makeLogger(),
      onStatusChange: () => undefined
    } satisfies AdapterContext
    await created.initialize(page.surface, ctx)
    adapter = created
    return created
  }

  it('defers the search until the send has let go of the page', async () => {
    const page = fakeWhatsAppSurface()
    const wa = await initWith(page)

    page.park()
    // The send parks on its first page round trip, so it is now holding the page.
    const send = wa.sendText('Bob', 'hi there').catch((err: unknown) => err)
    await settleMicrotasks()

    let searchDone = false
    page.markSearchStarted()
    const search = wa.search('bob').then((rows) => {
      searchDone = true
      return rows
    })
    // Give the search a generous head start — far longer than it needs to reach
    // the page — while staying well inside its own deferral budget.
    await new Promise((resolve) => setTimeout(resolve, 60))

    // The load-bearing pair: the search must not have touched the page, and must
    // not have answered from a place the popup would read as "no matches".
    expect(page.interference()).toEqual([])
    expect(searchDone).toBe(false)

    page.release()
    await send
    await expect(search).resolves.toEqual([])
    // …and it really did go on to read the page, so the assertions above are not
    // passing merely because the search never ran at all.
    expect(page.interference()).toHaveLength(0)
    expect(page.pageCalls()).toBeGreaterThan(0)
  })

  it('answers the search after a failed send rather than leaving it empty', async () => {
    // A send that fails must not cost the user their results: an empty array
    // means "no contact matches", which is indistinguishable from "deferred"
    // and would make their list appear to vanish mid-send.
    const page = fakeWhatsAppSurface()
    const wa = await initWith(page)

    page.park()
    const send = wa.sendText('Nobody', 'hi').catch((err: unknown) => err)
    await settleMicrotasks()
    await new Promise((resolve) => setTimeout(resolve, 20))

    page.release()
    const result = await send
    expect(result).toBeInstanceOf(Error)

    // Runs to completion — it reached the page and answered, rather than bailing
    // out because the send had failed.
    const before = page.pageCalls()
    await expect(wa.search('bob')).resolves.toEqual([])
    expect(page.pageCalls()).toBeGreaterThan(before)
  })
})

/** A logger stub: the adapter scopes it and logs at startup. */
function makeLogger(): AdapterContext['logger'] {
  const noop = (): void => undefined
  const logger = { debug: noop, info: noop, warn: noop, error: noop, scoped: () => logger }
  return logger as unknown as AdapterContext['logger']
}
