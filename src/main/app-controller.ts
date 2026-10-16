/**
 * AppController — the composition root and single hub the IPC layer talks to.
 *
 * It owns the long-lived pieces (config, theme, view host, adapters, the three
 * windows, tray, and the background services) and coordinates the flows between
 * them: searching across platforms, ranking, sending, reacting to config
 * changes, and pushing typed events to the renderers. Keeping this orchestration
 * in one place lets `index.ts` stay a thin bootstrap and the IPC handlers stay
 * declarative.
 */
import {
  app,
  globalShortcut,
  clipboard,
  nativeImage,
  powerMonitor,
  session,
  Notification,
  type WebContents
} from 'electron'
import { is } from '@electron-toolkit/utils'
import type {
  AppConfig,
  ClipboardImage,
  ContactPage,
  OutgoingMedia,
  PlatformId,
  PlatformMeta,
  PlatformRuntimeStatus,
  ResolvedTheme,
  SearchResult,
  SendHistoryEntry,
  SendResult,
  SendTarget
} from '@shared/types'
import { PLATFORM_IDS } from '@shared/types'
import { PLATFORM_META, PLATFORM_META_LIST } from '@shared/defaults'
import { rankSearchResults, identityKey } from '@shared/ranking'
import { buildContactIndex, pageContacts, type ContactIndex } from '@shared/contact-index'
import { Events, type EventChannel, type EventPayload } from '@shared/ipc-channels'
import type { ListContactsRequest, OpenChatRequest, SendClipboardRequest, SendTextRequest, SendVoiceNoteRequest, PlayVoiceNoteRequest, PickMediaResponse, SendMediaRequest } from '@shared/ipc-channels'
import { logger } from './logger'
import { envString } from './env'
import { ConfigStore } from './store/config-store'
import { ContactCacheStore } from './store/contact-cache-store'
import { SendHistory } from './services/send-history'
import { AvatarCache } from './services/avatar-cache'
import { ThemeService } from './services/theme'
import { ClipboardWatcher } from './services/clipboard-watcher'
import { MascotCursorTracker } from './services/mascot-cursor'
import { applyLaunchOnStartup } from './services/startup'
import { runSelfTest } from './services/self-test'
import { pickMedia } from './media-picker'
import { ViewHost } from './views/view-host'
import { createAdapter } from './platforms/registry'
import type { AdapterContext, PlatformAdapter } from './platforms/base-platform'
import { ALL_CONTACTS_MAX } from './platforms/base-platform'
import { PopupWindow, type Anchor } from './windows/popup'
import { SettingsWindow } from './windows/settings'
import { MascotWindow } from './windows/mascot'
import { join } from 'node:path'
import { SyncPawsTray } from './tray'
import { appPngIconPath } from './paths'
import { ConversationStore } from './ai/ConversationStore'
import { CredentialManager } from './ai/CredentialManager'
import { ProviderRegistry } from './ai/ProviderRegistry'
import { ContextManager } from './ai/ContextManager'
import { AiSessionHost } from './ai/session/ai-session-host'
import { AiAuthBridge } from './ai/session/ai-auth-bridge'
import { IntegrationManager } from './ai/updates/IntegrationManager'
import { registerAiIpc } from './ai/ipc'

/**
 * How often the priority-contact notification sweep runs.
 *
 * Deliberately unhurried: each sweep scrapes every enabled platform's chat list,
 * which is the heaviest background read the app performs, and a notification
 * arriving a few seconds later costs nothing (see {@link startPriorityWatcher},
 * which also suppresses sweeps while a send is in flight).
 */
const PRIORITY_SWEEP_INTERVAL_MS = 20_000

/**
 * Shortest gap between two {@link Events.ContactsChanged} pushes.
 *
 * The popup re-reads the pages it has loaded on every push, so the event is a
 * round trip rather than a free signal. A walk emits a batch roughly every
 * settle period, and one push per batch would be dozens of re-reads for a list
 * the user can watch filling in anyway — this keeps it to a handful per walk.
 */
const CONTACTS_PUSH_INTERVAL_MS = 700

/**
 * How long {@link AppController.listContacts} is willing to make the popup wait
 * for a cold index before answering with what it has.
 *
 * The first paint after a launch is competing with logins and page loads; a
 * partial list that fills in beats a spinner that hides an already-correct
 * answer for however long the slowest platform takes.
 */
const COLD_START_BUDGET_MS = 2500

/**
 * How many of each platform's most recent chats the idle view is built from.
 *
 * The idle view is "the chats I am actually in", so it is served from each
 * platform's own chat list rather than from the accumulated contact cache. That
 * list is bounded by what the platform keeps mounted — WhatsApp's virtualised
 * sidebar holds roughly sixty rows — so this is a ceiling, not a promise.
 */
const RECENTS_PER_PLATFORM = 40

/**
 * How long after launch the full contact walk waits before starting.
 *
 * The walk scrolls every enabled platform's entire chat list, which is the
 * heaviest thing SyncPaws does. It used to run the moment the sessions came up,
 * which meant it was still grinding through WhatsApp's list while the user was
 * typing their first message — stealing the page from the send they were
 * waiting on. Nothing the user meets first needs it: the idle view is built
 * from recent chats, and an instant search over the cache covers everything
 * already known, with the live platform search behind it. So it is deferred off
 * the launch path entirely and only ever runs when the app is otherwise idle.
 */
const CONTACT_WALK_DELAY_MS = 20_000

/**
 * How long a recents read is treated as current.
 *
 * Without this the idle view reads itself in a loop. A finished read publishes
 * {@link Events.ContactsChanged}, the popup re-reads the pages it has loaded,
 * that re-read asks for a refresh, and the refresh scrapes every chat list
 * again — forever, for a list the user is often not even looking at. A window
 * makes the cycle terminate: whoever asks within it is answered from memory.
 *
 * Short enough that reopening the popup after a real pause gets a fresh list,
 * long enough that a page of scrolling and a push landing back to back do not
 * each pay for a scrape.
 */
const RECENTS_TTL_MS = 15_000

/**
 * How much of the contact index an empty search returns.
 *
 * The popup pages the index directly now, so this only serves the contact
 * pickers in Settings, which ask for "everyone recent" when their box is
 * cleared. Small on purpose: it renders into a short dropdown, not a list.
 */
const EMPTY_QUERY_HEAD = 12

export class AppController {
  private readonly log = logger.scoped('controller')
  private readonly config = new ConfigStore()
  private readonly contactStore = new ContactCacheStore()
  private readonly history = new SendHistory()
  private readonly avatars = new AvatarCache()
  private readonly theme = new ThemeService()
  private readonly clipboardWatcher = new ClipboardWatcher()
  private readonly viewHost = new ViewHost(logger)
  private readonly tray: SyncPawsTray
  private readonly popup: PopupWindow
  private readonly settings = new SettingsWindow()
  private readonly mascot: MascotWindow
  private readonly mascotTracker: MascotCursorTracker

  private conversationStore!: ConversationStore
  private credentialManager!: CredentialManager
  private aiSessionHost!: AiSessionHost
  private aiAuthBridge!: AiAuthBridge
  private integrationManager!: IntegrationManager
  private readonly providerRegistry = new ProviderRegistry()
  private contextManager!: ContextManager

  private readonly adapters = new Map<PlatformId, PlatformAdapter>()
  /** In-flight {@link ensureAdapter} calls, so concurrent callers share one. */
  private readonly adapterBuilds = new Map<PlatformId, Promise<PlatformAdapter | null>>()
  private readonly statuses = new Map<PlatformId, PlatformRuntimeStatus>()
  private locked = false

