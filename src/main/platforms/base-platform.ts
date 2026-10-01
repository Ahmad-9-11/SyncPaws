/**
 * The platform adapter contract and the abstract base every adapter extends.
 *
 * Design goals (these drive the whole app's extensibility):
 *  - A new platform is ONE new file: subclass {@link BasePlatformAdapter},
 *    implement the DOM-specific bits, register it. Core app logic never changes.
 *  - Every platform-specific CSS selector lives inside that platform's file, so
 *    a UI change on the platform's side is a one-file fix.
 *  - Nothing here reaches the network or stores content. Adapters only *drive*
 *    the platform's own already-logged-in web UI inside an isolated view.
 *  - Failure is contained: a broken selector degrades one platform to a
 *    "reconnect" hint, it never throws into the popup.
 */
import type { WebContents } from 'electron'
import type {
  ChatMessage,
  ClipboardImage,
  PlatformConnectionState,
  PlatformId,
  PlatformMeta,
  PresenceState,
  SearchResult
} from '@shared/types'
import type { Logger } from '@main/logger'

/** The keys adapters need to synthesise. Implemented in `views/view-host.ts`. */
export type SurfaceKey = 'Enter' | 'Escape' | 'Backspace' | 'ArrowDown' | 'ArrowUp' | 'Tab'

/**
 * The minimal capability surface an adapter needs from its hidden web view.
 * Backed by a `WebContentsView` in production (see `views/view-host.ts`), but
 * defined as an interface so adapters stay decoupled from the concrete Electron
 * view class — and so they can be unit-tested against a fake.
 *
 * The input methods here are deliberately *focus-independent*: the host window
 * is never shown, and Chromium refuses `execCommand('insertText')`,
 * `webContents.paste()` and `sendInputEvent()` on an unfocused frame. Everything
 * that must actually reach the page goes through the DevTools Input domain.
 */
export interface PlatformSurface {
  readonly id: PlatformId
  readonly webContents: WebContents
  loadURL(url: string, timeoutMs?: number): Promise<void>
  getURL(): string
  /** Evaluate code in the page and resolve with its JSON-serialisable result. */
  executeJavaScript<T = unknown>(code: string): Promise<T>
  /** Type text at the caret of whatever the page currently has focused. */
  insertText(text: string): Promise<void>
  /** Synthesise a real keydown/keyup pair. */
  pressKey(key: SurfaceKey): Promise<void>
  /** Click at viewport coordinates, driving the browser's own pointer pipeline. */
  clickAt(x: number, y: number): Promise<void>
  /** True when background input is available (the debugger could be attached). */
  canInput(): boolean
  /** Paste the OS clipboard into the focused element — needs a visible window. */
  pasteClipboard(): void
  /** Bring this platform's view to the front and make it visible. */
  reveal(): void
  hide(): void
  /** True once the initial page load has finished at least once. */
  isReady(): boolean
}

/**
 * Tri-state login read. The distinction matters: a slow-booting web app is
 * neither logged in nor logged *out*, and reporting `out` in that window is what
 * made SyncPaws tell users "not logged in" while they were perfectly logged in.
 */
export type LoginState = 'in' | 'out' | 'unknown'

/** Services the host provides to every adapter. */
export interface AdapterContext {
  logger: Logger
  /** Report a connection/health change so the UI can react (reconnect hints etc). */
  onStatusChange(state: PlatformConnectionState, message?: string): void
}

/** The public contract the rest of the app depends on. */
export interface PlatformAdapter {
  readonly meta: PlatformMeta
  readonly id: PlatformId

