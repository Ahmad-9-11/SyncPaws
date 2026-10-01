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
import { rankSearchResults, mergeContacts, identityKey } from '@shared/ranking'
import { Events, type EventChannel, type EventPayload } from '@shared/ipc-channels'
import type { OpenChatRequest, SendClipboardRequest, SendTextRequest, SendVoiceNoteRequest, PlayVoiceNoteRequest } from '@shared/ipc-channels'
import { logger } from './logger'
import { envString } from './env'
import { ConfigStore } from './store/config-store'
import { SendHistory } from './services/send-history'
import { AvatarCache } from './services/avatar-cache'
import { ThemeService } from './services/theme'
import { ClipboardWatcher } from './services/clipboard-watcher'
import { MascotCursorTracker } from './services/mascot-cursor'
import { applyLaunchOnStartup } from './services/startup'
import { runSelfTest } from './services/self-test'
import { ViewHost } from './views/view-host'
import { createAdapter } from './platforms/registry'
import type { AdapterContext, PlatformAdapter } from './platforms/base-platform'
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

export class AppController {
  private readonly log = logger.scoped('controller')
  private readonly config = new ConfigStore()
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
  private readonly statuses = new Map<PlatformId, PlatformRuntimeStatus>()
  private locked = false

  constructor() {
    this.popup = new PopupWindow(() => this.hidePopup())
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

  /** Bring everything up. Called once, after `app.whenReady()`. */
  async start(): Promise<void> {
    this.conversationStore = await ConversationStore.create()
    this.credentialManager = new CredentialManager(this.conversationStore)
    this.aiSessionHost = new AiSessionHost(logger)

    const onConnected = async (providerId: string): Promise<void> => {
      try {
        const provider = this.providerRegistry.get(providerId)
        if (provider) {
          await provider.connect({ interactive: false })
        }
        this.conversationStore.recordProviderConnection(providerId)
        const statuses = await this.providerRegistry.getAllStatuses()
        this.send(Events.AiProvidersChanged as any, statuses as any, this.statusTargets())
        // Bring SyncPaws popup directly to front and switch to AI Workspace
        this.openPopupWithAi(providerId)
      } catch (err) {
        logger.warn(`Failed to refresh provider on connect: ${String(err)}`)
        this.openPopupWithAi(providerId)
      }
    }

    this.aiSessionHost.setOnLoginDetected(onConnected)

    this.aiAuthBridge = new AiAuthBridge({
      log: logger.scoped('ai-auth-bridge'),
      store: this.conversationStore,
      onProviderConnected: onConnected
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
    // Delay platform warmup briefly so the popup renderer and dev server load cleanly first
    setTimeout(() => {
      void this.warmEnabledPlatforms()
    }, 600)

    // A live check against the user's real sessions, when asked for. Nothing
    // runs unless SYNCPAWS_SELFTEST names at least one query.
    void runSelfTest(this)

    // Start priority contacts background notification monitor
    this.startPriorityWatcher()

    if (is.dev) {
      setTimeout(() => this.openPopup(undefined, true), 300)
    }

    this.log.info('started')
  }

  /** In-memory cache of known contacts across platforms for <5ms instant search. */
  private contactCache = new Map<string, SearchResult>()
  private recentContactsCache: SearchResult[] = []
  private isRefreshingRecents = false
  private priorityWatcherTimer: NodeJS.Timeout | null = null
  private priorityKnownStates = new Map<string, { lastSubtitle: string; wasUnread: boolean }>()
  private priorityInitialized = false

  /** Create + initialise an adapter for every enabled platform (pre-warm logins). */
  async warmEnabledPlatforms(): Promise<void> {
    const cfg = this.config.get()
    const enabledIds = PLATFORM_IDS.filter((id) => cfg.platforms[id].enabled)
    for (const id of enabledIds) {
      try {
        const adapter = await this.ensureAdapter(id)
        if (adapter) {
          try {
            const recents = await adapter.getRecentChats(20)
            for (const r of recents) this.contactCache.set(`${r.platformId}:${r.chatId}`, r)
          } catch {
            /* best-effort warmup */
          }
        }
      } catch (err) {
        this.log.warn(`Warmup failed for ${id}:`, err)
      }
      // Small pause between platforms to avoid socket/network service contention on Windows
      await new Promise((resolve) => setTimeout(resolve, 350))
    }
    // Warm up recent contacts cache immediately on startup
    void this.refreshRecentContacts(cfg.recentContactsLimit || 12)
  }

  /** Background watcher for incoming messages from priority contacts. */
  private startPriorityWatcher(): void {
    if (this.priorityWatcherTimer) return
    this.priorityWatcherTimer = setInterval(() => {
      void this.checkPriorityNotifications()
    }, 10000)
  }

  private async checkPriorityNotifications(): Promise<void> {
    const cfg = this.config.get()
    const mode = cfg.notificationMode ?? (cfg.notificationsEnabled === false ? 'off' : 'all')
    if (mode === 'off') return

    const isPriorityOnly = mode === 'priority'
    const prioritySet = new Set((cfg.priorityContacts || []).map((c) => c.toLowerCase().trim()))
    const isFirstRun = !this.priorityInitialized

    for (const id of PLATFORM_IDS) {
      if (!cfg.platforms[id].enabled) continue
      const adapter = this.adapters.get(id)
      if (!adapter) continue

      try {
        const recents = await adapter.getRecentChats(10)
        for (const r of recents) {
          this.contactCache.set(`${r.platformId}:${r.chatId}`, r)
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
  }

  dispose(): void {
    if (this.priorityWatcherTimer) {
      clearInterval(this.priorityWatcherTimer)
      this.priorityWatcherTimer = null
    }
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

  async search(query: string): Promise<SearchResult[]> {
    const cfg = this.config.get()
    const hidden = cfg.hideSensitiveContacts !== false ? cfg.hiddenContacts : []
    const trimmed = query.trim()
    if (!trimmed) return this.recentContacts(cfg.recentContactsLimit)

    // Match instantly against memory cache for immediate <2ms feedback
    const cachedList = Array.from(this.contactCache.values())
    const initialHits = cachedList.length > 0
      ? rankSearchResults(trimmed, cachedList, cfg.contactPreferences, hidden)
      : []

    // Kick off live search across enabled platform adapters with a bounded timeout
    const livePromise = this.collectFromEnabled((adapter) => adapter.search(trimmed))
    const liveResults = await Promise.race([
      livePromise,
      new Promise<SearchResult[]>((resolve) => setTimeout(() => resolve([]), 1800))
    ])

    for (const r of liveResults) {
      this.contactCache.set(`${r.platformId}:${r.chatId}`, r)
    }

    const combined = liveResults.length > 0 ? liveResults : initialHits
    const ranked = rankSearchResults(trimmed, combined, cfg.contactPreferences, hidden)
    return this.avatars.resolveResults(ranked)
  }

  async recentContacts(limit: number): Promise<SearchResult[]> {
    const cached = this.recentContactsCache
    // Concurrently trigger background refresh
    void this.refreshRecentContacts(limit)
    // If we have cached contacts, return them instantly (<1ms)
    if (cached.length > 0) {
      return cached.slice(0, Math.max(1, limit))
    }
    return this.refreshRecentContacts(limit)
  }

  private async refreshRecentContacts(limit: number): Promise<SearchResult[]> {
    if (this.isRefreshingRecents && this.recentContactsCache.length > 0) {
      return this.recentContactsCache
    }
    this.isRefreshingRecents = true
    try {
      const cfg = this.config.get()
      const hidden = cfg.hideSensitiveContacts !== false ? cfg.hiddenContacts : []
      const results = await this.collectFromEnabled((adapter) => adapter.getRecentChats(limit))
      for (const r of results) {
        this.contactCache.set(`${r.platformId}:${r.chatId}`, r)
      }
      // Merge the same person across platforms, then surface one representative
      // (their preferred platform) per identity, most-recent first.
      const merged = mergeContacts(results, cfg.contactPreferences, hidden)
      const representatives = merged.map((contact) => {
        const preferred = contact.reachableOn.find((r) => r.platformId === contact.preferredPlatform)
        return preferred ?? contact.reachableOn[0]
      })
      const top = representatives
        .sort((a, b) => (b.lastActivityAt ?? 0) - (a.lastActivityAt ?? 0))
        .slice(0, Math.max(1, limit))
      // Resolve avatars only on the final, sliced list — no wasted fetches.
      const resolved = await this.avatars.resolveResults(top)
      this.recentContactsCache = resolved
      return resolved
    } catch {
      return this.recentContactsCache
    } finally {
      this.isRefreshingRecents = false
    }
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
    // Read the clipboard image once, up front: the user may copy something else
    // mid-fan-out, and every target of one send should get the same picture.
    const image = this.getClipboardImage() ?? undefined
    // Sequential: the OS clipboard and the on-screen view are shared resources,
    // so fanning out in parallel would race them. One target at a time.
    // We deliberately do NOT hide the popup here — the renderer keeps focus so
    // it can show per-target success/failure, then dismisses itself on success.
    for (const target of req.targets) {
      results.push(await this.sendToOne(target, image))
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
    for (const target of req.targets) {
      results.push(await this.sendTextToOne(target, text))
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
    for (const target of req.targets) {
      results.push(await this.sendVoiceNoteToOne(target, req.dataUrl, req.duration))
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
      this.popup.show(anchor, 1500)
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

  /** Lazily create + initialise an adapter (and its isolated view). */
  private async ensureAdapter(id: PlatformId): Promise<PlatformAdapter | null> {
    const existing = this.adapters.get(id)
    if (existing) return existing
    if (!this.config.get().platforms[id].enabled) return null

    const meta = PLATFORM_META[id]
    const adapter = createAdapter(id)
    this.adapters.set(id, adapter)
    try {
      const surface = this.viewHost.ensureView(meta)
      await adapter.initialize(surface, this.contextFor(id))
    } catch (err) {
      this.log.warn(`failed to initialise ${id}`, err)
      this.adapters.delete(id)
      this.updateStatus(id, { connection: 'disconnected', message: 'Could not connect' })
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
      else this.teardownAdapter(id)
      this.updateStatus(id, { enabled: now, connection: now ? 'connecting' : 'disconnected' })
    }

    this.tray.refreshMenu(next)
  }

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
