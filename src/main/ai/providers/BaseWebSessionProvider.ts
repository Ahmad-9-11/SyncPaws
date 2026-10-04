/**
 * The shared driver for every web-session provider.
 *
 * A provider adapter built on this class contributes three things and nothing
 * else: a set of selectors (`definition.ts`), a capability declaration
 * (`capabilities.ts`), and the handful of URL/parsing quirks unique to its site
 * (`adapter.ts`). All the mechanics of "type a prompt into somebody's chat UI and
 * read the reply back out as a stream" live here, once.
 *
 * How replies stream without touching a private API: the provider's own page is
 * already rendering the answer token by token, so this driver polls the rendered
 * assistant turn and emits the growing text as deltas. SyncPaws needs no
 * knowledge of the provider's internal endpoints, and there is nothing to break
 * when those endpoints change.
 *
 * What this driver will not do, by design:
 *
 *  - It does not bypass anything. A CAPTCHA, an expired session, a paused
 *    subscription or a message limit all end the same way: a normalised
 *    {@link ProviderError} that the UI turns into an honest explanation and a
 *    real choice ("reconnect" / "continue with another AI"). There is no evasion,
 *    no automated challenge solving, and no retry-until-it-works loop.
 *  - It does not touch credentials. It reads rendered text and dispatches input.
 *    Cookies and tokens stay where Chromium put them.
 *  - It does not assume unlimited usage.
 */
import type {
  AiModelOption,
  ProviderCapabilities,
  AiTransportKind,
  AiSessionState
} from '@shared/types'
import type { Logger } from '@main/logger'
import { ProviderError, toProviderError } from '@main/ai/errors'
import type { AiSessionHost, AiSurface } from '@main/ai/session/ai-session-host'
import { renderContextPackage } from '@main/ai/ContextBuilder'
import {
  clickStopScript,
  diagnoseNoReplyScript,
  downloadFileScript,
  focusComposerScript,
  isPageFailure,
  probeComposerScript,
  probeLoginScript,
  probeRateLimitScript,
  probeSendButtonScript,
  readComposerScript,
  readReplyScript,
  type ComposerInfo,
  type NoReplyDiagnosis,
  type PageLoginState,
  type ReplySnapshot
} from './page-script'
import type {
  AIProvider,
  ProviderConnectOptions,
  ProviderDefinition,
  ProviderFile,
  ProviderFileResult,
  ProviderSendRequest,
  ProviderSendResult,
  ProviderSessionStatus,
  ProviderStreamEvent
} from './types'