  /** Attach to a (freshly navigated) view. Called once by the view host. */
  initialize(surface: PlatformSurface, ctx: AdapterContext): Promise<void>
  isLoggedIn(): Promise<boolean>
  search(query: string): Promise<SearchResult[]>
  getRecentChats(limit: number): Promise<SearchResult[]>
  /** Fetch recent messages from a conversation thread for the Mini-Chat view. */
  getChatMessages(chatId: string, limit?: number): Promise<ChatMessage[]>
  /** Dispatch typing status to the conversation. */
  sendTyping?(chatId: string, isTyping: boolean): Promise<void>
  /** Reveal the platform's real view and navigate to the given chat. */
  openChat(chatId: string): Promise<void>
  /** Open the chat, put the clipboard image in its composer and send it. */
  sendClipboardContent(chatId: string, image?: ClipboardImage): Promise<void>
  /**
   * Type `text` into the chat's composer and send it — in the *background*,
   * without revealing the platform window. This is SyncPaws' primary action:
   * a quick DM to anyone across your logged-in apps from one little bar.
   */
  sendText(chatId: string, text: string): Promise<void>
  /** Send a recorded voice note as a real audio file / media message. */
  sendVoiceNote?(chatId: string, audioDataUrl: string, duration?: string): Promise<void>
  /** Trigger native playback of an incoming voice note on the platform view. */
  playVoiceNote?(chatId: string, messageId?: string, text?: string): Promise<boolean>
  dispose(): void
}

/**
 * In-page helper prelude injected ahead of every adapter script. Keeps the
 * per-adapter bodies terse and consistent. Runs in the platform page's own
 * context (isolated world), so it can see the platform's DOM but nothing of
 * SyncPaws.
 */
const IN_PAGE_PRELUDE = /* js */ `
  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
  // Try each selector in turn; return the first match (resilience to UI churn).
  const pick = (sels, root = document) => {
    for (const s of sels) { const el = root.querySelector(s); if (el) return el; }
    return null;
  };
  const pickAll = (sels, root = document) => {
    for (const s of sels) { const els = root.querySelectorAll(s); if (els.length) return Array.from(els); }
    return [];
  };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const text = (el) => (el && el.textContent ? el.textContent.trim() : '');
  const visible = (el) => !!(el && (el.offsetWidth || el.offsetHeight || el.getClientRects().length));
  const waitFor = async (sel, timeout = 8000) => {
    const start = Date.now();
    while (Date.now() - start < timeout) {
      const el = typeof sel === 'function' ? sel() : $(sel);
      if (el) return el;
      await sleep(25);
    }
    return null;
  };
  // Read a field's current content, whichever kind of field it is.
  const readField = (el) => (!el ? '' : (el.isContentEditable ? el.textContent : el.value) || '');
  /**
   * Focus a field and select everything in it, so the caller's insertText
   * REPLACES the old content instead of appending to it.
   */
  const focusField = (el) => {
    if (!el) return false;
    try {
      el.scrollIntoView({ block: 'center', inline: 'nearest' });
      el.focus({ preventScroll: true });
      if (el.isContentEditable) {
        const target = el.querySelector('p.selectable-text, p, span[data-lexical-text="true"], span') || el;
        const range = document.createRange();
        range.selectNodeContents(target);
        range.collapse(false);
        const sel = window.getSelection();
        if (sel) {
          sel.removeAllRanges();
          sel.addRange(range);
        }
      } else if (el.select) {
        el.select();
      }
    } catch (e) {}
    return true;
  };
  // Where to aim a real click. Null when the element has no laid-out box.
  const centerOf = (el) => {
    if (!el) return null;
    const r = el.getBoundingClientRect();
    if (!r.width || !r.height) return null;
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  };
  // Last-resort typing for pages that ignore synthetic selection.
  const typeInto = (el, value) => {
    if (!el) return false;
    focusField(el);
    if (el.isContentEditable) {
      try {
        const dt = new DataTransfer();
        dt.setData('text/plain', value);
        const pasteEvt = new ClipboardEvent('paste', {
          clipboardData: dt,
          bubbles: true,
          cancelable: true
        });
        el.dispatchEvent(pasteEvt);
      } catch (e) {}
      if (!readField(el).includes(value)) {
        try {
          document.execCommand('selectAll', false, null);
          document.execCommand('insertText', false, value);
        } catch (e) {}
      }
      if (!readField(el).includes(value)) {
        const p = el.querySelector('p.selectable-text, p') || el;
        p.textContent = value;
        el.dispatchEvent(new InputEvent('input', { bubbles: true, data: value, inputType: 'insertText' }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
      }
    } else {
      const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
      if (setter) setter.call(el, value);
      else el.value = value;
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
    }
    return true;
  };
  /**
   * Hand a file (image, audio, document) to the page via clipboard paste,
   * scoped file input assignment, and drag & drop.
   */
  const attachFile = async (el, dataUrl, filename) => {
    if (!dataUrl) return false;
    let file;
    try {
      const res = await fetch(dataUrl);
      const blob = await res.blob();
      file = new File([blob], filename || 'file', { type: blob.type || 'image/jpeg' });
    } catch (e) {
      const comma = dataUrl.indexOf(',');
      const meta = dataUrl.slice(0, comma);
      const mime = (meta.match(/data:([^;]+)/) || [])[1] || 'image/jpeg';
      const binary = atob(dataUrl.slice(comma + 1));
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
      file = new File([bytes], filename || 'file', { type: mime });
    }
    const dt = new DataTransfer();
    dt.items.add(file);

    // 1. Direct synthetic paste on composer (standard for WhatsApp, Instagram, Telegram, Discord)
    if (el) {
      try {
        el.focus({ preventScroll: true });
        el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
      } catch (e) {}
    }

    // 2. Scoped file input check within active message/composer region (avoids triggering global sidebar inputs)
    const composerRegion = el?.closest('form, div[role="main"], div[role="region"], footer') || document.querySelector('div[role="main"]');
    if (composerRegion) {
      const fileInputs = Array.from(composerRegion.querySelectorAll('input[type="file"]'));
      for (const inp of fileInputs) {
        try {
          inp.files = dt.files;
          inp.dispatchEvent(new Event('change', { bubbles: true }));
        } catch (e) {}
      }
    }

    // 3. Drag & drop on the active message container
    const dropTarget = el?.closest('div[role="main"], div[role="region"], #main') || document.querySelector('#main');
    if (dropTarget) {
      try {
        dropTarget.dispatchEvent(new DragEvent('dragenter', { dataTransfer: dt, bubbles: true, cancelable: true }));
        dropTarget.dispatchEvent(new DragEvent('dragover', { dataTransfer: dt, bubbles: true, cancelable: true }));
        dropTarget.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }));
      } catch (e) {}
    }

    return true;
  };
  const pasteFile = (el, dataUrl, filename) => attachFile(el, dataUrl, filename);
  const pasteImage = (el, dataUrl, filename) => attachFile(el, dataUrl, filename || 'screenshot.jpg');
`