  constructor() {
    this.popup = new PopupWindow()
    this.mascot = new MascotWindow(
      () => this.config.get().mascotPosition,
      (pos) => this.config.update({ mascotPosition: pos }),
      () => this.updateMascotTracking()
    )
    this.tray = new SyncPawsTray(
      {
        onTogglePopup: (anchor) => this.togglePopup(anchor),
        onOpenSettings: () => this.openSettings(),
        onToggleFocusMode: () => this.toggleFocusMode(),
        onDropImage: (file) => this.armFromFile(file),
        onQuit: () => this.quit()
      },
      logger
    )
    this.mascotTracker = new MascotCursorTracker(
      () => this.mascot.getCenter(),
      (sample) => this.send(Events.MascotCursor, sample, this.mascotTargets())
    )

    // Seed status for every platform from persisted config.
    const cfg = this.config.get()
    for (const id of PLATFORM_IDS) {
      const enabled = cfg.platforms[id].enabled
      this.statuses.set(id, { id, connection: enabled ? 'connecting' : 'disconnected', enabled })
    }
  }

  // --- lifecycle -----------------------------------------------------------

  /**
   * Bring everything up. Called once, after `app.whenReady()`.
   *
   * Ordered by what the user meets first rather than by dependency: the tray, the
   * global shortcut and the mascot *are* what "the app started" means to someone
   * sitting in front of it, and none of them needs a database. The AI subsystem —
   * which does — is kicked off at the very end and deliberately not awaited; see
   * {@link initAiSubsystem}.
   */
  async start(): Promise<void> {
    // Before anything can ask: seed the cache from the previous session, so the
    // first search and the first paint of the contact list have real rows to
    // work with while the platforms are still logging in. The walk corrects
    // them shortly afterwards.
    this.seedContactsFromDisk()

    const cfg = this.config.get()

    this.theme.apply(cfg.theme)
    this.tray.init(cfg, this.theme.resolved())
    applyLaunchOnStartup(cfg.launchOnStartup)
    this.registerShortcut(this.effectiveShortcut(cfg.shortcut))

    // Push clipboard-armed state to the popup + mascot, and reflect it on the tray.
    this.clipboardWatcher.onArmedChange((event) => {
      this.tray.setArmed(event.armed)
      this.send(Events.ClipboardArmed, event, this.popupTargets())
      this.send(Events.MascotArmed, { armed: event.armed }, this.mascotTargets())
    })

    // Theme changes (OS or explicit) re-theme the tray and every renderer.
    this.theme.onChange((resolved) => {
      this.tray.setTheme(resolved)
      this.send(Events.ThemeChanged, resolved, this.allTargets())
    })

    // Pause mascot tracking while the machine is locked/asleep.
    powerMonitor.on('lock-screen', () => this.setLocked(true))
    powerMonitor.on('suspend', () => this.setLocked(true))
    powerMonitor.on('unlock-screen', () => this.setLocked(false))
    powerMonitor.on('resume', () => this.setLocked(false))

    this.log.info('Starting mascot with config:', { mascotEnabled: cfg.mascotEnabled, mascotPosition: cfg.mascotPosition })
    if (cfg.mascotEnabled !== false) this.mascot.show()
    this.updateMascotTracking()

    // Eagerly pre-warm logins for enabled platforms on launch so sessions are
    // authenticated and responsive before the user hits the shortcut.
    //
    // Not delayed any more. This used to wait 600ms "so the popup renderer and
    // dev server load cleanly first", which in practice just meant every platform
    // login — and therefore the whole contact index behind them — started 600ms
    // later than it had to, for the sake of a renderer that is a separate process
    // and a couple of hundred kilobytes.
    void this.warmEnabledPlatforms()

    // A live check against the user's real sessions, when asked for. Nothing
    // runs unless SYNCPAWS_SELFTEST names at least one query.
    void runSelfTest(this)

    // Start priority contacts background notification monitor
    this.startPriorityWatcher()

    // Everything the user can see or touch is live from this point on.
    this.log.info('started')

    // …and the one slow part, off the critical path.
    void this.initAiSubsystem()

    if (is.dev) {
      setTimeout(() => this.openPopup(undefined, true), 300)
    }
  }

  /**
   * Bring up the AI subsystem: the sql.js-backed conversation store, the
   * credential vault, the provider registry and the session host.
   *
   * Deliberately *not* awaited by {@link start}, and that separation is the point.
   * Opening the store means compiling sql.js's wasm module and reading the
   * database off disk — by a wide margin the slowest thing this app does at
   * launch. Nothing the user meets first needs any of it: the tray, the global
   * shortcut, the clipboard watcher and every search channel read state the
   * controller already holds. Awaiting this inside `start()` put the tray icon,
   * the keyboard shortcut and the entire IPC contract behind a database the
   * search shell never touches, so a launch looked hung for as long as sql.js
   * took to come up.
   *
   * The AI IPC channels are registered here rather than alongside the rest
   * because they are the one part of the contract that genuinely cannot answer
   * before this resolves.
   */
  private async initAiSubsystem(): Promise<void> {
    try {
      this.conversationStore = await ConversationStore.create()
    } catch (err) {
      // Without the store there is no AI workspace at all — no conversations, no
      // memory, no credentials. Leave the channels unregistered: a channel that
      // exists but rejects on every call is worse to debug than one that is
      // honestly absent.
      this.log.error(
        'Could not open the AI database — the AI workspace will be unavailable',
        String(err)
      )
      return
    }

    try {
      this.credentialManager = new CredentialManager(this.conversationStore)
      this.aiSessionHost = new AiSessionHost(logger)

      /**
       * Refresh everything that depends on a provider's session being live.
       *
       * Returns the refreshed statuses so each caller can decide what to do about
       * them; it deliberately does *not* put anything on screen itself.
       */
      const refreshProvider = async (providerId: string): Promise<void> => {
        try {
          const provider = this.providerRegistry.get(providerId)
          if (provider) {
            await provider.connect({ interactive: false })
          }
          this.conversationStore.recordProviderConnection(providerId)
          const statuses = await this.providerRegistry.getAllStatuses()
          this.send(Events.AiProvidersChanged as any, statuses as any, this.statusTargets())
        } catch (err) {
          logger.warn(`Failed to refresh provider on connect: ${String(err)}`)
        }
      }

      // Two different events used to share one handler, and both of them stole
      // focus. They are not the same event.
      //
      // This one follows a sign-in the user just started *inside SyncPaws* — they
      // clicked "Sign in", a window opened, they typed a password. Meeting them
      // with the workspace is the obvious next thing, so it is the one of the two
      // that may raise the popup.
      const onUserSignedIn = async (providerId: string): Promise<void> => {
        await refreshProvider(providerId)
        this.openPopupWithAi(providerId)
      }

      // This one follows a session arriving over the local bridge — a bookmarklet
      // or the Chrome companion extension posting cookies. Nothing about that is
      // a request to look at SyncPaws: the extension can sync on its own schedule,
      // and the old shared handler answered every sync by force-showing and
      // focusing the popup, which is what made the AI workspace appear to open by
      // itself. A session appearing in the background is worth exactly what it
      // says — the provider is connected now — so the status refresh above is the
      // whole response.
      const onSessionSynced = refreshProvider

      this.aiSessionHost.setOnLoginDetected(onUserSignedIn)

      this.aiAuthBridge = new AiAuthBridge({
        log: logger.scoped('ai-auth-bridge'),
        store: this.conversationStore,
        onProviderConnected: onSessionSynced
      })
      this.integrationManager = new IntegrationManager({
        log: logger.scoped('integration-manager'),
        directory: join(app.getPath('userData'), 'integrations')
      })
      this.providerRegistry.init({
        host: this.aiSessionHost,
        credentials: this.credentialManager,
        updates: this.integrationManager
      })
      this.contextManager = new ContextManager(
        this.conversationStore,
        this.providerRegistry,
        this.credentialManager
      )

      this.initAiIpc()
      this.log.info('AI subsystem ready')
    } catch (err) {
      this.log.error(
        'AI subsystem failed to initialise — the AI workspace will be unavailable',
        String(err)
      )
    }
  }

