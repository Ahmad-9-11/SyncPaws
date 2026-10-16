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
  OutgoingMedia,
  PlatformConnectionState,
  PlatformId,
  PlatformMeta,
  PresenceState,
  SearchResult
} from '@shared/types'
import type { MessageActionResult } from '@shared/ipc-channels'
import type { Logger } from '@main/logger'
import type { ScrollStep } from './in-page-scroll'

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
  /**
   * Press and hold / release the left button at viewport coordinates.
   *
   * Optional because only the push-to-talk voice-note path needs a *held* button:
   * every other flow wants a click, and a test double that never records a voice
   * note should not have to model one.
   */
  mouseDownAt?(x: number, y: number): Promise<void>
  mouseUpAt?(x: number, y: number): Promise<void>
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

/**
 * How many chats an all-contacts walk will gather before it stops.
 *
 * A ceiling rather than a target: it exists so a virtualised list that never
 * reaches its end — or an inbox API that keeps handing out a cursor — cannot
 * spin forever inside a background task. Comfortably above any real contact
 * list, so reaching it means the platform is misbehaving, not that the user has
 * a lot of friends.
 */
export const ALL_CONTACTS_MAX = 1500

/**
 * How long one all-contacts walk may take before it stops with what it has.
 *
 * Generous, because it is a background read over a list the client is rendering
 * a window at a time, and a partial list is still useful — but finite, because a
 * page that never settles must not leave a task running forever.
 */
export const ALL_CONTACTS_TIMEOUT_MS = 20_000

/**
 * Consecutive steps of a walk that found nothing new before it gives up.
 *
 * The walk's real end signal is the list reporting it can scroll no further;
 * this only exists for a list that reports movement while recycling the same
 * rows, which would otherwise spin out the whole time budget.
 */
export const CHAT_WALK_IDLE_STEPS = 3

/**
 * How long a step waits for the client to render the next window of rows after
 * being scrolled. Long enough for the virtualiser to react on a busy page, short
 * enough that a wasted wait costs little.
 */
export const CHAT_WALK_SETTLE_MS = 160

/**
 * Read a `m:ss` duration into seconds, or 0 when it cannot be read.
 *
 * Only ever used as a floor for how long a push-to-talk button is held: the
 * decoded clip is the authoritative length, but a recorder that reported a longer
 * one is not worth arguing with.
 */
function parseDurationSeconds(value?: string): number {
  if (!value) return 0
  const parts = value.split(':').map((part) => Number.parseInt(part, 10))
  if (parts.length !== 2 || parts.some((part) => Number.isNaN(part))) return 0
  return parts[0] * 60 + parts[1]
}