export interface BuildResultInput {
  chatId: string
  name: string
  username?: string
  subtitle?: string
  avatarUrl?: string
  presence?: PresenceState
  lastActivityAt?: number
  matchScore?: number
  matchedInMessage?: boolean
  matchedByPlatform?: boolean
  unread?: boolean
}

/**
 * Shared orchestration: readiness guards, timeouts, error containment, status
 * reporting and clipboard-paste sending. Subclasses supply only the
 * platform-specific selectors and script bodies.
 */
export abstract class BasePlatformAdapter implements PlatformAdapter {
  readonly meta: PlatformMeta
  protected surface: PlatformSurface | null = null
  protected ctx: AdapterContext | null = null
  protected log!: Logger

  /** How often to re-read login state before / after we've seen a session. */
  protected loginPollFastMs = 2000
  protected loginPollSlowMs = 45000
  private loginTimer: ReturnType<typeof setTimeout> | null = null
  private lastStatus: { state: PlatformConnectionState; message?: string } | null = null
  private disposed = false

  /**
   * How many user-initiated sends are currently driving this platform's page.
   *
   * A send is a handful of tiny round trips; a background read (the mini-chat's
   * poll, the recents scrape) is one big script. Chromium runs both on the page's
   * single main thread, so a read that gets there first makes *every* step of the
   * send queue behind it — which is exactly what turned an instant send into a
   * multi-second one. Reads consult this and step aside instead of competing.
   */
  private sendDepth = 0
  private sendIdleWaiters: Array<() => void> = []

  constructor(meta: PlatformMeta) {
    this.meta = meta
  }

  get id(): PlatformId {
    return this.meta.id
  }