  /** In-memory cache of known contacts across platforms for <5ms instant search. */
  private contactCache = new Map<string, SearchResult>()
  /**
   * The raw rows the idle view is built from — each enabled platform's own
   * recent-chat list, keyed by platform, last time it was read.
   *
   * Kept separate from {@link contactCache} on purpose. The cache is a
   * *superset* accumulated from everything SyncPaws has ever seen (chat-list
   * walks, live searches, the saved snapshot), and its rows carry timestamps
   * from three different sources of varying honesty — a search result is
   * stamped "now" because that is when we met it, not when the user last spoke
   * to them. Paging the idle view straight out of that is what put people the
   * user has never messaged at the top of a list meant to answer "who am I
   * talking to". These rows come from one place — the platform's chat list —
   * so their order means exactly what it looks like.
   *
   * Keyed rather than flattened because the platforms are read together and
   * fail independently: a WhatsApp that is still showing its QR code returns
   * nothing, and folding that nothing into a single list would take Telegram's
   * chats down with it. A platform that fails keeps its previous rows.
   */
  private recentsByPlatform = new Map<PlatformId, SearchResult[]>()
  /**
   * The merged, ordered view over {@link recentsByPlatform} that the idle list
   * is paged from: one row per person, most recently active first.
   *
   * Derived rather than stored, so it can follow every batch without the two
   * disagreeing about who exists or in what order.
   */
  private recents: ContactIndex = { contacts: [] }
  /** In-flight recents refresh, if any. Single-flight — see {@link refreshRecents}. */
  private recentsBuild: Promise<void> | null = null
  /** When the recents list was last rebuilt, for the {@link RECENTS_TTL_MS} window. */
  private recentsBuiltAt = 0
  /**
   * The in-flight all-contacts walk, if any.
   *
   * Single-flight because the idle view and a cold search can both ask at once
   * and the answer is the same walk — two parallel ones would fight over the
   * same pages for no extra information.
   */
  private indexBuild: Promise<void> | null = null
  /** Timestamps for the {@link Events.ContactsChanged} throttle. */
  private indexPushedAt = 0
  private indexPushTimer: NodeJS.Timeout | null = null
  /** The deferred full-walk timer, so it can be cancelled on dispose. */
  private contactWalkTimer: NodeJS.Timeout | null = null
  private priorityWatcherTimer: NodeJS.Timeout | null = null
  private priorityKnownStates = new Map<string, { lastSubtitle: string; wasUnread: boolean }>()
  private priorityInitialized = false
  /** True while a notification sweep is mid-flight, so ticks can't stack. */
  private prioritySweepRunning = false
  /**
   * How many user-initiated sends are currently running. Background work reads
   * this to stand down — see {@link startPriorityWatcher}.
   */
  private activeSends = 0

  /**
   * Bring every enabled platform's session up, so logins/QR handshakes are done
   * before the user reaches for the shortcut.
   *
   * Paced rather than parallel — platforms are brought up one at a time to avoid
   * socket/network contention during the burst of page loads.
   *
   * The two reads that follow the logins are deliberately split. The *recents*
   * read runs straight away, because it is what the popup's idle view shows and
   * it only touches each platform's top chat-list rows. The *full walk* — which
   * scrolls every chat list to its end, the heaviest thing this app does — is
   * pushed off by {@link CONTACT_WALK_DELAY_MS}. It used to start here, which
   * meant it was grinding through WhatsApp's list at the exact moment the user
   * was typing their first message, stealing the page from the send they were
   * waiting on. Nothing the user meets first needs it: the idle view comes from
   * recents, search hits the in-memory cache instantly, and the platform's own
   * live search sits behind that.
   */
  async warmEnabledPlatforms(): Promise<void> {
    const cfg = this.config.get()
    const enabledIds = PLATFORM_IDS.filter((id) => cfg.platforms[id].enabled)
    for (const id of enabledIds) {
      try {
        await this.ensureAdapter(id)
      } catch (err) {
        this.log.warn(`Warmup failed for ${id}:`, err)
      }
      // Small pause between platforms to avoid socket/network service contention on Windows
      await new Promise((resolve) => setTimeout(resolve, 350))
    }
    // Now that the sessions are up, read the chat lists the idle view is built
    // from — then leave the exhaustive walk to run once nobody is waiting.
    void this.refreshRecents()
    this.scheduleContactWalk()
  }

  /** Queue the full contact walk for when the launch burst has settled. */
  private scheduleContactWalk(): void {
    if (this.contactWalkTimer) return
    this.contactWalkTimer = setTimeout(() => {
      this.contactWalkTimer = null
      void this.refreshContactIndex()
    }, CONTACT_WALK_DELAY_MS)
  }

  /** Background watcher for incoming messages from priority contacts. */
  private startPriorityWatcher(): void {
    if (this.priorityWatcherTimer) return
    this.priorityWatcherTimer = setInterval(() => {
      // Stand down entirely while a send is in flight. The sweep is a
      // background nicety that reads every platform's chat list; a send is the
      // thing the user is actually watching. Letting the sweep start anyway put
      // a full DOM scrape in front of the send's small, urgent round trips on
      // the page's single main thread — the scrape still lost the race, but the
      // send had to wait for it to lose.
      if (this.prioritySweepRunning || this.activeSends > 0) return
      this.prioritySweepRunning = true
      void this.checkPriorityNotifications().finally(() => {
        this.prioritySweepRunning = false
      })
    }, PRIORITY_SWEEP_INTERVAL_MS)
  }

  private async checkPriorityNotifications(): Promise<void> {
    const cfg = this.config.get()
    const mode = cfg.notificationMode ?? (cfg.notificationsEnabled === false ? 'off' : 'all')
    if (mode === 'off') return

    const isPriorityOnly = mode === 'priority'
    const prioritySet = new Set((cfg.priorityContacts || []).map((c) => c.toLowerCase().trim()))
    const isFirstRun = !this.priorityInitialized
    // Collected per sweep and folded in at the end: the cache write is what makes
    // the saved snapshot stale, and a 20-second background poll has no business
    // scheduling one per contact read.
    const seen: SearchResult[] = []

    for (const id of PLATFORM_IDS) {
      if (!cfg.platforms[id].enabled) continue
      const adapter = this.adapters.get(id)
      if (!adapter) continue

      try {
        const recents = await adapter.getRecentChats(10)
        for (const r of recents) {
          seen.push(r)
          const nameMatch = prioritySet.has(r.name.toLowerCase().trim())
          const userMatch = r.username && prioritySet.has(r.username.toLowerCase().trim())
          const shouldNotify = !isPriorityOnly || nameMatch || userMatch

          if (shouldNotify) {
            const contactKey = `${r.platformId}:${r.chatId}`
            const currentSubtitle = (r.subtitle || '').trim()
            const isUnread = Boolean(r.unread)
            const prevState = this.priorityKnownStates.get(contactKey)

            if (!isFirstRun && prevState) {
              // Only trigger when there is a genuinely new message or transition to unread
              const hasNewMessage = isUnread && (currentSubtitle !== prevState.lastSubtitle || (!prevState.wasUnread && isUnread))
              if (hasNewMessage) {
                if (Notification.isSupported()) {
                  const notif = new Notification({
                    title: `SyncPaws • ${r.name}`,
                    body: currentSubtitle || `Sent you a new message on ${r.platformId}`,
                    icon: appPngIconPath()
                  })
                  notif.on('click', () => {
                    this.openPopup()
                  })
                  notif.show()
                }
              }
            }

            // Record latest state
            this.priorityKnownStates.set(contactKey, {
              lastSubtitle: currentSubtitle,
              wasUnread: isUnread
            })
          }
        }
      } catch {
        /* best-effort polling */
      }
    }

    this.priorityInitialized = true

    // The sweep just re-read everyone's chat list, so the search cache now holds
    // current rows — that is the whole of its contribution. It deliberately does
    // *not* touch the recents list, even though it reads the same list the recents
    // build does: it asks each platform for 10 rows where the idle view wants 40,
    // so folding its answer in would shrink the visible list by three quarters
    // every twenty seconds. The idle view is refreshed when the popup opens,
    // which is the only moment its length or order is on screen.
    this.rememberContacts(seen)
  }