/** Timings, gathered here so they can be reasoned about as a set. */
const TIMING = {
  /** How long to wait for the provider's page to finish its first load. */
  pageLoadMs: 30_000,
  /** How long to wait for a new assistant turn to appear after submitting. */
  replyStartMs: 45_000,
  /** Hard ceiling on one reply, long enough for extended-thinking answers. */
  replyTotalMs: 300_000,
  /** Poll interval while reading a growing reply. */
  pollMs: 350,
  /**
   * How long the text must stop changing to call a turn finished, when the
   * provider's own page has confirmed it (`turnComplete`).
   *
   * Short, because it is not a guess: the provider has stopped streaming and
   * rendered the answer's action row, so all this waits for is the last paint.
   */
  stableMs: 700,
  /**
   * The same window when the page has offered no such confirmation.
   *
   * Long, and deliberately much longer than {@link stableMs}, because here the
   * quiet really is a guess. Models pause mid-answer — to think, to plan a tool
   * call, to wait on a slow token — and the visible symptom of guessing wrong is
   * a reply that stops half-written. Being slow to declare "done" costs the user
   * a few seconds; being wrong costs them the answer, and they have no way to
   * tell it was cut off rather than finished. The two are not worth the same, so
   * they do not get the same patience.
   */
  stableMsUnconfirmed: 4_000,
  /** Interval between login checks while the sign-in window is open. */
  loginPollMs: 1_500,
  /**
   * How long to keep probing before believing a page that has said nothing.
   *
   * Long, because the alternative is being wrong in the expensive direction. The
   * markers this waits for are mounted by the provider's own front-end after its
   * bundle has parsed and its session check has come back, and on a cold start
   * behind a fresh TLS handshake and Cloudflare that is routinely several
   * seconds. Giving up early does not produce a faster answer, it produces a
   * false one.
   */
  storedSessionProbeMs: 10_000,
  /** Default patience for an interactive sign-in. */
  interactiveLoginMs: 5 * 60_000
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

/** Everything a concrete web-session adapter must supply. */
export interface WebSessionProviderOptions {
  id: string
  displayName: string
  adapterVersion: string
  capabilities: ProviderCapabilities
  host: AiSessionHost
  log: Logger
  /**
   * Resolves the definition in force *right now*.
   *
   * A function rather than a value so an installed integration update takes
   * effect on the next request without re-creating the adapter.
   */
  getDefinition: () => ProviderDefinition
}

export abstract class BaseWebSessionProvider implements AIProvider {
  readonly transport: AiTransportKind = 'web-session'
  readonly id: string
  readonly displayName: string
  readonly adapterVersion: string

  protected readonly log: Logger
  protected readonly host: AiSessionHost
  private readonly capabilities: ProviderCapabilities
  private readonly resolveDefinition: () => ProviderDefinition

  private lastState: AiSessionState = 'disconnected'
  private lastCheckedAt = 0
  private integrationOutdated = false
  /** Serialises turns: two prompts must never race into the same composer. */
  private lock: Promise<void> = Promise.resolve()

  constructor(options: WebSessionProviderOptions) {
    this.id = options.id
    this.displayName = options.displayName
    this.adapterVersion = options.adapterVersion
    this.capabilities = options.capabilities
    this.host = options.host
    this.log = options.log
    this.resolveDefinition = options.getDefinition
  }

  protected get definition(): ProviderDefinition {
    return this.resolveDefinition()
  }

  getCapabilities(): ProviderCapabilities {
    return this.capabilities
  }

  // --- session lifecycle ----------------------------------------------------

  async connect(opts: ProviderConnectOptions = {}): Promise<ProviderSessionStatus> {
    this.lastState = 'connecting'
    try {
      const stored = await this.host.hasStoredSession(this.id)
      const surface = this.host.ensureSurface(this.id)
      try {
        await this.ensureHome(surface)
      } catch (homeErr) {
        this.log.warn(`[ai:${this.id}] initial page load warning: ${String(homeErr)}`)
      }

      let login = await this.probeLogin(surface)
      if (login === 'in') return this.settleStatus('connected')
      if (login === 'out') {
        return this.settleStatus(stored ? 'expired' : 'disconnected', `${this.displayName} is not signed in.`)
      }

      if (stored) {
        // Wait for the app to finish booting before concluding anything. The page
        // being loaded is not the same as the app being hydrated, and the login
        // markers live in a header that React mounts well after `load` fires, so a
        // probe that has not seen a marker yet is not a probe that saw a
        // signed-out page.
        const deadline = Date.now() + TIMING.storedSessionProbeMs
        while (Date.now() < deadline) {
          login = await this.probeLogin(surface)
          if (login === 'in') return this.settleStatus('connected')
          if (login === 'out') {
            return this.settleStatus('expired', `${this.displayName} session expired.`)
          }
          await sleep(500)
        }
        // Still inconclusive with the window spent. There are cookies in this
        // provider's partition and its page never said otherwise, so the session
        // stands and the next request judges it for real. Reporting 'expired'
        // here — which is what this used to do after four seconds — is a claim
        // nothing verified, and it is paid for by a user re-entering a password
        // they did not need to.
        this.log.info(`[ai:${this.id}] login probe inconclusive; keeping the stored session`)
        return this.settleStatus('connected')
      }

      // Non-interactive check:
      if (!opts.interactive) {
        return this.settleStatus('disconnected', `${this.displayName} is not signed in.`)
      }

      // External browser sign-in: sign-in happens in Google Chrome via AiAuthBridge.
      // We probe the background surface until Chrome finishes syncing or timeout expires.
      const deadline = Date.now() + (opts.timeoutMs ?? 15_000)
      while (Date.now() < deadline) {
        await sleep(TIMING.loginPollMs)
        login = await this.probeLogin(surface)
        if (login === 'in') {
          return this.settleStatus('connected')
        }
      }
      return this.settleStatus('disconnected', 'Sign-in pending.')
    } catch (err) {
      const error = toProviderError(err, this.id)
      this.log.warn(`[ai:${this.id}] connect failed: ${error.code} (${String(err)})`)
      return this.settleStatus(error.code === 'NETWORK_ERROR' ? 'unavailable' : 'error', error.userMessage)
    }
  }

  async disconnect(): Promise<void> {
    // Releases the view only. The stored session survives, so reconnecting is a
    // page load rather than another sign-in — deleting it is a separate,
    // explicit action (`clearSessionData`).
    this.host.destroySurface(this.id)
    this.lastState = 'disconnected'
    this.lastCheckedAt = Date.now()
  }

  isConnected(): boolean {
    return this.lastState === 'connected'
  }

  async getSessionStatus(): Promise<ProviderSessionStatus> {
    const stored = await this.host.hasStoredSession(this.id)
    const surface = this.host.peekSurface(this.id)

    // No view is up. That is the state of every provider at launch and of any
    // provider the user is not currently talking to, and it says nothing about the
    // session: cookies live in Chromium's partition whether or not a window is
    // holding them, so "no view" is not evidence of "signed out".
    //
    // This used to answer 'disconnected', and that is precisely what made a
    // signed-in ChatGPT ask to be signed in again on every single start. Both
    // surfaces that show connection state — the settings card and the model
    // picker — read this method, so both announced "Not Connected" before anything
    // had looked at a page. A stored session is the best evidence available here,
    // and everything that actually *uses* the session re-verifies first (`connect`,
    // and `assertUsable` before every turn), so a cookie that has genuinely gone
    // stale still surfaces as an honest "session expired" at the moment it matters.
    if (!surface || surface.isDestroyed()) {
      return this.settleStatus(stored ? 'connected' : 'disconnected')
    }

    try {
      const login = await this.probeLogin(surface)
      if (login === 'in') return this.settleStatus('connected')
      if (login === 'out') {
        return this.settleStatus(stored ? 'expired' : 'disconnected')
      }
      // Inconclusive: the page is hydrating, or it is on a detour this adapter does
      // not recognise. Neither is a signed-out session. Whatever we last actually
      // established stands, and with no history to stand on the stored session
      // does — the same tri-state rule every platform adapter follows.
      if (this.lastState === 'connected' || this.lastState === 'expired') {
        return this.settleStatus(this.lastState)
      }
      return this.settleStatus(stored ? 'connected' : 'disconnected')
    } catch (err) {
      const error = toProviderError(err, this.id)
      return this.settleStatus(stored ? 'expired' : 'error', error.userMessage)
    }
  }

  async clearSessionData(): Promise<void> {
    await this.host.clearSessionData(this.id)
    this.lastState = 'disconnected'
    this.integrationOutdated = false
    this.lastCheckedAt = Date.now()
  }

  dispose(): void {
    this.host.destroySurface(this.id)
  }

  // --- conversations --------------------------------------------------------

  async createConversation(): Promise<string | null> {
    const surface = this.host.ensureSurface(this.id)
    await this.navigate(surface, this.definition.urls.home)
    // Most providers only mint a thread id once the first message is sent.
    return this.extractConversationId(surface.getURL())
  }

  async loadConversation(externalConversationId: string): Promise<void> {
    const template = this.definition.urls.conversation
    if (!template) {
      throw new ProviderError('UNSUPPORTED_FEATURE', this.id, {
        userMessage: `${this.displayName} does not support reopening a specific thread.`
      })
    }
    const surface = this.host.ensureSurface(this.id)
    await this.navigate(surface, template.replace('{id}', encodeURIComponent(externalConversationId)))
  }

  /**
   * The only model choice a web session actually has: whatever the site is set to.
   *
   * SyncPaws drives these providers by typing into their own pages, so the model
   * in force is the one the user selected on the provider's site — and the only
   * place to change it is there. Capabilities already say
   * `supportsModelSelection: false`; this now agrees with them.
   *
   * It did not always. Each adapter used to override this with a list of specific
   * model names ("Gemini 2.0 Flash", "GPT-4o", "Claude 3.7 Sonnet") that no code
   * could select and no page had confirmed, so the picker advertised a model the
   * answer was not necessarily coming from. A label the user cannot act on and
   * cannot verify is worse than no label, and it reads as the app having changed
   * the model behind their back — which is exactly how it was reported.
   *
   * The context window is the provider's own advertised figure from
   * `capabilities`, so it remains useful for budgeting without claiming to name
   * a model.
   */
  async listModels(): Promise<AiModelOption[]> {
    return [
      {
        modelId: 'current',
        displayName: 'Provider default',
        approxContextWindow: this.capabilities.approxContextWindow
      }
    ]
  }

  // --- sending --------------------------------------------------------------

  async sendMessage(req: ProviderSendRequest): Promise<ProviderSendResult> {
    let content = ''
    let modelId: string | null = req.modelId ?? null
    let externalConversationId: string | null = req.externalConversationId ?? null
    let files: ProviderFile[] | undefined

    for await (const event of this.streamResponse(req)) {
      if (event.type === 'delta') content += event.text
      else if (event.type === 'done') content = event.content
      else if (event.type === 'model') modelId = event.modelId
      else if (event.type === 'conversation') externalConversationId = event.externalConversationId
      else if (event.type === 'files') files = event.files
    }

    return { content, modelId, externalConversationId, files }
  }

  /**
   * Resolve a file this provider offered, from the handle a reply carried.
   *
   * Deliberately not part of the turn lock: fetching a file does not touch the
   * composer, and holding the lock would make a download wait behind an
   * in-flight answer for no reason.
   *
   * Returns the bytes when the provider's page could reach them, or reports that
   * the provider's own download control was pressed — in which case the file
   * arrives through Electron's download machinery instead. Says `gone` when the
   * attachment is no longer in the page, which is the honest answer for a
   * `blob:` URL from a thread that has since been reloaded.
   */
  async downloadFile(handle: string): Promise<ProviderFileResult> {
    const surface = this.host.peekSurface(this.id)
    if (!surface || surface.isDestroyed()) return { ok: false, reason: 'gone' }
    try {
      const result = await this.evalPage<ProviderFileResult>(
        surface,
        downloadFileScript(this.definition.selectors.assistantMessage, handle),
        'download-file'
      )
      return result ?? { ok: false, reason: 'gone' }
    } catch (err) {
      this.log.warn(`[ai:${this.id}] file download failed: ${String(err)}`)
      return { ok: false, reason: 'failed' }
    }
  }

  /**
   * One turn, streamed from the provider's own rendered output.
   *
   * Holds a per-provider lock for the whole turn: the composer is a single
   * shared resource, and interleaving two prompts into it would corrupt both.
   */
  async *streamResponse(req: ProviderSendRequest): AsyncIterable<ProviderStreamEvent> {
    const release = await this.acquire()
    try {
      yield* this.driveTurn(req)
    } finally {
      release()
    }
  }

  /** Drive one full turn, yielding events as the provider produces them. */
  private async *driveTurn(req: ProviderSendRequest): AsyncGenerator<ProviderStreamEvent> {    try {
      const surface = this.host.ensureSurface(this.id)
      await this.prepareThread(surface, req)
      await this.assertUsable(surface)

      const prompt = this.renderPrompt(req)
      const baseline = await this.readSnapshot(surface)

      await this.fillComposer(surface, prompt)
      await this.submit(surface)
      await this.ensureSubmitted(surface, prompt, baseline)

      const conversationId = await this.captureConversationId(surface, req.externalConversationId)
      if (conversationId) yield { type: 'conversation', externalConversationId: conversationId }

      const content = yield* this.readReply(surface, baseline, prompt, req.signal)
      yield { type: 'done', content }
    } catch (err) {
      throw toProviderError(err, this.id)
    }
  }

  // --- steps a subclass may override ---------------------------------------

  /**
   * Turn the neutral context package into the text typed into the composer.
   *
   * On a handoff (or a brand-new provider thread) the full SyncPaws context block
   * goes in, because the provider has none of the history. On subsequent turns
   * the provider's own thread already holds the conversation, so only the user's
   * message is sent — which keeps the prompt short, fast and readable in the
   * provider's UI.
   */
  protected renderPrompt(req: ProviderSendRequest): string {
    const needsFullContext = req.context.isHandoff || !req.externalConversationId
    return needsFullContext ? renderContextPackage(req.context) : req.context.userMessage
  }

  /** Pull the provider's thread id out of its URL. Providers differ; most have one. */
  protected extractConversationId(_url: string): string | null {
    return null
  }

  /** Hook for adapters that must select a model before sending. */
  protected async applyModelSelection(_surface: AiSurface, _modelId: string): Promise<void> {
    // Default: no picker driving. Adapters with `supportsModelSelection` override.
  }

  /** Whether a URL belongs to this provider's own app (not an OAuth detour). */
  protected isProviderUrl(url: string): boolean {
    try {
      const host = new URL(url).hostname
      return this.definition.urls.allowedHosts.some(
        (allowed) => host === allowed || host.endsWith(`.${allowed}`)
      )
    } catch {
      return false
    }
  }

  // --- internals ------------------------------------------------------------

  /** Serialise turns per provider so two prompts cannot interleave. */
  private async acquire(): Promise<() => void> {
    let release = (): void => undefined
    const held = new Promise<void>((resolve) => {
      release = resolve
    })
    const previous = this.lock
    this.lock = previous.then(() => held)
    await previous
    return release
  }

  private settleStatus(state: AiSessionState, detail?: string): ProviderSessionStatus {
    this.lastState = state
    this.lastCheckedAt = Date.now()
    return {
      state,
      checkedAt: this.lastCheckedAt,
      integrationOutdated: this.integrationOutdated,
      detail
    }
  }

  /** Evaluate a probe, converting an in-page failure into PROVIDER_CHANGED. */
  protected async evalPage<T>(surface: AiSurface, code: string, what: string): Promise<T> {
    if (surface.isDestroyed()) {
      throw new ProviderError('PROVIDER_UNAVAILABLE', this.id, {
        userMessage: `${this.displayName}'s session view was closed. Reconnect to continue.`
      })
    }
    let result: unknown
    try {
      result = await surface.executeJavaScript(code)
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      if (msg.includes('Execution context was destroyed') || msg.includes('navigation') || msg.includes('not available')) {
        return null as unknown as T
      }
      throw new ProviderError('NETWORK_ERROR', this.id, { cause: err })
    }
    if (isPageFailure(result)) {
      this.integrationOutdated = true
      this.log.warn(`[ai:${this.id}] probe "${what}" failed in page: ${result.__spError}`)
      throw new ProviderError('PROVIDER_CHANGED', this.id)
    }
    return result as T
  }

  private async navigate(surface: AiSurface, url: string): Promise<void> {
    try {
      await surface.loadURL(url)
    } catch (err) {
      throw new ProviderError('NETWORK_ERROR', this.id, { cause: err })
    }
    await this.waitForReady(surface)
  }

  private async waitForReady(surface: AiSurface): Promise<void> {
    const deadline = Date.now() + TIMING.pageLoadMs
    while (Date.now() < deadline) {
      if (surface.isReady() && !surface.webContents.isLoading()) return
      await sleep(200)
    }
  }

  /** Make sure the provider's app is loaded, without disturbing an open thread. */
  private async ensureHome(surface: AiSurface): Promise<void> {
    const current = surface.getURL()
    if (!current || !this.isProviderUrl(current)) {
      await this.navigate(surface, this.definition.urls.home)
      return
    }
    await this.waitForReady(surface)
  }

  /** Put the page on the right thread for this request before typing into it. */
  private async prepareThread(surface: AiSurface, req: ProviderSendRequest): Promise<void> {
    const template = this.definition.urls.conversation
    const current = surface.getURL()

    if (req.externalConversationId && template) {
      const expected = template.replace('{id}', encodeURIComponent(req.externalConversationId))
      const onThread = current.includes(encodeURIComponent(req.externalConversationId))
      if (!onThread) await this.navigate(surface, expected)
      else await this.waitForReady(surface)
    } else if (!req.externalConversationId) {
      // No provider-side thread yet — start a clean one so the handoff context
      // is not appended to whatever the user last did on the site.
      await this.navigate(surface, this.definition.urls.home)
    } else {
      await this.ensureHome(surface)
    }

    if (req.modelId && this.capabilities.supportsModelSelection) {
      await this.applyModelSelection(surface, req.modelId)
    }
  }

  private async probeLogin(surface: AiSurface): Promise<PageLoginState> {
    const { loggedIn, loggedOut } = this.definition.selectors
    const current = surface.getURL()
    if (!current) return 'unknown'

    // Fast path: if the page is currently on a login/auth detour, it is definitively logged out
    const currentLower = current.toLowerCase()
    if (
      currentLower.includes('/login') ||
      currentLower.includes('/signin') ||
      currentLower.includes('/auth/login') ||
      currentLower.includes('reauth=1') ||
      currentLower.includes('accounts.google.com') ||
      currentLower.includes('auth.openai.com') ||
      currentLower.includes('auth0.openai.com') ||
      currentLower.includes('login.live.com') ||
      currentLower.includes('appleid.apple.com')
    ) {
      return 'out'
    }

    if (!this.isProviderUrl(current)) return 'unknown'

    try {
      const res = await this.evalPage<PageLoginState>(surface, probeLoginScript(loggedIn, loggedOut), 'login')
      return res ?? 'unknown'
    } catch {
      return 'unknown'
    }
  }

  /**
   * Refuse to send when the session or the provider's own limits say no.
   *
   * Reported, never worked around: the user gets the truth and a way forward.
   */
  private async assertUsable(surface: AiSurface): Promise<void> {
    let login = await this.probeLogin(surface)
    if (login === 'unknown') {
      // Allow brief moment for client-side routing to settle
      for (let i = 0; i < 4; i++) {
        await sleep(300)
        login = await this.probeLogin(surface)
        if (login !== 'unknown') break
      }
    }

    if (login === 'out') {
      const stored = await this.host.hasStoredSession(this.id)
      throw new ProviderError(stored ? 'SESSION_EXPIRED' : 'NOT_AUTHENTICATED', this.id)
    }

    const notice = await this.evalPage<string | null>(
      surface,
      probeRateLimitScript(this.definition.selectors.rateLimited),
      'rate-limit'
    )
    if (notice) {
      this.log.info(`[ai:${this.id}] provider reported a usage limit`)
      throw new ProviderError('RATE_LIMITED', this.id)
    }
  }

  /**
   * Read the thread's assistant turns as they stand, to compare against later.
   *
   * Returns the whole snapshot rather than a count on purpose. Counting was how
   * "has the reply arrived yet" used to be answered — capture the number of
   * turns, then wait for it to go up — and it is the wrong question to ask of a
   * front-end that virtualises its thread. A turn scrolled out of the render
   * window leaves the DOM entirely, so the number can fall as easily as it
   * rises: the count never exceeded the baseline, a reply sitting on screen
   * timed out as "did not respond", and on the next attempt the baseline was
   * captured short so the reader landed on an *older* answer and replayed it as
   * though it were new. Both of those were reported, from one cause.
   *
   * What is actually wanted is the newest turn's *content*, which is the one
   * thing a virtualised list guarantees is rendered.
   */
  private async readSnapshot(surface: AiSurface): Promise<ReplySnapshot> {
    const snapshot = await this.evalPage<ReplySnapshot>(
      surface,
      this.replyReadScript(),
      'reply-baseline'
    )
    return snapshot ?? { count: 0, text: null, generating: false, complete: null, files: [] }
  }

  /** The reply-reader snippet, built from this provider's selectors. */
  private replyReadScript(): string {
    return readReplyScript(
      this.definition.selectors.assistantMessage,
      this.definition.selectors.generating,
      this.definition.selectors.stopButton,
      this.definition.selectors.turnComplete
    )
  }

  /**
   * Type the prompt into the composer and verify it actually landed.
   *
   * Modern SPA front-ends (React, ProseMirror, Angular) hydrate asynchronously.
   * We poll for the composer up to 15s rather than failing immediately at t=0.
   */
  private async fillComposer(surface: AiSurface, prompt: string): Promise<void> {
    const deadline = Date.now() + 15_000
    let composer: ComposerInfo = { found: false, x: 0, y: 0, editable: false, hasContent: false }

    while (Date.now() < deadline) {
      composer = await this.evalPage<ComposerInfo>(
        surface,
        probeComposerScript(this.definition.selectors.composer),
        'composer'
      )
      if (composer.found) break

      // Check if redirected to login while loading
      const login = await this.probeLogin(surface)
      if (login === 'out') {
        const stored = await this.host.hasStoredSession(this.id)
        throw new ProviderError(stored ? 'SESSION_EXPIRED' : 'NOT_AUTHENTICATED', this.id)
      }

      await sleep(350)
    }

    if (!composer.found) {
      const login = await this.probeLogin(surface)
      const stored = await this.host.hasStoredSession(this.id)
      if (login === 'out' || !stored || login !== 'in') {
        throw new ProviderError(stored ? 'SESSION_EXPIRED' : 'NOT_AUTHENTICATED', this.id)
      }
      this.integrationOutdated = true
      throw new ProviderError('PROVIDER_CHANGED', this.id)
    }

    if (!surface.canInput()) {
      throw new ProviderError('PROVIDER_UNAVAILABLE', this.id, {
        userMessage: `SyncPaws could not reach ${this.displayName}'s input field. Close any open DevTools window and try again.`
      })
    }

    await surface.clickAt(composer.x, composer.y)
    await this.evalPage<boolean>(
      surface,
      focusComposerScript(this.definition.selectors.composer),
      'focus-composer'
    )
    // Selecting first means insertText replaces any draft instead of appending.
    await surface.insertText(prompt)
    await sleep(150)

    let landed = await this.evalPage<string | null>(
      surface,
      readComposerScript(this.definition.selectors.composer),
      'verify-composer'
    )

    // Fallback for rich editors if debugger input didn't land
    if (!landed || landed.length === 0) {
      await this.evalPage<boolean>(
        surface,
        `(() => {
          const sel = ${JSON.stringify(this.definition.selectors.composer)};
          const node = __sp.pick(sel);
          if (!node) return false;
          node.focus();
          if (node.isContentEditable) {
            document.execCommand('insertText', false, ${JSON.stringify(prompt)});
            node.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: ${JSON.stringify(prompt)} }));
            return true;
          } else if ('value' in node) {
            node.value = ${JSON.stringify(prompt)};
            node.dispatchEvent(new Event('input', { bubbles: true }));
            node.dispatchEvent(new Event('change', { bubbles: true }));
            return true;
          }
          return false;
        })()`,
        'fallback-composer'
      )
      await sleep(100)
      landed = await this.evalPage<string | null>(
        surface,
        readComposerScript(this.definition.selectors.composer),
        'verify-composer'
      )
    }

    if (!landed) {
      throw new ProviderError('PROVIDER_CHANGED', this.id, {
        userMessage: `SyncPaws could not type into ${this.displayName}. Its interface may have changed — check for an integration update.`
      })
    }
  }

  /** Submit the composer: the provider's own send button first, Enter as fallback. */
  private async submit(surface: AiSurface): Promise<void> {
    await sleep(200)
    const button = await this.evalPage<{ found: boolean; x: number; y: number }>(
      surface,
      probeSendButtonScript(this.definition.selectors.sendButton),
      'send-button'
    )
    if (button.found) {
      await surface.clickAt(button.x, button.y)
      await sleep(100)
      return
    }
    await surface.pressKey('Enter')
  }

  /**
   * Confirm the prompt actually left the composer, and send it again if it did not.
   *
   * {@link submit} reports whether it clicked, never whether anything happened —
   * a synthetic click on a button the provider had not yet enabled, or one whose
   * handler swallowed it, is indistinguishable from a successful send. The
   * composer is what can tell the difference: these front-ends clear it as part
   * of accepting a message, so text still sitting there after the click is a
   * prompt that was never sent. That case used to run the full 45-second
   * reply-start budget before failing as "did not respond", which put the blame on
   * the provider for something entirely on our side.
   *
   * The re-send is deliberately narrow, because the failure it guards against is
   * cheap and the mistake it could make is not. It fires only when the composer
   * still holds the prompt *and* no new assistant turn has appeared — under both
   * conditions nothing was submitted, so an Enter cannot duplicate a message. A
   * provider that keeps the draft while it answers is therefore left alone.
   */
  private async ensureSubmitted(
    surface: AiSurface,
    prompt: string,
    baseline: ReplySnapshot
  ): Promise<void> {
    // A beat for the provider's own send handler to clear the composer. Reading
    // immediately would catch the draft every time and re-send unconditionally.
    await sleep(700)

    const remaining = await this.readComposerText(surface)
    if (!remaining) return

    // Compare against the head of what we typed rather than the whole thing: some
    // composers normalise whitespace or truncate a long paste, and a false
    // negative here is the safe direction.
    const head = prompt.trim().slice(0, 40)
    if (!head || !remaining.includes(head)) return

    // The thread is what settles it. A provider that accepted the message may
    // still hold the draft for a moment, and re-sending that is a duplicate; a
    // provider that never took it leaves the thread exactly as it was. Read the
    // turn content as well as the count, because a count alone can fall as well
    // as rise on a virtualised thread and masquerade as "nothing happened".
    const now = await this.readSnapshot(surface)
    const threadMoved =
      now.count > baseline.count || (now.text !== null && now.text !== baseline.text)
    if (threadMoved) return

    this.log.warn(`[ai:${this.id}] prompt still in the composer after submit; sending again`)
    await this.evalPage<boolean>(
      surface,
      focusComposerScript(this.definition.selectors.composer),
      'focus-composer'
    )
    await surface.pressKey('Enter')
    await sleep(400)
  }

  /** What the composer currently holds, or null if it could not be read. */
  private async readComposerText(surface: AiSurface): Promise<string | null> {
    try {
      return await this.evalPage<string | null>(
        surface,
        readComposerScript(this.definition.selectors.composer),
        'read-composer'
      )
    } catch {
      // Unreadable is not evidence of an unsent message, and this check is only
      // ever allowed to add a re-send, never to fail a turn.
      return null
    }
  }

  /**
   * Say what the page looked like when a turn produced nothing.
   *
   * "Did not respond" is what this driver reports for half a dozen unrelated
   * situations, and they need different fixes: the prompt never left, the provider
   * is answering and our reader cannot see it, or a navigation took the page away.
   * Without this the only way to tell them apart was to reproduce it by hand with
   * the page open. Best-effort — a diagnosis that itself throws must not replace
   * the honest error the caller is about to raise.
   */
  private async diagnoseNoReply(surface: AiSurface, baseline: number): Promise<void> {
    try {
      const found = await this.evalPage<NoReplyDiagnosis>(
        surface,
        diagnoseNoReplyScript(
          this.definition.selectors.composer,
          this.definition.selectors.assistantMessage,
          this.definition.selectors.generating,
          this.definition.selectors.stopButton
        ),
        'diagnose-no-reply'
      )
      const turns = found.turns
        .map((t) => `${t.selector}[visible=${t.visible} total=${t.matched}]`)
        .join(' ')
      this.log.warn(
        `[ai:${this.id}] no reply after ${TIMING.replyStartMs}ms — url=${found.url} ` +
          `composerHolds=${found.composerText ? JSON.stringify(found.composerText) : '<empty>'} ` +
          `generating=${found.generating} stopShowing=${found.stopShowing} baseline=${baseline} ` +
          `turns: ${turns} pageTail=${JSON.stringify(found.excerpt)}`
      )
    } catch (err) {
      this.log.warn(`[ai:${this.id}] no reply, and the page could not be inspected: ${String(err)}`)
    }
  }

  /** Note a newly minted provider-side thread id, if the URL now carries one. */
  private async captureConversationId(
    surface: AiSurface,
    existing: string | null | undefined
  ): Promise<string | null> {
    if (existing) return null
    // Providers rewrite the URL a beat after the first message is accepted.
    for (let attempt = 0; attempt < 12; attempt += 1) {
      const id = this.extractConversationId(surface.getURL())
      if (id) return id
      await sleep(400)
    }
    return null
  }

  /**
   * Poll the growing assistant turn, yielding deltas, until it settles.
   *
   * "Settled" means the provider's generating affordance is gone *and* the text
   * has stopped changing — for {@link TIMING.stableMs} when the page has
   * positively confirmed the answer is whole, and for the much longer
   * {@link TIMING.stableMsUnconfirmed} when it has not.
   *
   * Two rules here exist specifically to stop a reply being cut off, and both are
   * about what this loop refuses to believe:
   *
   *  - **`seen` never shrinks.** A read shorter than what has already accumulated
   *    is the DOM mid-repaint, not the model retracting its answer, and these
   *    front-ends repaint constantly while streaming — React swaps the turn's
   *    subtree, markdown gets re-rendered as blocks complete. The old code
   *    assigned any differing read straight into `seen`, so a single poll that
   *    caught a partial repaint replaced a full answer with a fragment and then
   *    handed that fragment to the user as the reply.
   *  - **The turn is read once more before returning.** The settle rule asks
   *    "has nothing changed for N ms", and the poll that answers it is always N ms
   *    old by construction — a chunk that painted just after it is invisible.
   *    {@link confirmReply} closes that window and can only ever lengthen the
   *    answer, never shorten it.
   */
  private async *readReply(
    surface: AiSurface,
    baseline: ReplySnapshot,
    prompt: string,
    signal: AbortSignal | undefined
  ): AsyncGenerator<ProviderStreamEvent, string> {
    const startedAt = Date.now()
    let seen = ''
    let lastChangeAt = Date.now()
    let appeared = false
    /** Sticky: once the provider's page has confirmed a whole answer, it is whole. */
    let confirmed = false
    /** Signature of the last file list emitted, so each one is announced once. */
    let seenFiles = ''

    /**
     * Is the turn now on screen the answer to what we just sent?
     *
     * Asked of the *content*, never of a position. The reader always returns the
     * newest turn, so before the provider starts answering this is still the turn
     * that was there before the send — and the only thing that changes when a
     * reply begins is that text. Two candidates are refused explicitly:
     *
     *  - the prompt itself, read back because the provider put the user's own
     *    message into a container the selector also matches. That is the mistake
     *    that shows a user their own words as the AI's answer.
     *  - the turn we recorded before sending, unless the thread has also grown —
     *    in which case the model really did produce the same answer twice, and
     *    refusing it would turn a genuine repetition into "did not respond".
     */
    const arrived = (snapshot: ReplySnapshot): boolean => {
      const text = snapshot.text
      if (text === null || text.length === 0) return false
      if (prompt && text === prompt) return false
      if (baseline.text !== null && text === baseline.text && snapshot.count <= baseline.count) {
        return false
      }
      return true
    }

    while (Date.now() - startedAt < TIMING.replyTotalMs) {
      if (signal?.aborted) {
        await this.stopGeneration(surface)
        break
      }

      const snapshot = await this.evalPage<ReplySnapshot>(
        surface,
        this.replyReadScript(),
        'read-reply'
      )

      // A `null` here is not an empty page: `evalPage` returns it when the
      // provider navigated out from under the eval, which is a normal thing for
      // these front-ends to do mid-turn — claude.ai in particular moves from
      // /new to /chat/<id> as the first message is accepted. Dereferencing it
      // threw a TypeError that surfaced as UNKNOWN_ERROR, blaming the provider
      // for a race this loop is built to poll through. Skip the poll instead.
      if (!snapshot) {
        await sleep(TIMING.pollMs)
        continue
      }

      if (Array.isArray(snapshot.files) && snapshot.files.length > 0) {
        const signature = JSON.stringify(snapshot.files)
        if (signature !== seenFiles) {
          seenFiles = signature
          yield { type: 'files', files: snapshot.files }
        }
      }

      if (arrived(snapshot) && snapshot.text !== null) {
        appeared = true
        const read = snapshot.text
        if (snapshot.complete === true) confirmed = true

        const grown = read.length > seen.length
        if (grown && read.startsWith(seen)) {
          yield { type: 'delta', text: read.slice(seen.length) }
          seen = read
          lastChangeAt = Date.now()
        } else if (grown) {
          // Longer, but not an extension of what we had: the provider re-rendered
          // the turn from a different base (an edit, or a markdown pass that
          // restructured it). Restate the whole thing rather than emit a bogus diff.
          seen = read
          lastChangeAt = Date.now()
        }
        // A shorter or equal read falls through and changes nothing: see the
        // class comment above. Adopting it is what truncated answers.

        if (!snapshot.generating) {
          const quietFor = Date.now() - lastChangeAt
          const settledFor = confirmed ? TIMING.stableMs : TIMING.stableMsUnconfirmed
          if (quietFor >= settledFor && seen.length > 0) {
            return await this.confirmReply(surface, baseline, seen)
          }
        }
      } else if (!appeared && Date.now() - startedAt > TIMING.replyStartMs) {
        // Nothing arrived at all: find out why rather than time out silently.
        await this.diagnoseNoReply(surface, baseline.count)
        await this.assertUsable(surface)
        throw new ProviderError('PROVIDER_UNAVAILABLE', this.id, {
          userMessage: `${this.displayName} did not respond. Your conversation is safe — try again or continue with another AI.`
        })
      }

      await sleep(TIMING.pollMs)
    }

    if (seen.length > 0) return seen
    throw new ProviderError('PROVIDER_UNAVAILABLE', this.id, {
      userMessage: `${this.displayName} stopped responding partway through. Your conversation is safe — try again or continue with another AI.`
    })
  }

  /**
   * One last read after a turn has looked settled, adopting the longer text.
   *
   * Only ever lengthens: a shorter read here means the page is mid-repaint, which
   * is exactly the case the accumulated text is already the better answer for.
   * Failure is contained because this is the last step of a turn that has already
   * succeeded — the cost of an unreadable page at this instant should be nothing,
   * not an error the user has to deal with.
   */
  private async confirmReply(
    surface: AiSurface,
    _baseline: ReplySnapshot,
    seen: string
  ): Promise<string> {
    if (surface.isDestroyed()) return seen
    try {
      const snapshot = await this.evalPage<ReplySnapshot>(
        surface,
        this.replyReadScript(),
        'confirm-reply'
      )
      // No count test any more, and none is wanted: this reads the newest turn,
      // which is the one `seen` came from. A longer read of that same turn is a
      // chunk that painted after the settle poll, and adopting it can only ever
      // add to the answer — which is the whole point of the extra read.
      if (snapshot && typeof snapshot.text === 'string' && snapshot.text.length > seen.length) {
        this.log.debug(`[ai:${this.id}] recovered ${snapshot.text.length - seen.length} chars after settling`)
        return snapshot.text
      }
    } catch (err) {
      this.log.debug(`[ai:${this.id}] could not confirm the reply: ${String(err)}`)
    }
    return seen
  }

  /** Ask the provider to stop, using its own stop control. */
  private async stopGeneration(surface: AiSurface): Promise<void> {
    try {
      await this.evalPage<boolean>(
        surface,
        clickStopScript(this.definition.selectors.stopButton),
        'stop'
      )
    } catch {
      // Stopping is best-effort; the turn is being abandoned either way.
    }
  }
}