  async initialize(surface: PlatformSurface, ctx: AdapterContext): Promise<void> {
    this.surface = surface
    this.ctx = ctx
    this.log = ctx.logger.scoped(this.meta.id)
    this.log.info(`initialising (${this.meta.webUrl})`)
    this.emitStatus('connecting')

    // Attach load listener to restart login poll on successful load
    surface.webContents.on('did-finish-load', () => this.startLoginWatch())

    // Handle failed loads gracefully (e.g. temporary network hiccups / service restarts)
    surface.webContents.on('did-fail-load', (_event, errorCode, errorDescription) => {
      this.log.warn(`${this.meta.id} load failed (${errorCode}: ${errorDescription})`)
      if (errorCode === -2 || errorCode === -3 || errorCode === -105 || errorCode === -106) {
        setTimeout(async () => {
          if (this.disposed || !this.surface) return
          try {
            await this.loadInitialUrl(this.surface)
            await this.refreshLoginStatus()
          } catch {
            /* best-effort retry */
          }
        }, 2500)
      }
    })

    try {
      await this.loadInitialUrl(surface)
    } catch (err) {
      this.log.warn(`initial load for ${this.meta.id} failed, will retry:`, err)
      setTimeout(async () => {
        if (this.disposed || !this.surface) return
        try {
          await this.loadInitialUrl(this.surface)
          await this.refreshLoginStatus()
        } catch {
          /* best-effort retry */
        }
      }, 2500)
    }

    this.startLoginWatch()
    await this.refreshLoginStatus()
  }

  /**
   * Load the platform's web app. Overridable for the platforms that ship more
   * than one web client and need a fallback URL (Telegram's /a/ and /k/), so
   * they don't have to reimplement the status/poll lifecycle to get one.
   */
  protected async loadInitialUrl(surface: PlatformSurface): Promise<void> {
    await surface.loadURL(this.meta.webUrl)
  }

  /**
   * Re-check login and emit the resulting status, then schedule the next check.
   * Fast while the answer is still unknown or negative, slow once connected —
   * so a session that appears (or expires) later is always noticed.
   */
  async refreshLoginStatus(): Promise<void> {
    if (this.disposed || !this.surface) return
    let next: LoginState = 'unknown'
    try {
      next = await this.readLoginState()
    } catch (err) {
      this.log.debug('login probe failed', err)
    }
    if (next === 'in') this.emitStatus('connected')
    else if (next === 'out') this.emitStatus('disconnected')
    // 'unknown' → say nothing: keep whatever we last reported (initially
    // 'connecting'), rather than claiming a logged-in user is signed out.
    this.scheduleLoginPoll(next === 'in' ? this.loginPollSlowMs : this.loginPollFastMs)
  }

  /**
   * Tri-state login read. Adapters should override this instead of relying on
   * the boolean {@link isLoggedIn}, so a still-booting page reports `unknown`.
   */
  protected async readLoginState(): Promise<LoginState> {
    return (await this.isLoggedIn()) ? 'in' : 'out'
  }

  /** (Re)start the login poll from its fast cadence. */
  protected startLoginWatch(): void {
    if (this.disposed) return
    this.scheduleLoginPoll(this.loginPollFastMs)
  }

  private scheduleLoginPoll(delayMs: number): void {
    if (this.loginTimer) clearTimeout(this.loginTimer)
    if (this.disposed) return
    this.loginTimer = setTimeout(() => {
      this.loginTimer = null
      void this.refreshLoginStatus()
    }, delayMs)
  }

  /** Emit a status change, but only when something actually changed. */
  protected emitStatus(state: PlatformConnectionState, message?: string): void {
    if (this.lastStatus && this.lastStatus.state === state && this.lastStatus.message === message) {
      return
    }
    this.lastStatus = { state, message }
    this.ctx?.onStatusChange(state, message)
  }

  // --- Abstract, platform-specific surface ---------------------------------

  abstract isLoggedIn(): Promise<boolean>
  abstract search(query: string): Promise<SearchResult[]>
  abstract getRecentChats(limit: number): Promise<SearchResult[]>
  abstract sendClipboardContent(chatId: string, image?: ClipboardImage): Promise<void>
  abstract sendText(chatId: string, text: string): Promise<void>

  /**
   * Fetch recent messages from a conversation. Default returns empty array;
   * full adapters override this.
   */
  async getChatMessages(_chatId: string, _limit = 20): Promise<ChatMessage[]> {
    return []
  }

  /**
   * Dispatch typing indicator to the platform composer.
   */
  async sendTyping(_chatId: string, _isTyping: boolean): Promise<void> {}