  /**
   * Push any pending browser-session writes to disk before the process goes away.
   *
   * Split out from {@link dispose} because disposal is synchronous and this is the
   * one part of shutting down that must be allowed to complete: Chromium buffers
   * cookie and storage writes, and a partition that is still holding a refreshed
   * session token in memory when the app exits has effectively lost it. Quitting
   * waits on this (bounded) rather than racing it.
   */
  async flushSessions(): Promise<void> {
    try {
      await this.aiSessionHost?.flushSessions()
    } catch (err) {
      this.log.warn(`could not flush AI sessions on shutdown: ${String(err)}`)
    }
  }

  dispose(): void {
    if (this.priorityWatcherTimer) {
      clearInterval(this.priorityWatcherTimer)
      this.priorityWatcherTimer = null
    }
    if (this.indexPushTimer) {
      clearTimeout(this.indexPushTimer)
      this.indexPushTimer = null
    }
    if (this.contactWalkTimer) {
      clearTimeout(this.contactWalkTimer)
      this.contactWalkTimer = null
    }
    // Last chance to persist: the debounced writes may still be pending, and
    // quitting is exactly the case the saved snapshots exist for. Both of them —
    // the search cache and the recents list the next launch paints from.
    this.contactStore.flushAll()
    globalShortcut.unregisterAll()
    this.mascotTracker.stop()
    this.clipboardWatcher.stop()
    for (const adapter of this.adapters.values()) adapter.dispose()
    this.adapters.clear()
    this.viewHost.dispose()
    this.tray.destroy()
    this.popup.destroy()
    this.aiAuthBridge?.dispose()
    try {
      this.conversationStore.close()
    } catch {
      // ignore
    }
  }

  private quit(): void {
    app.quit()
  }

  // --- search & contacts ---------------------------------------------------

  /**
   * Search across every enabled platform.
   *
   * Split in two by design. The popup is a keystroke-driven UI, so the *first*
   * answer has to be immediate: anything already known locally is ranked and
   * returned on this call (sub-millisecond — it is a pure function over an
   * in-memory map). The slower reality — driving each platform's own search and
   * waiting for its DOM — then runs in the background and is *pushed* to the
   * popup as {@link Events.SearchResultsLive}.
   *
   * Previously this function awaited the live search behind a 1800ms ceiling
   * before returning anything, which meant the instant cache was computed and
   * then discarded on every keystroke: the popup showed a spinner for up to two
   * seconds while a correct, already-in-memory answer sat unused.
   *
   * The inline `await` survives only for a genuinely cold cache (first search of
   * a session), where returning nothing at all would be worse than waiting.
   */
  async search(query: string): Promise<SearchResult[]> {
    const cfg = this.config.get()
    const hidden = cfg.hideSensitiveContacts !== false ? cfg.hiddenContacts : []
    const trimmed = query.trim()
    // An empty query means "the idle view", which the popup now fills by paging
    // the contact index rather than by asking for a search. Kept as a small head
    // of that index for the settings screens' contact pickers, which do search
    // for an empty string when their box is cleared.
    if (!trimmed) return this.recentContacts(EMPTY_QUERY_HEAD)

    // Match instantly against memory cache for immediate <2ms feedback.
    const cachedList = Array.from(this.contactCache.values())
    const instant =
      cachedList.length > 0
        ? rankSearchResults(trimmed, cachedList, cfg.contactPreferences, hidden)
        : []

    if (instant.length > 0) {
      void this.enrichSearch(trimmed, hidden)
      return this.avatars.resolveResults(instant)
    }

    // Cold cache: nothing local to show, so this one query pays for the round
    // trip rather than leaving the user staring at an empty list.
    const live = await this.runLiveSearch(trimmed, hidden)
    return this.avatars.resolveResults(live)
  }

  /**
   * Run the platform searches for `query` in the background and push whatever
   * comes back to the popup.
   *
   * What is pushed is the re-ranked *whole* contact cache, not just the rows the
   * platforms returned this time. A platform search routinely omits a contact
   * the cached answer already showed — and replacing the list wholesale would
   * make a row disappear from under the user's cursor mid-click. The cache is a
   * superset, so re-ranking it can only add and reorder, never remove.
   *
   * The payload carries the query so the renderer can drop results the user has
   * already typed past — without it, a slow search for "ba" could overwrite the
   * results for "basit" that the user is now looking at.
   */
  private async enrichSearch(trimmed: string, hidden?: string[]): Promise<void> {
    await this.runLiveSearch(trimmed, hidden)

    const cfg = this.config.get()
    const merged = rankSearchResults(
      trimmed,
      Array.from(this.contactCache.values()),
      cfg.contactPreferences,
      hidden
    )
    if (merged.length === 0) return

    const resolved = await this.avatars.resolveResults(merged)
    this.send(Events.SearchResultsLive, { query: trimmed, results: resolved }, this.popupTargets())
  }

  /**
   * Ask every enabled platform to search, bounded so one wedged platform can't
   * hold the whole query hostage. Results also refresh the shared contact cache,
   * which is what makes the next keystroke's instant path find them.
   */
  private async runLiveSearch(trimmed: string, hidden?: string[]): Promise<SearchResult[]> {
    const cfg = this.config.get()
    const livePromise = this.collectFromEnabled((adapter) => adapter.search(trimmed))
    const liveResults = await Promise.race([
      livePromise,
      new Promise<SearchResult[]>((resolve) => setTimeout(() => resolve([]), 1800))
    ])

    for (const r of liveResults) {
      this.contactCache.set(`${r.platformId}:${r.chatId}`, r)
    }
    this.contactStore.schedule([...this.contactCache.values()])

    return rankSearchResults(trimmed, liveResults, cfg.contactPreferences, hidden)
  }

  /**
   * The head of the recents list — the popup's idle view, and the shape
   * `Invoke.RecentContacts` has always returned.
   *
   * Synchronous over the in-memory index, so it stays sub-millisecond; the read
   * that fills it runs behind, kicked off here because "the popup is asking what
   * is recent" is the exact moment a slightly stale answer is worth correcting.
   */
  async recentContacts(limit: number): Promise<SearchResult[]> {
    void this.refreshRecents()
    return (await this.pageOfRecents(0, limit)).items
  }

  /**
   * One page of the recents list.
   *
   * On a cold start the list holds whatever the previous session left behind —
   * see {@link seedContactsFromDisk} — so there is normally something real to
   * page immediately. It only waits when even that was empty (a first launch, or
   * a snapshot that failed its shape check), and then only for
   * {@link COLD_START_BUDGET_MS}: answering with a partial list that fills in
   * beats holding a blank panel for the length of the slowest platform's login.
   */
  async listContacts(req: ListContactsRequest): Promise<ContactPage> {
    if (this.recents.contacts.length === 0) {
      await Promise.race([
        this.refreshRecents(),
        new Promise<void>((resolve) => setTimeout(resolve, COLD_START_BUDGET_MS))
      ])
    } else {
      void this.refreshRecents()
    }
    return this.pageOfRecents(req.offset, req.limit)
  }

  /** Slice the list, resolving avatars for the slice only — never the whole list. */
  private async pageOfRecents(offset: number, limit: number): Promise<ContactPage> {
    const page = pageContacts(this.recents, offset, limit)
    if (page.items.length === 0) return page
    return { ...page, items: await this.avatars.resolveResults(page.items) }
  }

  /**
   * Re-read every enabled platform's chat list.
   *
   * Single-flight: several callers want this at once (the idle view painting, a
   * cold page request, the popup opening) and they all want the same answer —
   * two parallel reads would fight over the same pages for no extra information.
   *
   * Stood down while a send is in flight, for the same reason the priority sweep
   * is: this is a full chat-list scrape, and letting it start would put it in
   * front of a small, urgent send on the page's single main thread. Skipping is
   * safe precisely because nothing is lost — whoever asked will ask again, and
   * the list already on screen stays correct until then.
   */
  private refreshRecents(): Promise<void> {
    if (this.activeSends > 0) return Promise.resolve()
    if (this.recentsBuild) return this.recentsBuild
    if (Date.now() - this.recentsBuiltAt < RECENTS_TTL_MS) return Promise.resolve()
    const build = this.runRecentsBuild().catch((err) => {
      // A failed read is never fatal: the list keeps the rows it already had,
      // which is strictly better than the popup losing the chats it can see.
      this.log.debug('recents build failed (contained)', err)
    })
    this.recentsBuild = build
    void build.finally(() => {
      if (this.recentsBuild === build) this.recentsBuild = null
    })
    return build
  }