/** Budget for one adapter's all-contacts walk. */
export interface AllContactsOptions {
  /** Stop after this many rows. Defaults to {@link ALL_CONTACTS_MAX}. */
  max?: number
  /** Hard wall-clock budget for the whole walk, so a wedged page can't hang it. */
  timeoutMs?: number
  /**
   * Called with newly-found rows as the walk proceeds, so the UI can show them
   * while the rest are still being gathered. Optional: the return value is
   * always the complete set, so a caller that ignores batches loses nothing but
   * the head start.
   */
  onBatch?(rows: SearchResult[]): void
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
  /**
   * Every chat this platform will admit to having, for the scrollable
   * all-contacts view and for instant local search.
   *
   * Distinct from `getRecentChats`, which is bounded by what fits on screen: a
   * virtualised chat list only keeps ~60 rows in the DOM, so its "recents" are
   * the top of an arbitrarily long list and nothing can page past it. An
   * implementation here walks the whole thing.
   *
   * Optional on the interface only so a hand-written adapter stays easy to add;
   * every adapter built on {@link BasePlatformAdapter} inherits a working
   * (shallower) implementation.
   */
  getAllContacts?(opts?: AllContactsOptions): Promise<SearchResult[]>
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
  /**
   * Attach a file the user picked — a photo, a video, a document — and send it.
   *
   * Optional only so an adapter that genuinely cannot do it (a platform whose
   * composer takes text alone) can say so by omission; the controller turns that
   * into a per-target error rather than a silent success.
   */
  sendMedia?(chatId: string, media: OutgoingMedia): Promise<void>
  /** Trigger native playback of an incoming voice note on the platform view. */
  playVoiceNote?(chatId: string, messageId?: string, text?: string): Promise<boolean>
  /**
   * Retract a message from an open conversation.
   *
   * Not optional, unlike the sends above: every adapter built on
   * {@link BasePlatformAdapter} inherits a working refusal, and the refusal is a
   * real answer rather than a missing capability — "this platform cannot do that"
   * is something the person who asked needs to be told. Whether the affordance is
   * offered at all is a separate question, decided up front by
   * {@link PlatformMeta.canDeleteMessages}.
   *
   * `forEveryone` is a request, not an instruction: it is false for a message
   * someone else sent, which by definition can only be deleted for this user.
   */
  deleteMessage(chatId: string, messageId: string, forEveryone: boolean): Promise<MessageActionResult>
  /** Rewrite an already-sent message. Gated by {@link PlatformMeta.canEditMessages}. */
  editMessage(chatId: string, messageId: string, text: string): Promise<MessageActionResult>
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
    for (;;) {
      const el = typeof sel === 'function' ? sel() : $(sel);
      if (el) return el;
      if (Date.now() - start >= timeout) return null;
      await sleep(25);
    }
  };
  /**
   * Poll an arbitrary predicate in-page until it returns something truthy.
   *
   * This exists so a caller can wait for the *page's own state* to settle without
   * paying a host round trip per attempt. A host-side loop of
   * \`await run(probe); await settle(100)\` costs two round trips and 100ms of dead
   * time per iteration and caps the poll rate at the round-trip latency; doing it
   * here costs one round trip total and polls at frame granularity. Any predicate
   * that throws is treated as "not ready yet", so a transient DOM state during a
   * repaint can't abort the wait.
   */
  const waitUntil = async (fn, timeout = 5000, interval = 40) => {
    const start = Date.now();
    for (;;) {
      try {
        const value = fn();
        if (value) return value;
      } catch (e) {}
      if (Date.now() - start >= timeout) return null;
      await sleep(interval);
    }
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
  /** Build a real File from a data URL, inside the page. */
  const fileFromDataUrl = async (dataUrl, filename, fallbackType) => {
    if (!dataUrl) return null;
    try {
      const res = await fetch(dataUrl);
      const blob = await res.blob();
      return new File([blob], filename || 'file', { type: blob.type || fallbackType });
    } catch (e) {
      const comma = dataUrl.indexOf(',');
      const meta = dataUrl.slice(0, comma);
      const mime = (meta.match(/data:([^;]+)/) || [])[1] || fallbackType;
      const binary = atob(dataUrl.slice(comma + 1));
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
      return new File([bytes], filename || 'file', { type: mime });
    }
  };
  /** The container a drag from Explorer would land on. */
  const dropTargetFor = (el) =>
    (el && el.closest ? el.closest('div[role="main"], div[role="region"], #main, form') : null) ||
    document.querySelector('#main') ||
    document.querySelector('div[role="main"]') ||
    document.body;
  /**
   * Hand a file to a composer the way a real Ctrl+V does.
   *
   * This is the ONLY attach path, deliberately. It used to be one of three run
   * back to back for every send: this paste, then a change event on every
   * input[type=file] found anywhere in the composer region, then a drag & drop.
   * Firing all three for one user action meant the page received the same file
   * up to three times and processed it three times — and the file-input sweep
   * was worse than slow. A hidden file input is how a page opens a file picker,
   * and these apps keep several of them: WhatsApp Web has both an attach-menu
   * input and a sticker-upload input inside that region, so an image handed to
   * whichever came first could come back as a sticker instead of a photo. One
   * mechanism that matches what the user actually did cannot pick the wrong one.
   */
  const pasteFile = (el, file) => {
    if (!el || !file) return false;
    try {
      el.focus({ preventScroll: true });
      const dt = new DataTransfer();
      dt.items.add(file);
      el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
      return true;
    } catch (e) { return false; }
  };
  /**
   * Drop a file on a container the way a real drag from Explorer does.
   *
   * The fallback rather than the default: it exists for files the composer will
   * not take by paste (video has no clipboard form) and for pages whose paste
   * handler ignores synthetic events. Safe in a way the file-input sweep was not
   * — a drop lands on the conversation, which only ever means "attach this".
   */
  const dropFile = (target, file) => {
    if (!target || !file) return false;
    try {
      const dt = new DataTransfer();
      dt.items.add(file);
      target.dispatchEvent(new DragEvent('dragenter', { dataTransfer: dt, bubbles: true, cancelable: true }));
      target.dispatchEvent(new DragEvent('dragover', { dataTransfer: dt, bubbles: true, cancelable: true }));
      target.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }));
      return true;
    } catch (e) { return false; }
  };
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
   * Every chat this platform will admit to having.
   *
   * The default is a plain read of the recent list, which is all any platform
   * did before this existed — correct, but shallow in a way that is invisible
   * from here: a virtualised chat list keeps only the rows currently on screen
   * in the DOM, so its "recents" are the top of the list and `max` cannot page
   * past them. Adapters that can walk the whole thing (by scrolling that list,
   * or by paging an inbox API) override this. Ones that can't return what they
   * honestly have rather than pretending.
   */
  async getAllContacts(opts: AllContactsOptions = {}): Promise<SearchResult[]> {
    const max = Math.max(1, opts.max ?? ALL_CONTACTS_MAX)
    const rows = await this.getRecentChats(max)
    // Batched for consistency with the overriding implementations: a caller that
    // streams batches must not behave differently just because this platform
    // happened to be the shallow one.
    if (rows.length && opts.onBatch) opts.onBatch(rows)
    return rows
  }

  /**
   * Drive a scroll-walk over a virtualised chat list, gathering rows until the
   * list runs out.
   *
   * The loop lives here rather than inside either adapter because everything
   * interesting about it is host-side and shared: dedupe across steps, deciding
   * when the list has genuinely ended, the wall-clock budget, and — the one that
   * matters most — being willing to stop dead the moment a send starts.
   */
  protected async walkChatList<T extends { chatId: string }>(opts: {
    /** One step of the walk; `IN_PAGE_SCROLL_STEP` builds it. */
    step: string
    /** Undo the scrolling, given the offset the first step started from. */
    restore: (top: number) => string
    max: number
    timeoutMs: number
    /**
     * Called with every row found so far whenever new ones arrive, so the UI can
     * fill in while the walk is still running — the user sees their first hundred
     * contacts immediately instead of waiting out the whole list.
     */
    onProgress?(rows: readonly T[]): void
    label: string
  }): Promise<T[]> {
    const found = new Map<string, T>()
    let idleSteps = 0
    let startTop: number | null = null
    let scrolled = false
    const deadline = Date.now() + opts.timeoutMs

    try {
      for (;;) {
        if (this.isSending()) break
        const step = await this.run<ScrollStep | null>(opts.step, {
          fallback: null,
          // A walk that fails is not a broken platform: the list may simply be
          // short, or still restoring. Never reports degraded.
          degradeOnError: false,
          timeoutMs: 6000,
          label: opts.label
        })
        if (!step || !Array.isArray(step.rows)) break
        if (startTop === null) startTop = step.top
        scrolled = scrolled || step.scrolled

        let added = 0
        for (const row of step.rows as T[]) {
          const id = row && typeof row.chatId === 'string' ? row.chatId.trim() : ''
          if (!id || found.has(id)) continue
          found.set(id, row)
          added++
        }
        if (added > 0) {
          idleSteps = 0
          opts.onProgress?.([...found.values()])
        } else {
          idleSteps++
        }

        // `atEnd` is the real answer; the idle counter is the backstop for a list
        // that reports movement but keeps recycling the same rows, which would
        // otherwise spin until the budget ran out.
        if (step.atEnd || idleSteps >= CHAT_WALK_IDLE_STEPS) break
        if (found.size >= opts.max) break
        if (Date.now() > deadline) break
      }
    } finally {
      // Always put the list back — the user's own chat window is the thing being
      // scrolled, and a walk that leaves it at the bottom of their history is a
      // visible bug, not a tidy-up detail.
      if (scrolled && startTop !== null) {
        await this.run<void>(opts.restore(startTop), {
          fallback: undefined,
          degradeOnError: false,
          label: `${opts.label} (restore scroll)`
        })
      }
    }

    return [...found.values()].slice(0, opts.max)
  }

  /**
   * Dispatch typing indicator to the platform composer.
   */
  async sendTyping(_chatId: string, _isTyping: boolean): Promise<void> {}

  /**
   * Retract a message inside an open conversation. Default refuses; full
   * adapters override.
   *
   * The refusal is the important half. Deleting is the one irreversible thing
   * the popup can ask for, so an adapter that cannot positively identify the
   * exact row must say so rather than act on its best guess — hence a result
   * object instead of a throw, and hence `ok: false` being an ordinary outcome
   * rather than an error path. The gate in {@link PlatformMeta.canDeleteMessages}
   * keeps a menu from being offered at all where this is not overridden.
   */
  async deleteMessage(
    _chatId: string,
    _messageId: string,
    _forEveryone: boolean
  ): Promise<MessageActionResult> {
    return { ok: false, error: `${this.meta.displayName} does not support deleting messages.` }
  }

  /** Rewrite an already-sent message. Default refuses; full adapters override. */
  async editMessage(
    _chatId: string,
    _messageId: string,
    _text: string
  ): Promise<MessageActionResult> {
    return { ok: false, error: `${this.meta.displayName} does not support editing messages.` }
  }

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
    // Bailing here used to be silent, which made it the one failure with no
    // trace anywhere: every read came back as the fallback (an empty message
    // list, an `unknown` login state, a `false` from a probe) and nothing at
    // all was written to the log, so "SyncPaws shows me no messages" and "the
    // page genuinely has none" were indistinguishable from the outside. Say it.
    if (!surface || !surface.isReady()) {
      this.log.debug(
        `${opts.label ?? 'script'}: no usable view for this platform ` +
          `(surface=${surface ? 'present' : 'missing'}${surface ? `, ready=${String(surface.isReady())}` : ''})`
      )
      return opts.fallback
    }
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
   *
   * `timeoutMs: 0` means "look once, do not wait" — for callers that are probing
   * rather than waiting, where a miss is an answer. It costs one evaluation and
   * no pause at all; a small positive value would cost a 25ms poll tick to
   * discover the same nothing.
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
     * Text-send only: the composer's selectors. Naming them does two things —
     * an emptied composer is read as "Enter already sent it", so the button
     * fallback is skipped rather than firing a second dispatch, and it makes this
     * method *answerable*: a send is proven by the composer coming back empty.
     * Omitted for image/audio sends, where the composer is empty either way and
     * so emptiness proves nothing.
     */
    sentWhenEmpty?: readonly string[]
  ): Promise<boolean> {
    const sendSels = sendSelector ? this.q(sendSelector.split(',')) : null
    const composerSels = sentWhenEmpty ? this.q(sentWhenEmpty) : null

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
        // Without a composer to read there is nothing to check the click against,
        // so this stays the old best-effort answer. With one, the click is only a
        // success if the composer actually emptied.
        return composerSels ? await this.awaitComposerCleared(composerSels) : true
      } catch (err) {
        this.log.debug(`${this.meta.id}: CDP click unavailable, using Enter`, err)
      }
    }

    // 2. Direct Enter submit (instantaneous across WhatsApp, Instagram, Telegram, Discord)
    await this.pressKey('Enter')

    if (!composerSels) {
      // 3. Fallback: only chase a send button when Enter left the message unsent.
      //    The wait lives inside this script instead of a separate settle() trip.
      if (sendSels) {
        await this.run<void>(
          `await sleep(60);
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

    // Enter is the fast path but not a reliable one in a window that was never
    // shown: the key goes to whatever holds focus, and after a fresh navigation
    // that is not always the composer. So Enter is *checked* rather than trusted.
    if (await this.awaitComposerCleared(composerSels)) return true

    // 4. Enter did not take. Chase the button once — a measured click lands
    //    regardless of focus — then report what actually happened instead of
    //    assuming. This is the branch the first message of a conversation used to
    //    fall into and silently vanish from: nothing was sent, and the caller was
    //    told 'sent text message' anyway.
    this.log.debug(`${this.meta.id}: Enter left the composer filled, clicking send`)
    if (sendSels) {
      await this.run<void>(
        `let b = pick(${sendSels});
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
    return await this.awaitComposerCleared(composerSels)
  }

  /**
   * Whether the composer has come back empty, i.e. the message left it.
   *
   * The composer is the only honest witness a text send has: a page can accept a
   * click or an Enter and still keep the message, and the send button's own
   * presence says nothing about whether it was pressed. Polled in-page so the
   * wait costs one round trip rather than one per tick.
   */
  private async awaitComposerCleared(composerSels: string): Promise<boolean> {
    return await this.run<boolean>(
      `const el = await waitFor(() => pick(${composerSels}), 1200);
       if (!el) return true;
       for (let i = 0; i < 40; i++) {
         if (readField(el).trim().length === 0) return true;
         await sleep(25);
       }
       return false;`,
      { fallback: false, degradeOnError: false, label: `${this.meta.id}: confirm send` }
    )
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
  /**
   * The reference "send an image" flow, shared by every full adapter: paste the
   * bytes onto the composer the way a real Ctrl+V does, then submit.
   *
   * `preview` is how a platform says which markup appears once it has taken the
   * attachment. Given it, the pause before submitting becomes a poll that
   * returns the moment the image actually renders; the poll is capped at the
   * same budget the fixed sleep used, so a selector that has gone stale costs
   * exactly what the old code cost and nothing more.
   */
  protected async pasteImageAndSend(opts: {
    composer: readonly string[] // composer selectors, tried in order
    image?: ClipboardImage
    sendSelector?: string // click this to send; if absent, press Enter
    /** Selectors that appear only once the attachment is showing. */
    preview?: readonly string[]
    settleMs?: number
    label?: string
  }): Promise<boolean> {
    const surface = this.surface
    if (!surface) return false
    const label = opts.label ?? this.meta.id
    const dataUrl = opts.image?.dataUrl

    // An OS-level paste is a no-op in a window that was never shown, so with no
    // bytes to hand over there is nothing honest this can do.
    if (!dataUrl) return false

    const settleMs = opts.settleMs ?? 600
    const hasPreview = Boolean(opts.preview && opts.preview.length > 0)

    // Locating the composer, building the File, pasting it and waiting for the
    // result all share one round trip.
    const pasted = await this.run<boolean>(
      `const file = await fileFromDataUrl(${this.q(dataUrl)}, 'screenshot.jpg', 'image/jpeg');
       const c = await waitFor(() => pick(${this.q(opts.composer)}), 6000);
       if (!c || !file) return false;
       focusField(c);
       if (!pasteFile(c, file)) return false;
       ${
         hasPreview
           ? `await waitUntil(() => pick(${this.q(opts.preview ?? [])}), ${settleMs}, 50);`
           : `await sleep(${settleMs});`
       }
       return true;`,
      { fallback: false, degradeOnError: false, label: `${label}: attach image` }
    )

    if (!pasted) {
      this.reportDegraded('Could not find the message box to send into')
      return false
    }

    if (!(await this.submitComposer(opts.sendSelector))) {
      this.reportDegraded('Image attached but it could not be sent')
      return false
    }
    this.log.info('sent clipboard image')
    return true
  }

  /**
   * Attach a file the user picked — a photo, a video, a document — and send it.
   *
   * The two mechanisms are chosen by what the file *is*, not by which happens to
   * work, because they are not interchangeable:
   *
   *  - **Images go in as a paste.** That is what a real Ctrl+V does, and it is the
   *    one mechanism that cannot end up in a platform's sticker picker: a hidden
   *    `input[type=file]` is how a page opens a *file chooser*, and these apps keep
   *    several of them, so an image handed to whichever came first can come back as
   *    a sticker rather than a photo.
   *  - **Video and documents are dropped.** Neither has a clipboard form, so a
   *    paste would carry nothing; a drop on the conversation is the gesture a real
   *    drag from Explorer makes, and it only ever means "attach this".
   *
   * A paste that produced no attachment falls through to a drop, but only when
   * the caller supplied `preview` selectors — i.e. only when "nothing was
   * attached" was actually checked. Without them a failed-looking paste is not
   * *known* to have failed, and a blind retry on a file that did land attaches it
   * twice: a duplicate the user cannot undo from here, which is worse than a
   * plain failure. With them, a selector that has gone stale is the residual
   * risk — accepted, because the alternative is leaving an unsent attachment
   * sitting in the platform's own composer, where the next message typed into
   * that chat would carry it.
   */
  protected async attachMediaAndSend(opts: {
    composer: readonly string[]
    media: OutgoingMedia
    /**
     * Markup that appears only once the platform has taken the attachment — its
     * preview, editor or confirmation dialog. Given this, the attach step is
     * verified rather than assumed, and a file that was not taken is reported as
     * a failure instead of a message that never existed.
     */
    preview?: readonly string[]
    sendSelector?: string
    /**
     * How long to give the platform to show its preview before giving up on it.
     * A poll when `preview` was supplied, a plain pause when it wasn't, and
     * defaulted accordingly — see the note in the body.
     */
    settleMs?: number
    label?: string
  }): Promise<boolean> {
    const surface = this.surface
    if (!surface) return false
    const label = opts.label ?? this.meta.id
    const { media } = opts
    if (!media?.dataUrl) return false

    const canVerify = Boolean(opts.preview && opts.preview.length > 0)
    // With `preview` this is a poll, and it exits the moment the platform shows
    // its attachment — so it can afford to be generous. Without one it is a real
    // sleep, and every millisecond of it is dead time, so it stays short.
    const settleMs = opts.settleMs ?? (canVerify ? 3000 : 1500)
    const composer = this.q(opts.composer)

    // One round trip per attempt: build the File, find the composer, hand the file
    // over, and — when we can — wait for the platform's own proof that it took it.
    const attempt = async (mode: 'paste' | 'drop'): Promise<boolean> =>
      this.run<boolean>(
        `const file = await fileFromDataUrl(${this.q(media.dataUrl)}, ${this.q(media.name)}, ${this.q(media.mime)});
         const c = await waitFor(() => pick(${composer}), 6000);
         if (!c || !file) return false;
         focusField(c);
         ${
           mode === 'paste'
             ? `if (!pasteFile(c, file)) return false;`
             : `if (!dropFile(dropTargetFor(c), file)) return false;`
         }
         ${
           canVerify
             ? `return !!(await waitUntil(() => pick(${this.q(opts.preview ?? [])}), ${settleMs}, 50));`
             : `await sleep(${settleMs}); return true;`
         }`,
        { fallback: false, degradeOnError: false, label: `${label}: attach ${media.kind} (${mode})` }
      )

    let attached = media.kind === 'image' ? await attempt('paste') : false
    if (!attached) attached = await attempt('drop')

    if (!attached) {
      this.reportDegraded(`Could not attach ${media.name}`)
      return false
    }

    if (!(await this.submitComposer(opts.sendSelector))) {
      this.reportDegraded('The file was attached but it could not be sent')
      return false
    }
    this.log.info(`sent ${media.kind} attachment`)
    return true
  }

  // --- voice notes: standing in for the microphone --------------------------
  //
  // A headless view has no microphone, and a voice note is recorded from one. So
  // the three methods below play that part: the page asks for the mic, we hand
  // back an audio stream we control, we play the clip into it, then we hand the
  // page its real `getUserMedia` back.
  //
  // They live here, shared, because the per-adapter copies had the same two
  // defects and a fix in one never reached the other:
  //
  //  1. The `getUserMedia` patch was installed once and never removed, and the
  //     stream it returned was never cleared. From the second voice note on,
  //     anything in the page asking for the microphone — the platform's own
  //     recorder included — got a stream nobody was feeding, and recorded
  //     silence.
  //  2. The mic button was pressed with a bare click, which is a press and a
  //     release in the same tick. A push-to-talk control records between down
  //     and up, so that produced a note with no audio in it — one that would not
  //     play back and was gone from the chat on the next visit.

  /**
   * Install the virtual microphone and decode `audioDataUrl` ready to play.
   *
   * Resolves with the clip's true length in seconds, or `null` if the page cannot
   * be made to record at all — no Web Audio, a suspended audio context, an
   * undecodable clip. Callers must treat `null` as "do not touch the mic button":
   * opening a recording session that never receives audio is precisely how an
   * unplayable voice note gets sent, and it used to be reported as success.
   */
  protected async armVirtualMic(audioDataUrl: string, label: string): Promise<number | null> {
    const armed = await this.run<{ ok: boolean; duration: number; reason: string }>(
      `const dataUrl = ${this.q(audioDataUrl)};
       if (!dataUrl || dataUrl.indexOf(',') === -1) return { ok: false, duration: 0, reason: 'no audio data' };
       const Ctor = window.AudioContext || window.webkitAudioContext;
       if (!Ctor) return { ok: false, duration: 0, reason: 'no Web Audio' };
       try {
         // One context, one destination stream, made on first use and never torn
         // down. The page is free to cache the stream it was first handed, and a
         // stream whose tracks had been stopped delivers silence to every
         // recording after the first — so it outlives every individual send.
         let ctx = window.__sp_micCtx;
         if (!ctx) { ctx = new Ctor(); window.__sp_micCtx = ctx; }
         if (ctx.state === 'suspended') await ctx.resume();
         if (ctx.state !== 'running') {
           return { ok: false, duration: 0, reason: 'audio context is ' + ctx.state };
         }

         let dest = window.__sp_micDest;
         if (!dest || !window.__sp_micStream || !window.__sp_micStream.getAudioTracks().length) {
           dest = ctx.createMediaStreamDestination();
           window.__sp_micDest = dest;
           window.__sp_micStream = dest.stream;
         }

         const md = navigator.mediaDevices;
         if (!md) return { ok: false, duration: 0, reason: 'no mediaDevices' };
         if (!window.__sp_micOrig) window.__sp_micOrig = md.getUserMedia.bind(md);
         // Re-installed per send rather than once for the page, so the patch can
         // never outlive the feature that needs it.
         md.getUserMedia = function (constraints) {
           if (constraints && constraints.audio && window.__sp_micStream) {
             return Promise.resolve(window.__sp_micStream);
           }
           return window.__sp_micOrig(constraints);
         };

         const comma = dataUrl.indexOf(',');
         const binary = atob(dataUrl.slice(comma + 1));
         const bytes = new Uint8Array(binary.length);
         for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
         const buffer = await ctx.decodeAudioData(bytes.buffer.slice(0));
         if (!buffer || !buffer.duration) return { ok: false, duration: 0, reason: 'clip decoded to nothing' };
         window.__sp_micBuffer = buffer;
         return { ok: true, duration: buffer.duration, reason: '' };
       } catch (err) {
         return { ok: false, duration: 0, reason: String(err && err.message ? err.message : err) };
       }`,
      { fallback: { ok: false, duration: 0, reason: 'page unavailable' }, degradeOnError: false, label: `${label}: arm mic` }
    )

    if (!armed.ok) {
      this.log.warn(`${label}: virtual microphone unavailable (${armed.reason})`)
      return null
    }
    return armed.duration
  }

  /**
   * Play the armed clip into the virtual microphone.
   *
   * Returns false when there is nothing armed or the context will not run, which
   * the caller must also read as "do not send".
   */
  protected async playIntoVirtualMic(label: string): Promise<boolean> {
    return await this.run<boolean>(
      `try {
         const ctx = window.__sp_micCtx;
         if (!ctx || !window.__sp_micBuffer || !window.__sp_micDest) return false;
         if (ctx.state === 'suspended') await ctx.resume();
         if (ctx.state !== 'running') return false;
         if (window.__sp_micSource) { try { window.__sp_micSource.stop(); } catch (e) {} }
         const source = ctx.createBufferSource();
         source.buffer = window.__sp_micBuffer;
         source.connect(window.__sp_micDest);
         window.__sp_micSource = source;
         source.start(0);
         return true;
       } catch (e) {
         return false;
       }`,
      { fallback: false, degradeOnError: false, label: `${label}: feed mic` }
    )
  }

  /**
   * Stop feeding the microphone and give the page its real `getUserMedia` back.
   *
   * The stream itself is deliberately left alive — see {@link armVirtualMic}.
   */
  protected async disarmVirtualMic(): Promise<void> {
    await this.run<boolean>(
      `try {
         if (window.__sp_micSource) { try { window.__sp_micSource.stop(); } catch (e) {} window.__sp_micSource = null; }
         window.__sp_micBuffer = null;
         const md = navigator.mediaDevices;
         if (md && window.__sp_micOrig && md.getUserMedia !== window.__sp_micOrig) {
           md.getUserMedia = window.__sp_micOrig;
         }
         return true;
       } catch (e) {
         return false;
       }`,
      { fallback: false, degradeOnError: false, label: 'disarm mic' }
    )
  }

  /**
   * Decode a recorded clip and report what is actually in it: how long it runs,
   * and how loud its loudest sample is.
   *
   * The peak is the point. A voice note whose bytes turn out to be silence is
   * indistinguishable, downstream, from one that is fine — it has a duration, it
   * has a size, it decodes, it uploads, and both WhatsApp's recorder and the file
   * route will accept it. The user only finds out when they play it back and hear
   * nothing, which is exactly the report this exists to stop. Measuring the peak
   * before anything is sent turns that into a refusal with a reason.
   *
   * Returns `null` when the clip cannot be decoded at all, which callers must also
   * read as "do not send this".
   */
  protected async probeAudioClip(
    audioDataUrl: string,
    label: string
  ): Promise<{ durationSec: number; peak: number } | null> {
    const res = await this.run<{ ok: boolean; duration: number; peak: number }>(
      `const dataUrl = ${this.q(audioDataUrl)};
       if (!dataUrl || dataUrl.indexOf(',') === -1) return { ok: false, duration: 0, peak: 0 };
       const Ctor = window.AudioContext || window.webkitAudioContext;
       if (!Ctor) return { ok: false, duration: 0, peak: 0 };
       try {
         let ctx = window.__sp_probeCtx;
         if (!ctx || ctx.state === 'closed') {
           ctx = new Ctor();
           window.__sp_probeCtx = ctx;
         }
         if (ctx.state === 'suspended') await ctx.resume();
         const comma = dataUrl.indexOf(',');
         const binary = atob(dataUrl.slice(comma + 1));
         const bytes = new Uint8Array(binary.length);
         for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
         const buffer = await ctx.decodeAudioData(bytes.buffer.slice(0));
         if (!buffer || !buffer.duration) return { ok: false, duration: 0, peak: 0 };
         // Every channel, because a clip can be silent on one and audible on the
         // other, and mono/duplex mix-ups are a real way this goes wrong.
         let peak = 0;
         for (let ch = 0; ch < buffer.numberOfChannels; ch++) {
           const data = buffer.getChannelData(ch);
           for (let i = 0; i < data.length; i++) {
             const v = data[i] < 0 ? -data[i] : data[i];
             if (v > peak) peak = v;
           }
         }
         return { ok: true, duration: buffer.duration, peak: peak };
       } catch (e) {
         return { ok: false, duration: 0, peak: 0 };
       }`,
      { fallback: { ok: false, duration: 0, peak: 0 }, degradeOnError: false, label: `${label}: probe audio` }
    )
    if (!res.ok) {
      this.log.warn(`${label}: the recording could not be decoded`)
      return null
    }
    return { durationSec: res.duration, peak: res.peak }
  }

  /**
   * Record and send a voice note through the platform's own push-to-talk button.
   *
   * The sequence is the one a person performs: press the mic, let the clip play,
   * release, then send what was captured. Holding the button for the clip's real
   * duration — measured from the decoded buffer, not from what the caller claimed
   * — is the whole point; see the note above.
   *
   * Returns false at any point where the platform would otherwise be told to send
   * something it does not have, so callers can fall back to attaching the audio as
   * a file. It never reports success for a recording that did not happen.
   */
  protected async sendVoiceNoteViaPushToTalk(opts: {
    /** Element expression yielding the mic / voice-clip button. */
    micExpr: string
    /** Element expression yielding the control that transmits the recording. */
    sendExpr: string
    audioDataUrl: string
    /** `m:ss` claimed by the recorder, used only as a floor for the hold. */
    durationStr?: string
    /**
     * How long to wait for the platform's own send control after the release.
     *
     * Only the platforms whose recorder is *tap-to-start, tap-to-stop, then press
     * send* have one to find, and for them it is genuinely required. A
     * press-and-hold mic sends on the release and never renders one, so waiting
     * the full default buys nothing and charges the user for it — the caller is
     * expected to confirm that case against the conversation instead (see
     * `runSendVoiceNote`), which is a strictly better witness anyway.
     */
    sendControlMs?: number
    label: string
  }): Promise<boolean> {
    const surface = this.surface
    if (!surface?.mouseDownAt || !surface?.mouseUpAt) return false

    const decodedSec = await this.armVirtualMic(opts.audioDataUrl, opts.label)
    if (decodedSec === null) return false

    // Measured once, up front: the hold must land on the control the release
    // lifts off, and re-measuring in between would let a re-render move the
    // button out from under the release.
    const spot = await this.run<{ x: number; y: number } | null>(
      `const el = await waitFor(() => (${opts.micExpr}), 4000);
       if (!el) return null;
       el.scrollIntoView({ block: 'center', inline: 'nearest' });
       await sleep(30);
       return centerOf(el);`,
      { fallback: null, degradeOnError: false, label: `${opts.label}: find mic` }
    )
    if (!spot) {
      this.log.warn(`${opts.label}: mic button not found`)
      await this.disarmVirtualMic()
      return false
    }

    let held = false
    try {
      await surface.mouseDownAt(spot.x, spot.y)
      held = true

      if (!(await this.playIntoVirtualMic(opts.label))) {
        this.log.warn(`${opts.label}: could not feed the virtual microphone`)
        return false
      }

      // Hold for the clip's true length, plus a beat for the encoder to flush —
      // releasing exactly on the last sample truncates the tail of the note.
      // `durationStr` is only a floor: the decoded buffer is authoritative, but a
      // caller that measured a fraction of a second longer is not worth arguing
      // with.
      const holdMs = Math.min(
        Math.max(Math.round(Math.max(decodedSec, parseDurationSeconds(opts.durationStr)) * 1000) + 450, 1200),
        120000
      )
      this.log.info(`${opts.label}: recording ${holdMs}ms of audio`)
      await new Promise((resolve) => setTimeout(resolve, holdMs))

      await surface.mouseUpAt(spot.x, spot.y)
      held = false

      // The platform now owns a finished recording, and answering its send
      // control is how it says so. Waiting for that control to exist is the cheap
      // version of reading the chat back, and it catches the case that used to be
      // reported as a success and then vanished: a recording with no audio in it,
      // which the platform throws away rather than offering to send.
      //
      // Short on purpose. A press-and-hold mic *sends on release*, so the honest
      // case for this loop is the other interaction — a tap that started
      // hands-free recording — where the control is on screen before the release
      // has finished. Waiting longer buys nothing and charges every voice note
      // for it; callers with no control to find are expected to confirm against
      // the conversation instead, not to treat its absence as a failure.
      const sendControlMs = opts.sendControlMs ?? 1200
      const spotToSend = await this.run<{ x: number; y: number } | null>(
        `const b = await waitFor(() => (${opts.sendExpr}), ${sendControlMs});
         if (!b || !visible(b)) return null;
         b.scrollIntoView({ block: 'center', inline: 'nearest' });
         await sleep(20);
         return centerOf(b);`,
        {
          fallback: null,
          degradeOnError: false,
          timeoutMs: sendControlMs + 2000,
          label: `${opts.label}: await send control`
        }
      )
      if (!spotToSend) {
        this.log.debug(`${opts.label}: no send control after the release`)
        return false
      }

      await surface.clickAt(spotToSend.x, spotToSend.y)
      this.log.info(`${opts.label}: voice note sent over push-to-talk`)
      return true
    } finally {
      // A button left down leaves the page recording forever, so the release runs
      // even on the failure paths above.
      if (held) await surface.mouseUpAt(spot.x, spot.y)
      await this.disarmVirtualMic()
    }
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
      `const file = await fileFromDataUrl(${this.q(opts.audioDataUrl)}, 'voice-note.ogg', 'audio/ogg');
       const c = await waitFor(() => pick(${this.q(opts.composer)}), 6000);
       if (!c || !file) return false;
       focusField(c);
       return pasteFile(c, file);`,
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

    if (await this.submitComposer(opts.sendSelector, opts.composer)) {
      this.log.info('sent text message')
      return true
    }

    // The first message of a conversation is the one that fails, and it fails
    // because of what is *different* about it: the composer was reached by a click
    // a moment ago rather than still holding focus from the last send, and the
    // platform's send button is still re-rendering from empty to filled. One
    // retry, now that both have settled, is what turns that into a sent message —
    // and if it still does not take, the caller hears about it. This used to
    // return `true` and log 'sent text message' either way, which is precisely
    // how a dropped first message went unnoticed.
    await this.settle(150)
    if (await this.submitComposer(opts.sendSelector, opts.composer)) {
      this.log.info('sent text message (on retry)')
      return true
    }

    this.reportDegraded('Could not send the message')
    return false
  }
}