  /**
   * The explicit "take me to this conversation" action (the popup's per-row
   * open button, etc.): bring the platform's view on-screen, then navigate.
   * Sending deliberately does NOT go through here — see `navigateToChat`.
   */
  async openChat(chatId: string): Promise<void> {
    this.reveal()
    await this.navigateToChat(chatId)
  }

  /**
   * Navigate the (possibly hidden) view to a chat *without* revealing it.
   * The send flow uses this so the platform window never steals focus — which
   * would blur-dismiss the popup mid-send and hide its per-target result ticks.
   * Background operation is safe: views are kept full-size and unthrottled.
   */
  protected abstract navigateToChat(chatId: string): Promise<void>

  dispose(): void {
    this.disposed = true
    if (this.loginTimer) clearTimeout(this.loginTimer)
    this.loginTimer = null
    this.surface = null
    this.ctx = null
  }

  // --- Protected helpers for subclasses ------------------------------------

  /**
   * Run a user-initiated send with priority over background reads. Sending is the
   * one thing the user is actually waiting on, so for its duration the page is
   * declared busy and every poll-driven scrape defers (see {@link waitForSendIdle}).
   */
  protected async withSendPriority<T>(run: () => Promise<T>): Promise<T> {
    this.sendDepth++
    try {
      return await run()
    } finally {
      this.sendDepth--
      if (this.sendDepth <= 0) {
        this.sendDepth = 0
        const waiters = this.sendIdleWaiters
        this.sendIdleWaiters = []
        for (const wake of waiters) wake()
      }
    }
  }

  /** True while a send is driving the page. Background reads should stand down. */
  protected isSending(): boolean {
    return this.sendDepth > 0
  }