  private async runRecentsBuild(): Promise<void> {
    const cfg = this.config.get()
    const enabled = PLATFORM_IDS.filter((id) => cfg.platforms[id].enabled)
    const adapters = await Promise.all(enabled.map((id) => this.ensureAdapter(id)))

    // Collected platform by platform rather than through `collectFromEnabled`,
    // which flattens: a platform that is still logging in returns nothing, and
    // on a flat list that nothing is indistinguishable from "this platform has
    // no chats" — so its previous rows would be dropped and the idle view would
    // visibly empty itself every time a session reconnected.
    const settled = await Promise.all(
      adapters.map(async (adapter, i) => {
        if (!adapter) return null
        try {
          return { id: enabled[i], rows: await adapter.getRecentChats(RECENTS_PER_PLATFORM) }
        } catch (err) {
          this.log.debug(`recents read failed for ${enabled[i]} (contained)`, err)
          return null
        }
      })
    )
    for (const entry of settled) {
      if (entry) this.recentsByPlatform.set(entry.id, entry.rows)
    }

    this.rebuildRecents()
    this.recentsBuiltAt = Date.now()
    this.publishContactsChanged(true)
  }

  /**
   * Ensure the search cache reflects every platform's full chat list.
   *
   * This walk only feeds {@link contactCache} — the instant-search superset — so
   * it publishes nothing. The idle view is no longer derived from it, which is
   * what let it move off the launch path entirely.
   *
   * Single-flight: concurrent callers share one walk.
   */
  private refreshContactIndex(): Promise<void> {
    if (this.activeSends > 0) return Promise.resolve()
    if (this.indexBuild) return this.indexBuild
    const build = this.runContactIndexBuild().catch((err) => {
      // A failed walk is never fatal — the cache keeps whatever it already held,
      // which is strictly better than the popup losing search results.
      this.log.debug('contact walk failed (contained)', err)
    })
    this.indexBuild = build
    void build.finally(() => {
      if (this.indexBuild === build) this.indexBuild = null
    })
    return build
  }

  private async runContactIndexBuild(): Promise<void> {
    // Every enabled platform walks in parallel — `collectFromEnabled` runs them
    // together and contains each one's failure, so one wedged page cannot hold
    // the others' contacts back.
    const found = await this.collectFromEnabled(async (adapter) => {
      if (!adapter.getAllContacts) return []
      return adapter.getAllContacts({
        max: ALL_CONTACTS_MAX,
        onBatch: (batch) => this.rememberContacts(batch)
      })
    })
    this.rememberContacts(found)
  }

  /**
   * Record rows in the shared contact cache and mark the saved snapshot stale.
   *
   * Every writer of {@link contactCache} goes through here so the persisted copy
   * can never drift from the in-memory one — the whole point of saving it is that
   * the next launch starts from the state this one ended in.
   */
  private rememberContacts(rows: readonly SearchResult[]): void {
    if (rows.length === 0) return
    for (const row of rows) this.contactCache.set(`${row.platformId}:${row.chatId}`, row)
    this.contactStore.schedule([...this.contactCache.values()])
  }

  /**
   * Seed both in-memory stores from the previous session's snapshots.
   *
   * Two files, because they answer two different questions and are stale in
   * different ways. The search cache is the accumulated superset — every contact
   * this app has ever seen — and only exists to make the first keystroke instant.
   * The recents list is the popup's idle view: what was on screen when the app
   * last quit, so a cold start paints a real chat list instead of a spinner while
   * WhatsApp Web finishes logging in.
   */
  private seedContactsFromDisk(): void {
    const cfg = this.config.get()

    for (const row of this.contactStore.load()) {
      // A snapshot outlives a settings change: a platform the user has since
      // turned off must not reappear in the popup just because it was connected
      // the last time the app ran.
      if (!cfg.platforms[row.platformId]?.enabled) continue
      this.contactCache.set(`${row.platformId}:${row.chatId}`, row)
    }

    // Regrouped by platform so the seeded rows go through exactly the same merge
    // the live read does — the file holds the merged result, and re-merging it
    // yields the same people in the same order. It also means a platform that is
    // no longer enabled can be dropped below without a second code path.
    for (const row of this.contactStore.loadRecents()) {
      if (!cfg.platforms[row.platformId]?.enabled) continue
      const rows = this.recentsByPlatform.get(row.platformId)
      if (rows) rows.push(row)
      else this.recentsByPlatform.set(row.platformId, [row])
    }
    this.rebuildRecents()
  }

  /**
   * Drop one platform's contacts — used when it is disconnected or its session
   * is cleared.
   *
   * Without this, logging out of WhatsApp would leave its people in the popup
   * (and, now, in both saved snapshots) offering sends that can only fail.
   */
  private forgetPlatformContacts(id: PlatformId): void {
    const hadRecents = this.recentsByPlatform.delete(id)
    let removed = false
    for (const key of [...this.contactCache.keys()]) {
      if (key.startsWith(`${id}:`)) {
        this.contactCache.delete(key)
        removed = true
      }
    }
    if (!removed && !hadRecents) return
    this.contactStore.schedule([...this.contactCache.values()])
    if (hadRecents) this.rebuildRecents()
    // Publish even with an empty list: whatever the popup has loaded is now
    // wrong, and it can only learn that from this event.
    this.publishContactsChanged(false)
  }

  /** Re-derive the ordered idle list from the per-platform chat rows. */
  private rebuildRecents(): void {
    const cfg = this.config.get()
    const all = [...this.recentsByPlatform.values()].flat()
    this.recents = buildContactIndex(all, {
      preferences: cfg.contactPreferences,
      hiddenContacts: cfg.hiddenContacts,
      hideSensitive: cfg.hideSensitiveContacts !== false
    })
    this.contactStore.scheduleRecents(this.recents.contacts)
  }

  /**
   * Tell the popup the idle list moved, at most once per
   * {@link CONTACTS_PUSH_INTERVAL_MS}.
   *
   * Throttled rather than debounced, with a trailing push guaranteed: the popup
   * re-reads the pages it has loaded on every push, so one push per platform
   * would be five re-reads of the same list. The final `complete` push always
   * goes out immediately — it is the signal the UI is waiting for.
   */
  private publishContactsChanged(complete: boolean): void {
    const now = Date.now()
    const since = now - this.indexPushedAt

    if (!complete && since < CONTACTS_PUSH_INTERVAL_MS) {
      if (!this.indexPushTimer) {
        this.indexPushTimer = setTimeout(() => {
          this.indexPushTimer = null
          this.publishContactsChanged(false)
        }, CONTACTS_PUSH_INTERVAL_MS - since)
      }
      return
    }

    if (this.indexPushTimer) {
      clearTimeout(this.indexPushTimer)
      this.indexPushTimer = null
    }
    this.indexPushedAt = now
    this.send(
      Events.ContactsChanged,
      { total: this.recents.contacts.length, complete },
      this.popupTargets()
    )
  }

  /** In-memory message cache for instant Mini-Chat rendering. */
  private messageCache = new Map<string, import('@shared/types').ChatMessage[]>()

  /** Fetch recent messages from a conversation thread for the Mini-Chat view. */
  async getChatMessages(req: import('@shared/ipc-channels').GetChatMessagesRequest): Promise<import('@shared/types').ChatMessage[]> {
    const key = `${req.platformId}:${req.chatId}`
    const cached = this.messageCache.get(key)
    const adapter = await this.ensureAdapter(req.platformId)
    if (!adapter) return cached || []
    try {
      const msgs = await adapter.getChatMessages(req.chatId, req.limit)
      if (msgs && msgs.length > 0) {
        const resolved = await this.avatars.resolveChatMessages(req.platformId, msgs)
        this.messageCache.set(key, resolved)
        return resolved
      }
      return cached || msgs
    } catch (err) {
      this.log.warn(`failed to fetch messages for ${req.platformId}:${req.chatId}`, err)
      return cached || []
    }
  }

  /** Dispatch typing status to platform adapter. */
  async sendTyping(req: import('@shared/ipc-channels').SendTypingRequest): Promise<void> {
    const adapter = await this.ensureAdapter(req.platformId)
    if (adapter && adapter.sendTyping) {
      await adapter.sendTyping(req.chatId, req.isTyping)
    }
  }

  /**
   * Retract one message on the platform behind the popup.
   *
   * On success the cached thread is brought in line with what the platform just
   * did, so a poll landing in the next second serves the corrected thread rather
   * than briefly resurrecting the message the user just watched disappear. The
   * next scrape still wins over this — if the platform did not in fact delete
   * anything, the message returns, which is the honest outcome.
   */
  async deleteMessage(
    req: import('@shared/ipc-channels').DeleteMessageRequest
  ): Promise<import('@shared/ipc-channels').MessageActionResult> {
    const adapter = await this.ensureAdapter(req.platformId)
    if (!adapter) {
      return { ok: false, error: `Connect ${req.platformId} first.` }
    }
    const result = await adapter.deleteMessage(req.chatId, req.messageId, req.forEveryone)
    if (result.ok) {
      const key = `${req.platformId}:${req.chatId}`
      const cached = this.messageCache.get(key)
      if (cached) {
        this.messageCache.set(
          key,
          cached.filter((m) => m.id !== req.messageId)
        )
      }
    }
    return result
  }

  /** Rewrite one already-sent message, then mirror the change into the cache. */
  async editMessage(
    req: import('@shared/ipc-channels').EditMessageRequest
  ): Promise<import('@shared/ipc-channels').MessageActionResult> {
    const adapter = await this.ensureAdapter(req.platformId)
    if (!adapter) {
      return { ok: false, error: `Connect ${req.platformId} first.` }
    }
    const result = await adapter.editMessage(req.chatId, req.messageId, req.text)
    if (result.ok) {
      const key = `${req.platformId}:${req.chatId}`
      const cached = this.messageCache.get(key)
      if (cached) {
        this.messageCache.set(
          key,
          cached.map((m) => (m.id === req.messageId ? { ...m, text: req.text, edited: true } : m))
        )
      }
    }
    return result
  }

  async testAiProvider(providerId: string, prompt: string): Promise<{ ok: boolean; reply?: string; error?: string }> {
    const provider = this.providerRegistry.get(providerId)
    if (!provider) return { ok: false, error: 'Provider not found' }
    const status = await provider.connect({ interactive: false })
    if (status.state !== 'connected') {
      return { ok: false, error: `Provider status: ${status.state} (${status.detail || ''})` }
    }
    try {
      const conv = this.conversationStore.createConversation(`Test ${providerId}`)
      const result = await provider.sendMessage({
        context: {
          conversationId: conv.id,
          conversationTitle: conv.title,
          targetProviderId: provider.id,
          isHandoff: false,
          userMessage: prompt,
          importantDecisions: [],
          longTermMemory: [],
          projectContext: [],
          preferences: [],
          goals: [],
          unresolvedQuestions: [],
          summaries: [],
          recentMessages: [],
          estimatedTokens: 10
        },
        modelId: 'current'
      })
      return { ok: true, reply: result.content }
    } catch (err: any) {
      return { ok: false, error: err?.message || String(err) }
    }
  }

  async openChat(req: OpenChatRequest): Promise<void> {
    const adapter = await this.ensureAdapter(req.platformId)
    if (adapter) await adapter.openChat(req.chatId)
  }

  async sendClipboard(req: SendClipboardRequest): Promise<SendResult[]> {
    const results: SendResult[] = []
    // The popup's own copy of the image wins over what is on the clipboard now.
    // It is showing the user a thumbnail, so those are the bytes the user believes
    // they are sending — and re-reading the OS clipboard made the send a race
    // against whatever was copied since, which is how an image that was visibly
    // staged arrived with nothing to attach. The read is only the fallback, for a
    // caller with no image in hand; it is still done once, up front, so every
    // target of one fan-out gets the same picture.
    const image = req.image ?? this.getClipboardImage() ?? undefined
    // Sequential: the OS clipboard and the on-screen view are shared resources,
    // so fanning out in parallel would race them. One target at a time.
    // We deliberately do NOT hide the popup here — the renderer keeps focus so
    // it can show per-target success/failure, then dismisses itself on success.
    this.activeSends++
    try {
      for (const target of req.targets) {
        results.push(await this.sendToOne(target, image))
      }
    } finally {
      this.activeSends--
    }
    return results
  }