  /**
   * Resolve once no send is in flight — or after `timeoutMs`, so a wedged send can
   * never permanently starve the reader that keeps the mini-chat live.
   */
  protected waitForSendIdle(timeoutMs = 3000): Promise<void> {
    if (this.sendDepth === 0) return Promise.resolve()
    return new Promise<void>((resolve) => {
      let settled = false
      const wake = (): void => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        resolve()
      }
      const timer = setTimeout(wake, timeoutMs)
      this.sendIdleWaiters.push(wake)
    })
  }

  /** Reveal this platform's real view (used by openChat/send). */
  protected reveal(): void {
    this.surface?.reveal()
  }

  /** JSON-encode a value for safe inlining into an injected script. */
  protected q(value: unknown): string {
    return JSON.stringify(value)
  }

  /**
   * Run an async script body in the page with the shared prelude available.
   * On any error the platform is marked degraded and `fallback` is returned, so
   * a broken selector never propagates into the popup.
   */
  protected async run<T>(
    body: string,
    opts: { fallback: T; timeoutMs?: number; degradeOnError?: boolean; label?: string }
  ): Promise<T> {
    const surface = this.surface
    if (!surface || !surface.isReady()) return opts.fallback
    const code = `(async () => {${IN_PAGE_PRELUDE}\n${body}\n})()`
    try {
      const result = await this.withTimeout(
        surface.executeJavaScript<T>(code),
        opts.timeoutMs ?? 9000,
        opts.label ?? 'script'
      )
      return result
    } catch (err) {
      if (opts.degradeOnError !== false) {
        this.reportDegraded(`${opts.label ?? 'A page action'} failed`, err)
      } else {
        this.log.debug(`${opts.label ?? 'script'} error (non-degrading)`, err)
      }
      return opts.fallback
    }
  }

  /** Race a promise against a timeout, rejecting if it overruns. */
  protected withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms)
      promise.then(
        (v) => {
          clearTimeout(timer)
          resolve(v)
        },
        (e) => {
          clearTimeout(timer)
          reject(e)
        }
      )
    })
  }

  /** Normalise a raw scrape row into a full SearchResult with sane defaults. */
  protected buildResult(input: BuildResultInput): SearchResult {
    return {
      platformId: this.meta.id,
      chatId: input.chatId,
      name: input.name,
      username: input.username,
      subtitle: input.subtitle,
      avatarUrl: input.avatarUrl,
      presence: input.presence ?? 'unknown',
      lastActivityAt: input.lastActivityAt,
      matchScore: input.matchScore ?? 0.5,
      matchedInMessage: input.matchedInMessage,
      matchedByPlatform: input.matchedByPlatform,
      unread: input.unread
    }
  }

  /** Mark this platform degraded with a user-facing reconnect hint. */
  protected reportDegraded(message: string, err?: unknown): void {
    this.log.warn(`degraded: ${message}`, err ?? '')
    this.emitStatus('degraded', message)
  }

  // --- focus-independent input ---------------------------------------------

  /**
   * Put `text` into a field (a search box or a composer) and confirm it landed.
   *
   * This is the workhorse that makes background operation possible. The page is
   * asked to focus the field and select its contents; the text is then typed
   * through the browser's real input pipeline so the platform's own framework
   * sees genuine input events. `expectText: false` suits composers that
   * transform what you type (emoji, mentions) where only "not empty" is checkable.
   */
  protected async fillField(opts: {
    selectors: readonly string[]
    text: string
    timeoutMs?: number
    expectText?: boolean
    label?: string
  }): Promise<boolean> {
    const surface = this.surface
    if (!surface) return false
    const label = opts.label ?? `${this.meta.id}: fill field`
    const sels = this.q(opts.selectors)

    // 1. Locate the field and decide, in a single round trip, whether a real
    //    browser click is still needed. Every round trip here is paid on every
    //    send, and in the common case — the composer still holds focus from the
    //    previous message — both the click and the follow-up focus script are
    //    pure latency.
    //
    //    Ordering is load-bearing: a real click collapses the caret wherever it
    //    lands, so focusField (which selects the existing content so insertText
    //    REPLACES rather than appends) must run *after* the click, never before.
    const aim = await this.run<{ focused: boolean; x: number; y: number } | null>(
      `const el = await waitFor(() => pick(${sels}), ${opts.timeoutMs ?? 6000});
       if (!el) return null;
       if (document.activeElement === el || el.contains(document.activeElement)) {
         focusField(el);
         return { focused: true, x: -1, y: -1 };
       }
       el.scrollIntoView({ block: 'center', inline: 'nearest' });
       await sleep(30);
       const c = centerOf(el);
       return { focused: false, x: c ? c.x : -1, y: c ? c.y : -1 };`,
      { fallback: null, degradeOnError: false, label: `${label}: locate` }
    )

    // 2. Click for the caret, then select the contents — only when not already focused.
    if (aim && !aim.focused) {
      if (aim.x >= 0) {
        try {
          await surface.clickAt(aim.x, aim.y)
        } catch (err) {
          this.log.debug(`${label}: CDP click unavailable`, err)
        }
      }
      await this.run<boolean>(
        `const el = pick(${sels});
         if (!el) return false;
         return focusField(el);`,
        { fallback: false, degradeOnError: false, label }
      )
    }

    // 3. Insert text via CDP input pipeline
    try {
      await surface.insertText(opts.text)
    } catch (err) {
      this.log.debug(`${label}: CDP insertText unavailable, falling back`, err)
    }

    // 4. Verify and fallback to synthetic in-page typing. Polled finely: the text
    //    almost always lands within a frame, and a coarse 50ms tick meant every
    //    send waited out most of a tick it didn't need.
    return this.run<boolean>(
      `const want = ${this.q(opts.text)};
       const el = pick(${sels});
       if (!el) return false;
       const holds = () => { const v = readField(el).trim();
         return ${opts.expectText === false ? 'v.length > 0' : 'v === want.trim() || v.includes(want.trim())'}; };
       for (let i = 0; i < 34 && !holds(); i++) await sleep(15);
       if (holds()) return true;
       typeInto(el, want);
       await sleep(80);
       return holds();`,
      { fallback: false, degradeOnError: false, label: `${label}: verify` }
    )
  }

  /**
   * Click a real element: measure it in the page, then drive the pointer at
   * those coordinates. Necessary because several platforms (WhatsApp's chat list
   * most notably) ignore `element.click()` and every synthetic event sequence —
   * only browser-level input opens a chat.
   *
   * `elExpr` is a JS expression evaluated in the page that yields the element,
   * e.g. `pick(SEL.composer)` or `$$(SEL.row)[2]`.
   */
  protected async clickElement(
    elExpr: string,
    opts: { timeoutMs?: number; label?: string } = {}
  ): Promise<boolean> {
    const surface = this.surface
    if (!surface) return false
    const label = opts.label ?? `${this.meta.id}: click`
    const spot = await this.run<{ x: number; y: number } | null>(
      `const el = await waitFor(() => (${elExpr}), ${opts.timeoutMs ?? 5000});
       if (!el) return null;
       el.scrollIntoView({ block: 'center', inline: 'nearest' });
       await sleep(30);
       return centerOf(el);`,
      { fallback: null, degradeOnError: false, label }
    )
    if (!spot) return false
    try {
      await surface.clickAt(spot.x, spot.y)
      return true
    } catch (err) {
      this.log.debug(`${label}: CDP click unavailable, falling back`, err)
      return this.run<boolean>(
        `const el = ${elExpr};
         if (!el) return false;
         (el.closest('button,[role="button"],[role="row"],[role="listitem"]') || el).click();
         return true;`,
        { fallback: false, degradeOnError: false, label: `${label}: fallback` }
      )
    }
  }

  /** Press a key in the page, swallowing the "no input available" case. */
  protected async pressKey(key: SurfaceKey): Promise<boolean> {
    try {
      await this.surface?.pressKey(key)
      return true
    } catch (err) {
      this.log.debug(`${this.meta.id}: could not press ${key}`, err)
      return false
    }
  }

  /** Brief in-page pause that never degrades the platform on failure. */
  protected settle(ms: number): Promise<void> {
    return this.run<void>(`await sleep(${ms});`, {
      fallback: undefined,
      degradeOnError: false,
      label: 'settle'
    })
  }

  /**
   * Send whatever is now in the composer: click the platform's send button if it
   * appears, else press Enter (which nearly every chat composer submits on).
   */
  protected async submitComposer(
    sendSelector?: string,
    /**
     * Text-send only: the composer's selectors. Lets an emptied composer be read
     * as "Enter already sent it", so the button fallback is skipped rather than
     * firing a second dispatch. Omitted for image/audio sends, where the composer
     * is empty either way and so emptiness proves nothing.
     */
    sentWhenEmpty?: readonly string[]
  ): Promise<boolean> {
    const sendSels = sendSelector ? this.q(sendSelector.split(',')) : null

    // 1. One round trip both decides whether a send button is usable and measures
    //    it. This used to be a visibility probe, then a second lookup inside
    //    clickElement, then an 80ms page sleep — three round trips and a pause to
    //    accomplish one click, every one of them on the critical send path.
    const spot = sendSels
      ? await this.run<{ x: number; y: number } | null>(
          `const b = pick(${sendSels});
           if (!b || !visible(b)) return null;
           b.scrollIntoView({ block: 'center', inline: 'nearest' });
           await sleep(20);
           return centerOf(b);`,
          { fallback: null, degradeOnError: false, label: `${this.meta.id}: send button` }
        )
      : null

    if (spot) {
      try {
        await this.surface?.clickAt(spot.x, spot.y)
        return true
      } catch (err) {
        this.log.debug(`${this.meta.id}: CDP click unavailable, using Enter`, err)
      }
    }

    // 2. Direct Enter submit (instantaneous across WhatsApp, Instagram, Telegram, Discord)
    await this.pressKey('Enter')

    // 3. Fallback: only chase a send button when Enter left the message unsent.
    //    The wait lives inside this script instead of a separate settle() trip.
    if (sendSels) {
      await this.run<void>(
        `await sleep(60);
         ${sentWhenEmpty ? `const c = pick(${this.q(sentWhenEmpty)}); if (c && readField(c).trim().length === 0) return;` : ''}
         let b = pick(${sendSels});
         if (!b) {
           const btns = Array.from(document.querySelectorAll('div[role="button"], button'));
           b = btns.find(el => {
             const t = (el.textContent || '').trim().toLowerCase();
             return t === 'send' || t === 'enviar' || t === 'envoyer' || t === 'invia';
           }) || null;
         }
         if (b && visible(b)) { (b.closest('button,[role="button"]') || b).click(); }`,
        { fallback: undefined, degradeOnError: false, label: `${this.meta.id}: send fallback` }
      )
    }
    return true
  }

  // --- shared send flows ----------------------------------------------------

  /**
   * The reference "send an image" flow, shared by all full adapters: focus the
   * composer, hand it the image, let the platform attach it, then send.
   *
   * The image is injected as a synthetic paste carrying a real `File`, because
   * an OS-level paste silently does nothing in a window that was never shown.
   * If no image data is available we still try the OS clipboard.
   */
  protected async pasteImageAndSend(opts: {
    composer: readonly string[] // composer selectors, tried in order
    image?: ClipboardImage
    sendSelector?: string // click this to send; if absent, press Enter
    settleMs?: number
    label?: string
  }): Promise<boolean> {
    const surface = this.surface
    if (!surface) return false
    const label = opts.label ?? this.meta.id

    const dataUrl = opts.image?.dataUrl
    const injected = await this.run<boolean>(
      `const c = await waitFor(() => pick(${this.q(opts.composer)}), 6000);
       if (!c) return false;
       focusField(c);
       ${dataUrl ? `return await pasteImage(c, ${this.q(dataUrl)}, 'screenshot.jpg');` : 'return false;'}`,
      { fallback: false, label: `${label}: attach image` }
    )
    if (!injected) {
      // No image data, or the page rejected the synthetic paste — try the OS one
      // (works when the platform window happens to be revealed).
      const focused = await this.run<boolean>(
        `const c = pick(${this.q(opts.composer)}); return focusField(c);`,
        { fallback: false, degradeOnError: false, label: `${label}: focus composer` }
      )
      if (!focused) {
        this.reportDegraded('Could not find the message box to send into')
        return false
      }
      surface.pasteClipboard()
    }

    // Give the platform time to render its upload/preview UI.
    await this.settle(opts.settleMs ?? 1000)

    if (!(await this.submitComposer(opts.sendSelector))) {
      this.reportDegraded('Image attached but it could not be sent')
      return false
    }
    this.log.info('sent clipboard image')
    return true
  }

  /**
   * Reference "send an audio / voice note" flow: focus composer, dispatch synthetic
   * paste containing a real audio File, wait for preview, and submit.
   */
  protected async pasteAudioAndSend(opts: {
    composer: readonly string[]
    audioDataUrl: string
    sendSelector?: string
    settleMs?: number
    label?: string
  }): Promise<boolean> {
    const surface = this.surface
    if (!surface) return false
    const label = opts.label ?? this.meta.id

    const injected = await this.run<boolean>(
      `const c = await waitFor(() => pick(${this.q(opts.composer)}), 6000);
       if (!c) return false;
       focusField(c);
       return await pasteFile(c, ${this.q(opts.audioDataUrl)}, 'voice-note.ogg');`,
      { fallback: false, label: `${label}: attach audio` }
    )
    if (!injected) return false

    await this.settle(opts.settleMs ?? 800)
    if (!(await this.submitComposer(opts.sendSelector))) {
      this.reportDegraded('Audio attached but could not be sent')
      return false
    }
    this.log.info('sent voice note audio')
    return true
  }

  /**
   * The reference "send a text message" flow, shared by all full adapters and
   * the heart of SyncPaws: focus the composer, type `text`, then send — either
   * by clicking the platform's send button or pressing Enter. Runs entirely in
   * the background view (callers navigate via `navigateToChat`, never `reveal`),
   * so firing off a DM never pops the platform's big window.
   */
  protected async typeTextAndSend(opts: {
    composer: readonly string[] // composer selectors, tried in order
    text: string
    sendSelector?: string // click this to send; if absent, press Enter
    settleMs?: number
    label?: string
  }): Promise<boolean> {
    const text = opts.text.trim()
    if (!this.surface || !text) return false
    const label = opts.label ?? this.meta.id

    const typed = await this.fillField({
      selectors: opts.composer,
      text,
      timeoutMs: 6000,
      // Composers rewrite what you type (emoji, mentions, invisible spans), so
      // "the box is no longer empty" is the honest check here.
      expectText: false,
      label: `${label}: type message`
    })
    if (!typed) {
      this.reportDegraded('Could not type into the message box')
      return false
    }

    // Let the composer register input, then submit. The pause is taken here rather
    // than via settle(), which spent a whole page round trip just to sleep.
    if (opts.settleMs) {
      await new Promise((resolve) => setTimeout(resolve, opts.settleMs))
    }

    await this.submitComposer(opts.sendSelector, opts.composer)
    this.log.info('sent text message')
    return true
  }
}