  private async sendToOne(target: SendTarget, image?: ClipboardImage): Promise<SendResult> {
    const adapter = await this.ensureAdapter(target.platformId)
    if (!adapter) return { target, ok: false, error: 'Platform not connected' }
    try {
      // Hand the decoded image to the adapter: an OS-level paste is a no-op in a
      // window that was never shown, so the bytes have to travel with the call.
      await adapter.sendClipboardContent(target.chatId, image)
      this.history.record(target.platformId, target.name, 'image')
      // Learn which platform the user actually reached this person on, so next
      // time they search that contact this platform ranks first and becomes the
      // merged representative. This is the write side of `contactPreferences`,
      // which the ranking/merge layer already reads.
      this.config.setContactPreference(identityKey(target.name), target.platformId)
      return { target, ok: true }
    } catch (err) {
      this.log.warn(`send to ${target.platformId} failed`, err)
      return { target, ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  }

  /**
   * Send a typed message to every chosen target — SyncPaws' primary action.
   * Like {@link sendClipboard}, this runs sequentially and deliberately keeps the
   * popup focused (no platform window is revealed), so the little DM bar can show
   * per-target ticks and dismiss itself on success.
   */
  async sendText(req: SendTextRequest): Promise<SendResult[]> {
    const text = req.text.trim()
    if (!text) return req.targets.map((target) => ({ target, ok: false, error: 'Empty message' }))
    const results: SendResult[] = []
    this.activeSends++
    try {
      for (const target of req.targets) {
        results.push(await this.sendTextToOne(target, text))
      }
    } finally {
      this.activeSends--
    }
    return results
  }

  private async sendTextToOne(target: SendTarget, text: string): Promise<SendResult> {
    const adapter = await this.ensureAdapter(target.platformId)
    if (!adapter) return { target, ok: false, error: 'Platform not connected' }
    try {
      await adapter.sendText(target.chatId, text)
      this.history.record(target.platformId, target.name, 'text')
      // Same preference-learning as image sends: remember where we reached them.
      this.config.setContactPreference(identityKey(target.name), target.platformId)
      return { target, ok: true }
    } catch (err) {
      this.log.warn(`text send to ${target.platformId} failed`, err)
      return { target, ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  }

  /**
   * Send a recorded voice note (audio data URL) to every chosen target.
   */
  async sendVoiceNote(req: SendVoiceNoteRequest): Promise<SendResult[]> {
    if (!req.dataUrl) return req.targets.map((target) => ({ target, ok: false, error: 'Empty voice note' }))
    const results: SendResult[] = []
    this.activeSends++
    try {
      for (const target of req.targets) {
        results.push(await this.sendVoiceNoteToOne(target, req.dataUrl, req.duration))
      }
    } finally {
      this.activeSends--
    }
    return results
  }

  private async sendVoiceNoteToOne(target: SendTarget, dataUrl: string, duration?: string): Promise<SendResult> {
    const adapter = await this.ensureAdapter(target.platformId)
    if (!adapter) return { target, ok: false, error: 'Platform not connected' }
    try {
      if (adapter.sendVoiceNote) {
        await adapter.sendVoiceNote(target.chatId, dataUrl, duration)
      } else {
        await adapter.sendText(target.chatId, `🎤 [Voice message ${duration || ''}]`)
      }
      this.history.record(target.platformId, target.name, 'voice')
      this.config.setContactPreference(identityKey(target.name), target.platformId)
      return { target, ok: true }
    } catch (err) {
      this.log.warn(`voice note send to ${target.platformId} failed`, err)
      return { target, ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  }

  /**
   * Trigger native playback of an incoming voice note on the platform view.
   */
  async playVoiceNote(req: PlayVoiceNoteRequest): Promise<boolean> {
    const adapter = await this.ensureAdapter(req.platformId)
    if (!adapter || !adapter.playVoiceNote) return false
    try {
      return await adapter.playVoiceNote(req.chatId, req.messageId, req.text)
    } catch (err) {
      this.log.warn(`play voice note on ${req.platformId} failed`, err)
      return false
    }
  }

  getClipboardImage(): ClipboardImage | null {
    return this.clipboardWatcher.getCurrentImage()
  }

  /**
   * Open the OS file chooser and read the chosen file for attachment.
   *
   * The popup window is passed as the dialog's parent so the chooser is modal to
   * the window it was opened from, rather than appearing behind it. The popup no
   * longer dismisses itself on blur, so losing activation to the chooser no
   * longer threatens the draft and the selection the way it once did.
   */
  pickMedia(): Promise<PickMediaResponse> {
    return pickMedia(this.popup.browserWindow)
  }

  /**
   * Send one picked file to every chosen target.
   *
   * Sequential for the same reason the other fan-outs are: the on-screen views
   * are shared resources and one target at a time is what keeps each send's
   * composer, preview and submit from interleaving with the next.
   */
  async sendMedia(req: SendMediaRequest): Promise<SendResult[]> {
    const { media } = req
    if (!media?.dataUrl) {
      return req.targets.map((target) => ({ target, ok: false, error: 'No file to send' }))
    }
    const results: SendResult[] = []
    this.activeSends++
    try {
      for (const target of req.targets) {
        results.push(await this.sendMediaToOne(target, media))
      }
    } finally {
      this.activeSends--
    }
    return results
  }

  private async sendMediaToOne(target: SendTarget, media: OutgoingMedia): Promise<SendResult> {
    const adapter = await this.ensureAdapter(target.platformId)
    if (!adapter) return { target, ok: false, error: 'Platform not connected' }
    if (!adapter.sendMedia) {
      return {
        target,
        ok: false,
        error: `${adapter.meta.displayName} cannot receive attachments yet`
      }
    }
    try {
      await adapter.sendMedia(target.chatId, media)
      this.history.record(target.platformId, target.name, media.kind === 'image' ? 'image' : media.kind === 'video' ? 'video' : 'file')
      this.config.setContactPreference(identityKey(target.name), target.platformId)
      return { target, ok: true }
    } catch (err) {
      this.log.warn(`media send to ${target.platformId} failed`, err)
      return { target, ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  }

  // --- platform lifecycle --------------------------------------------------

  platformMeta(): PlatformMeta[] {
    return PLATFORM_META_LIST
  }

  platformStatuses(): PlatformRuntimeStatus[] {
    const cfg = this.config.get()
    return PLATFORM_IDS.map((id) => {
      const status = this.statuses.get(id)!
      return { ...status, enabled: cfg.platforms[id].enabled }
    })
  }

  async connectPlatform(id: PlatformId): Promise<void> {
    this.config.setPlatformEnabled(id, true)
    this.updateStatus(id, { connection: 'connecting', enabled: true })
    await this.ensureAdapter(id)
    this.tray.refreshMenu(this.config.get())
  }

  /**
   * Reveal a platform's own web view so the user can complete first-time login /
   * scan its QR code. Enables it first if needed — you can't log into a disabled
   * platform — then brings its (already background-loaded) session on-screen.
   */
  async showPlatform(id: PlatformId): Promise<void> {
    if (!this.config.get().platforms[id].enabled) {
      await this.connectPlatform(id)
    } else {
      await this.ensureAdapter(id)
    }
    this.viewHost.reveal(id)
  }

  async clearPlatformSession(id: PlatformId): Promise<void> {
    const meta = PLATFORM_META[id]
    this.teardownAdapter(id)
    this.forgetPlatformContacts(id)
    const partition = session.fromPartition(meta.sessionPartition)
    await partition.clearStorageData()
    this.log.info(`Cleared session data for ${id}`)

    if (this.config.get().platforms[id].enabled) {
      this.updateStatus(id, { connection: 'connecting', message: 'Reconnecting...' })
      await this.ensureAdapter(id)
    }
  }

  async disconnectPlatform(id: PlatformId): Promise<void> {
    this.config.setPlatformEnabled(id, false)
    this.teardownAdapter(id)
    this.forgetPlatformContacts(id)
    this.updateStatus(id, { connection: 'disconnected', enabled: false, message: undefined })
    this.tray.refreshMenu(this.config.get())
  }

  async reconnectPlatform(id: PlatformId): Promise<void> {
    this.teardownAdapter(id)
    this.updateStatus(id, { connection: 'connecting' })
    await this.ensureAdapter(id)
  }

  // --- config & history ----------------------------------------------------

  getConfig(): AppConfig {
    return this.config.get()
  }

  setConfig(patch: Partial<AppConfig>): AppConfig {
    const prev = this.config.get()
    const next = this.config.update(patch)
    this.applyConfigDiff(prev, next)
    this.send(Events.ConfigChanged, next, this.allTargets())
    return next
  }

  getSendHistory(): SendHistoryEntry[] {
    return this.history.list()
  }

  clearSendHistory(): void {
    this.history.clear()
  }

  // --- window control ------------------------------------------------------

  closePopup(): void {
    this.hidePopup()
  }

  resizePopup(width: number, height: number): void {
    this.popup.resizeToContent(width, height)
  }

  movePopup(dx: number, dy: number): { x: number; y: number } {
    return this.popup.moveBy(dx, dy)
  }

  openSettings(): void {
    this.settings.open()
  }

  /** Public entry used by second-instance launch and macOS dock activation. */
  openPopup(anchor?: Anchor, force = false): void {
    this.showPopup(anchor, force)
  }

  /** Bring popup on screen and switch immediately to AI Workspace tab with specified provider. */
  openPopupWithAi(providerId: string = 'chatgpt'): void {
    this.popup.forceShowAndFocus()
    this.send(Events.AiOpenWorkspace as any, { providerId } as any, this.popupTargets())
  }

  resolvedTheme(): ResolvedTheme {
    return this.theme.resolved()
  }

  // --- mascot --------------------------------------------------------------

  mascotClicked(): void {
    // The mascot is a giant "open" button: surface the popup near it.
    this.showPopup(this.mascot.getCenter() ?? undefined)
  }

  mascotSetIgnoreMouse(ignore: boolean): void {
    this.mascot.setIgnoreMouse(ignore)
  }

  mascotMove(dx: number, dy: number): { x: number; y: number } {
    return this.mascot.moveBy(dx, dy)
  }

  mascotSavePosition(): void {
    this.mascot.saveCurrentPosition()
  }

  // --- popup show/hide -----------------------------------------------------

  private togglePopup(anchor?: Anchor): void {
    if (this.popup.isVisible()) this.hidePopup()
    else this.showPopup(anchor)
  }

  private showPopup(anchor?: Anchor, force = false): void {
    // Focus mode is a deliberate do-not-disturb: suppress the popup entirely.
    if (this.config.get().focusMode) {
      this.log.info('popup suppressed (focus mode)')
      return
    }
    this.clipboardWatcher.start() // only polls while the popup is open
    if (force) {
      this.popup.forceShowAndFocus()
    } else {
      this.popup.show(anchor)
    }
    this.send(
      Events.PopupShown,
      { hasClipboardImage: this.clipboardWatcher.isArmed() },
      this.popupTargets()
    )
  }

  private hidePopup(): void {
    this.popup.hide()
    this.clipboardWatcher.stop()
  }

  // --- internal helpers ----------------------------------------------------

  private toggleFocusMode(): void {
    this.setConfig({ focusMode: !this.config.get().focusMode })
  }

  private armFromFile(filePath: string): void {
    const image = nativeImage.createFromPath(filePath)
    if (image.isEmpty()) {
      this.log.warn(`dropped file is not a readable image: ${filePath}`)
      return
    }
    clipboard.writeImage(image)
    this.showPopup()
  }

  private setLocked(locked: boolean): void {
    this.locked = locked
    if (locked) this.hidePopup()
    this.updateMascotTracking()
  }

  private updateMascotTracking(): void {
    const active = Boolean(this.config.get().mascotEnabled !== false && !this.locked)
    if (active) this.mascotTracker.start()
    else this.mascotTracker.stop()
    // Report liveness (not just window visibility) so the renderer pauses its
    // idle loops when the mascot is hidden *or* the session is locked/asleep.
    this.send(Events.MascotVisibility, { visible: active }, this.mascotTargets())
  }

  /** The accelerator actually registered: the `SYNCPAWS_SHORTCUT` override when
   *  set, otherwise the configured one. Centralised so `start()` and
   *  `applyConfigDiff()` agree on what "current shortcut" means. */
  private effectiveShortcut(configured: string): string {
    return envString('SYNCPAWS_SHORTCUT') ?? configured
  }

  private registerShortcut(accelerator: string): void {
    globalShortcut.unregisterAll()
    try {
      const ok = globalShortcut.register(accelerator, () => this.togglePopup())
      if (!ok) this.log.warn(`could not register shortcut: ${accelerator}`)
    } catch (err) {
      this.log.warn(`invalid shortcut "${accelerator}"`, err)
    }
  }

  /** Run an action against every enabled, initialised adapter, flattening results. */
  private async collectFromEnabled(
    action: (adapter: PlatformAdapter) => Promise<SearchResult[]>
  ): Promise<SearchResult[]> {
    const cfg = this.config.get()
    const enabled = PLATFORM_IDS.filter((id) => cfg.platforms[id].enabled)
    const adapters = await Promise.all(enabled.map((id) => this.ensureAdapter(id)))
    const settled = await Promise.all(
      adapters.map(async (adapter) => {
        if (!adapter) return [] as SearchResult[]
        try {
          return await action(adapter)
        } catch (err) {
          this.log.debug('adapter action failed (contained)', err)
          return [] as SearchResult[]
        }
      })
    )
    return settled.flat()
  }

  /**
   * Lazily create + initialise an adapter (and its isolated view).
   *
   * Single-flight per platform. Startup has several callers that all want every
   * enabled adapter at once — the login warm-up, the contact-index walk, the
   * priority sweep's first tick — and without this each would pass the `existing`
   * check before any of them had stored anything, so two would build an adapter
   * for the same platform and one would be orphaned, still polling login and
   * still attached to the shared view.
   */
  private async ensureAdapter(id: PlatformId): Promise<PlatformAdapter | null> {
    const existing = this.adapters.get(id)
    if (existing) return existing
    const inFlight = this.adapterBuilds.get(id)
    if (inFlight) return inFlight
    const build = this.createAdapterFor(id).finally(() => {
      if (this.adapterBuilds.get(id) === build) this.adapterBuilds.delete(id)
    })
    this.adapterBuilds.set(id, build)
    return build
  }

  private async createAdapterFor(id: PlatformId): Promise<PlatformAdapter | null> {
    if (!this.config.get().platforms[id].enabled) return null

    const meta = PLATFORM_META[id]
    const adapter = createAdapter(id)
    this.adapters.set(id, adapter)
    try {
      const surface = this.viewHost.ensureView(meta)
      await adapter.initialize(surface, this.contextFor(id))
    } catch (err) {
      this.log.warn(`failed to initialise ${id}`, err)
      if (this.adapters.get(id) === adapter) this.adapters.delete(id)
      this.updateStatus(id, { connection: 'disconnected', message: 'Could not connect' })
      return null
    }
    // A teardown (disconnect / reconnect / session clear) can land while
    // `initialize` is awaiting, which removes this adapter from the map. Its view
    // is already gone, so handing it to the caller — or leaving it in the map for
    // the next caller to reuse — would be a live object driving a dead view.
    if (this.adapters.get(id) !== adapter) {
      adapter.dispose()
      return null
    }
    return adapter
  }

  private teardownAdapter(id: PlatformId): void {
    const adapter = this.adapters.get(id)
    if (adapter) {
      adapter.dispose()
      this.adapters.delete(id)
    }
    this.viewHost.destroyView(id)
  }

  private contextFor(id: PlatformId): AdapterContext {
    return {
      logger,
      onStatusChange: (connection, message) =>
        this.updateStatus(id, {
          connection,
          message,
          lastActiveAt: connection === 'connected' ? Date.now() : undefined
        })
    }
  }

  private updateStatus(id: PlatformId, patch: Partial<PlatformRuntimeStatus>): void {
    const current = this.statuses.get(id) ?? {
      id,
      connection: 'disconnected' as const,
      enabled: this.config.get().platforms[id].enabled
    }
    const next: PlatformRuntimeStatus = { ...current, ...patch, id }
    this.statuses.set(id, next)
    this.send(Events.PlatformStatus, this.platformStatuses(), this.statusTargets())
  }

  private applyConfigDiff(prev: AppConfig, next: AppConfig): void {
    if (prev.theme !== next.theme) this.theme.apply(next.theme)
    // Compare *effective* shortcuts: when SYNCPAWS_SHORTCUT pins the accelerator,
    // both sides equal the override, so a config-only change causes no churn.
    const prevShortcut = this.effectiveShortcut(prev.shortcut)
    const nextShortcut = this.effectiveShortcut(next.shortcut)
    if (prevShortcut !== nextShortcut) this.registerShortcut(nextShortcut)
    if (prev.launchOnStartup !== next.launchOnStartup) applyLaunchOnStartup(next.launchOnStartup)

    if (prev.mascotEnabled !== next.mascotEnabled) {
      if (next.mascotEnabled !== false) this.mascot.show()
      else this.mascot.hide()
      this.updateMascotTracking()
    }

    for (const id of PLATFORM_IDS) {
      const was = prev.platforms[id].enabled
      const now = next.platforms[id].enabled
      if (was === now) continue
      if (now) void this.ensureAdapter(id)
      else {
        this.teardownAdapter(id)
        // Turning a platform off is a statement about which contacts the popup
        // should be offering — its rows go with it.
        this.forgetPlatformContacts(id)
      }
      this.updateStatus(id, { enabled: now, connection: now ? 'connecting' : 'disconnected' })
    }

    this.tray.refreshMenu(next)
  }

  /**
   * Register the AI half of the IPC contract.
   *
   * Called by {@link initAiSubsystem} once the fields it closes over are real —
   * the deps below are captured by value at registration, so calling this any
   * earlier would freeze `undefined` into every handler. The non-AI channels are
   * registered separately, from `registerIpcHandlers`.
   */
  initAiIpc(): void {
    registerAiIpc({
      store: this.conversationStore,
      credentials: this.credentialManager,
      context: this.contextManager,
      registry: this.providerRegistry,
      host: this.aiSessionHost,
      authBridge: this.aiAuthBridge,
      updates: this.integrationManager,
      broadcast: (channel, payload) => this.send(channel as any, payload as any, this.statusTargets())
    })
  }

  // --- event fan-out -------------------------------------------------------

  private send<C extends EventChannel>(
    channel: C,
    payload: EventPayload<C>,
    targets: Array<WebContents | null>
  ): void {
    for (const wc of targets) {
      if (wc && !wc.isDestroyed()) wc.send(channel, payload)
    }
  }

  private popupTargets(): Array<WebContents | null> {
    return [this.popup.webContents]
  }

  private mascotTargets(): Array<WebContents | null> {
    return [this.mascot.webContents]
  }

  private statusTargets(): Array<WebContents | null> {
    return [this.popup.webContents, this.settings.webContents]
  }

  private allTargets(): Array<WebContents | null> {
    return [this.popup.webContents, this.settings.webContents, this.mascot.webContents]
  }
}
