/**
 * AIProvidersSection — Settings UI for Multi-AI Web Sessions and Shared Memory.
 *
 * Implements Sections 15, 21, and 24 of web-sessions-ai.md:
 *  1. Web-Session Provider Manager: Connect, sign-in via native browser view, session status,
 *     clear session data, integration update detection and install.
 *  2. Shared Memory Manager: Inspect retained knowledge, wipe conversation/global memory.
 *  3. Optional API Keys: Developer fallback for pay-per-token API users.
 */
import { useEffect, useState, useCallback } from 'react'
import type {
  AiProviderStatus,
  ConversationMemory,
  IntegrationStatus
} from '@shared/types'
import {
  MEMORY_CATEGORY_LABELS,
  MEMORY_CATEGORIES,
  isWebSessionProviderId
} from '@shared/types'
import { Section } from './controls'
import {
  SpinnerIcon,
  CheckIcon,
  CloseIcon,
  AlertIcon,
  OpenIcon,
  SettingsIcon,
  ChevronDownIcon,
  PawIcon
} from '../shared/icons'

const WEB_SESSION_METAS: Record<
  string,
  {
    name: string
    color: string
    hint: string
    loginUrl: string
  }
> = {
  chatgpt: {
    name: 'ChatGPT',
    color: '#10a37f',
    hint: 'GPT-4o, o1, o3-mini via your local chatgpt.com session',
    loginUrl: 'https://chatgpt.com'
  },
  claude: {
    name: 'Claude',
    color: '#d97706',
    hint: 'Claude 3.7 Sonnet, Claude 3.5 Sonnet via your local claude.ai session',
    loginUrl: 'https://claude.ai'
  },
  gemini: {
    name: 'Gemini',
    color: '#1a73e8',
    hint: 'Gemini 2.0 Flash, Gemini 2.0 Pro via your local gemini.google.com session',
    loginUrl: 'https://gemini.google.com'
  }
}

const API_METAS: Record<
  string,
  {
    name: string
    color: string
    hint: string
    docsUrl: string
    placeholder: string
  }
> = {
  openai: {
    name: 'OpenAI API',
    color: '#10a37f',
    hint: 'Direct developer API transport using your personal OpenAI key',
    docsUrl: 'https://platform.openai.com/api-keys',
    placeholder: 'sk-proj-...'
  },
  anthropic: {
    name: 'Anthropic API',
    color: '#d97706',
    hint: 'Direct developer API transport using your personal Anthropic key',
    docsUrl: 'https://console.anthropic.com/settings/keys',
    placeholder: 'sk-ant-...'
  },
  google: {
    name: 'Google AI Studio API',
    color: '#1a73e8',
    hint: 'Direct developer API transport using your Google Gemini API key',
    docsUrl: 'https://aistudio.google.com/app/apikey',
    placeholder: 'AIzaSy...'
  },
  openrouter: {
    name: 'OpenRouter API',
    color: '#8b5cf6',
    hint: 'Unified developer API router for 100+ open & commercial models',
    docsUrl: 'https://openrouter.ai/keys',
    placeholder: 'sk-or-v1-...'
  }
}

export function AIProvidersSection(): JSX.Element {
  const [providers, setProviders] = useState<AiProviderStatus[]>([])
  const [loading, setLoading] = useState(true)
  const [showApiSection, setShowApiSection] = useState(false)
  const [showMemoryModal, setShowMemoryModal] = useState(false)
  const [memoryData, setMemoryData] = useState<ConversationMemory | null>(null)
  const [memoryLoading, setMemoryLoading] = useState(false)
  const [memoryNotice, setMemoryNotice] = useState<string | null>(null)
  const [checkingUpdates, setCheckingUpdates] = useState(false)
  const [updateStatuses, setUpdateStatuses] = useState<IntegrationStatus[]>([])

  const loadProviders = useCallback(async () => {
    try {
      const list = await window.syncpaws.ai.listProviders()
      setProviders(list)
    } catch {
      // ignore
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void loadProviders()
    const unsubscribe = window.syncpaws.ai.onProvidersChanged((updated) => {
      setProviders(updated)
    })
    return unsubscribe
  }, [loadProviders])

  const handleCheckUpdates = async (): Promise<void> => {
    setCheckingUpdates(true)
    try {
      const updates = await window.syncpaws.ai.checkUpdates()
      setUpdateStatuses(updates)
      await loadProviders()
    } catch {
      // ignore
    } finally {
      setCheckingUpdates(false)
    }
  }

  const handleInspectMemory = async (): Promise<void> => {
    setShowMemoryModal(true)
    setMemoryLoading(true)
    setMemoryNotice(null)
    try {
      // Fetch memory from the most recent conversation if any
      const convs = await window.syncpaws.ai.listConversations()
      if (convs.length > 0) {
        const mem = await window.syncpaws.ai.getMemory(convs[0].id)
        setMemoryData(mem)
      } else {
        setMemoryData(null)
      }
    } catch {
      setMemoryData(null)
    } finally {
      setMemoryLoading(false)
    }
  }

  const handleClearAllMemory = async (): Promise<void> => {
    if (!window.confirm('Clear all learned SyncPaws memory facts across all conversations? Your chat conversations and messages will remain intact.')) {
      return
    }
    try {
      await window.syncpaws.ai.clearAllMemory()
      setMemoryData(null)
      setMemoryNotice('All shared memory successfully cleared.')
    } catch (err: any) {
      setMemoryNotice(`Failed to clear memory: ${err?.message || String(err)}`)
    }
  }

  const webSessionProviders = providers.filter((p) => isWebSessionProviderId(p.providerId))
  const apiProviders = providers.filter((p) => !isWebSessionProviderId(p.providerId))

  return (
    <div className="space-y-6">
      {/* 1. Primary: Local Web Sessions */}
      <Section
        title="AI Web Sessions (Local & Account-Free)"
        description="SyncPaws communicates with AI models using your own authenticated local browser sessions. No API keys or centralized servers required. Sessions stay strictly on your computer."
      >
        <div className="py-2 flex items-center justify-between">
          <span className="text-fine text-fg-muted font-medium">Provider Integration Versioning</span>
          <button
            type="button"
            onClick={handleCheckUpdates}
            disabled={checkingUpdates}
            className="flex items-center gap-1.5 text-fine text-accent hover:text-accent-hover transition-colors font-medium px-2 py-1 rounded bg-surface-2 hover:bg-surface-3 disabled:opacity-50"
          >
            {checkingUpdates ? <SpinnerIcon size={14} /> : <SettingsIcon size={14} />}
            <span>Check for Adapter Updates</span>
          </button>
        </div>

        {updateStatuses.length > 0 && (
          <div className="mb-2 p-2 rounded-lg bg-surface-2 text-micro text-fg-muted flex items-center justify-between border border-line/60">
            <span>
              {updateStatuses.some((u) => Boolean(u.availableVersion && u.availableVersion !== u.version))
                ? `Update available for: ${updateStatuses.filter((u) => Boolean(u.availableVersion && u.availableVersion !== u.version)).map((u) => `${u.providerId} (${u.availableVersion})`).join(', ')}`
                : 'All provider integration adapters are up to date.'}
            </span>
          </div>
        )}

        {loading && providers.length === 0 ? (
          <div className="flex items-center justify-center gap-xs py-lg text-fg-subtle">
            <SpinnerIcon size={16} />
            <span className="text-fine">Discovering AI provider sessions…</span>
          </div>
        ) : (
          webSessionProviders.map((p) => (
            <WebSessionCard key={p.providerId} provider={p} onRefresh={loadProviders} />
          ))
        )}
      </Section>

      {/* 2. Shared SyncPaws Memory Management */}
      <Section
        title="Shared Conversation Memory"
        description="SyncPaws maintains one shared memory across all AI providers. When you switch between ChatGPT, Claude, and Gemini mid-thread, decisions and context are carried over automatically."
      >
        <div className="py-3 flex items-center justify-between gap-4">
          <div>
            <div className="text-caption font-semibold text-fg">Continuous Context Engine</div>
            <div className="text-fine text-fg-muted mt-0.5">
              Inspect user facts, project context, and durable decisions retained on this PC.
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={handleInspectMemory}
              className="px-3 py-1.5 rounded-lg bg-surface-2 hover:bg-surface-3 text-fine font-medium text-fg border border-line/60 transition-colors shadow-2xs"
            >
              Inspect Memory
            </button>
            <button
              type="button"
              onClick={handleClearAllMemory}
              className="px-3 py-1.5 rounded-lg bg-red-500/10 hover:bg-red-500/20 text-fine font-medium text-red-500 transition-colors border border-red-500/20 shadow-2xs"
            >
              Clear All Memory
            </button>
          </div>
        </div>
      </Section>

      {/* 3. Optional Developer API Key Transports (Collapsible) */}
      <Section
        title="Developer API Key Transports (Optional Fallback)"
        description="SyncPaws does not require API keys. If you already have personal developer keys (pay-per-token) for OpenAI, Anthropic, Google AI, or OpenRouter, you can optionally configure them as fallback adapters."
      >
        <div className="py-2">
          <button
            type="button"
            onClick={() => setShowApiSection(!showApiSection)}
            className="flex w-full items-center justify-between text-fine font-medium text-fg-muted hover:text-fg transition-colors"
          >
            <span>{showApiSection ? 'Hide Developer API Keys' : 'Show Developer API Keys (4 Available)'}</span>
            <ChevronDownIcon
              size={14}
              className={`transform transition-transform ${showApiSection ? 'rotate-180' : ''}`}
            />
          </button>
        </div>

        {showApiSection &&
          apiProviders.map((p) => (
            <ApiProviderCard key={p.providerId} provider={p} onRefresh={loadProviders} />
          ))}
      </Section>

      {/* Memory Inspection Modal */}
      {showMemoryModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-xs animate-fade-in">
          <div className="w-full max-w-lg rounded-2xl bg-surface border border-line/80 shadow-popup p-5 space-y-4 max-h-[85vh] flex flex-col">
            <div className="flex items-center justify-between border-b border-line/60 pb-3">
              <div className="flex items-center gap-2">
                <PawIcon size={18} className="text-accent" />
                <h3 className="text-body font-semibold text-fg">Retained SyncPaws Memory</h3>
              </div>
              <button
                type="button"
                onClick={() => setShowMemoryModal(false)}
                className="rounded p-1 text-fg-subtle hover:text-fg hover:bg-surface-2 transition-colors"
              >
                <CloseIcon size={16} />
              </button>
            </div>

            {memoryNotice && (
              <div className="rounded-lg bg-emerald-500/10 border border-emerald-500/20 p-2.5 text-fine text-emerald-500">
                {memoryNotice}
              </div>
            )}

            <div className="sp-scroll overflow-y-auto flex-1 space-y-3 pr-1">
              {memoryLoading ? (
                <div className="flex items-center justify-center gap-2 py-8 text-fine text-fg-subtle">
                  <SpinnerIcon size={16} />
                  <span>Loading memory state…</span>
                </div>
              ) : !memoryData ? (
                <div className="py-8 text-center text-fine text-fg-muted">
                  No active conversation memory recorded yet. Memory is continuously accumulated as you converse with AI models.
                </div>
              ) : (
                MEMORY_CATEGORIES.map((cat) => {
                  const entries = memoryData[cat] ?? []
                  return (
                    <div key={cat} className="rounded-xl bg-surface-2 p-3 border border-line/40">
                      <div className="flex items-center justify-between mb-1.5">
                        <span className="text-caption font-semibold text-fg">
                          {MEMORY_CATEGORY_LABELS[cat]}
                        </span>
                        <span className="text-micro font-medium text-fg-subtle">
                          {entries.length} items
                        </span>
                      </div>
                      {entries.length === 0 ? (
                        <p className="text-fine text-fg-subtle italic">No entries</p>
                      ) : (
                        <ul className="space-y-1 text-fine text-fg-muted list-disc list-inside">
                          {entries.map((e) => (
                            <li key={e.id} className="leading-snug">
                              {e.text}
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                  )
                })
              )}
            </div>

            <div className="flex justify-end pt-2 border-t border-line/60">
              <button
                type="button"
                onClick={() => setShowMemoryModal(false)}
                className="px-4 py-1.5 rounded-lg bg-surface-3 hover:bg-surface-4 text-fine font-semibold text-fg transition-colors"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

function WebSessionCard({
  provider,
  onRefresh
}: {
  provider: AiProviderStatus
  onRefresh: () => Promise<void>
}): JSX.Element {
  const meta = WEB_SESSION_METAS[provider.providerId] ?? {
    name: provider.displayName,
    color: '#10a37f',
    hint: 'Web Session',
    loginUrl: ''
  }

  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [updating, setUpdating] = useState(false)
  const [showTokenInput, setShowTokenInput] = useState(false)
  const [sessionInput, setSessionInput] = useState('')
  const [successNotice, setSuccessNotice] = useState<string | null>(null)

  const handleConnectWithToken = async (e?: React.FormEvent): Promise<void> => {
    e?.preventDefault()
    const val = sessionInput.trim()
    if (!val) return
    setError(null)
    setBusy(true)
    setSuccessNotice(null)
    try {
      const isCookie = val.includes('=')
      const res = await window.syncpaws.ai.connectProvider({
        providerId: provider.providerId,
        sessionToken: isCookie ? undefined : val,
        cookieString: isCookie ? val : undefined,
        interactive: false
      })
      if (!res.ok && res.error) {
        setError(res.error)
      } else {
        setSuccessNotice(`Connected to ${meta.name} successfully! AI Workspace ready.`)
        setSessionInput('')
        setShowTokenInput(false)
        await onRefresh()
      }
    } catch (err: any) {
      setError(err?.message || String(err))
    } finally {
      setBusy(false)
    }
  }

  const handleSignIn = async (external = true): Promise<void> => {
    setError(null)
    setBusy(true)
    try {
      await window.syncpaws.ai.revealLogin(provider.providerId, { externalBrowser: external })
    } catch (err: any) {
      setError(err?.message || String(err))
    } finally {
      setBusy(false)
    }
  }

  const handleVerify = async (): Promise<void> => {
    setError(null)
    setBusy(true)
    try {
      const res = await window.syncpaws.ai.connectProvider({
        providerId: provider.providerId,
        interactive: false
      })
      if (!res.ok && res.error) {
        setError(res.error)
      }
      await onRefresh()
    } catch (err: any) {
      setError(err?.message || String(err))
    } finally {
      setBusy(false)
    }
  }

  const handleClearSession = async (): Promise<void> => {
    if (!window.confirm(`Are you sure you want to remove all local session cookies and partition data for ${meta.name}? You will need to sign in again.`)) {
      return
    }
    setBusy(true)
    try {
      await window.syncpaws.ai.clearSessionData(provider.providerId)
      await onRefresh()
    } catch {
      // ignore
    } finally {
      setBusy(false)
    }
  }

  const handleSignOut = async (): Promise<void> => {
    if (!window.confirm(`Sign out of ${meta.name}? This will clear your stored session cookies so you can log into another account or disconnect.`)) {
      return
    }
    setBusy(true)
    try {
      try {
        await window.syncpaws.ai.disconnectProvider(provider.providerId)
      } catch {}
      await window.syncpaws.ai.clearSessionData(provider.providerId)
      await onRefresh()
      setSuccessNotice(`Signed out of ${meta.name}. You can now sign in with a different account.`)
    } catch {
      // ignore
    } finally {
      setBusy(false)
    }
  }

  const handleUpdate = async (): Promise<void> => {
    setUpdating(true)
    try {
      await window.syncpaws.ai.applyUpdate(provider.providerId)
      await onRefresh()
    } catch {
      // ignore
    } finally {
      setUpdating(false)
    }
  }

  const isConnected = provider.state === 'connected'
  const isExpired = provider.state === 'expired'

  return (
    <div className="py-4 space-y-3">
      <div className="flex items-start justify-between gap-4">
        <div className="flex items-start gap-3 min-w-0">
          <div
            className="h-9 w-9 rounded-xl flex items-center justify-center shrink-0 shadow-2xs font-bold text-white text-caption"
            style={{ backgroundColor: meta.color }}
          >
            {meta.name[0]}
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <span className="font-semibold text-body text-fg">{meta.name}</span>
              <span className="text-micro font-medium px-2 py-0.5 rounded-full bg-surface-2 text-fg-subtle border border-line/60">
                Local Web Session
              </span>
              {provider.updateAvailable && (
                <span className="text-micro font-medium px-2 py-0.5 rounded-full bg-accent/10 text-accent border border-accent/20">
                  Update available
                </span>
              )}
            </div>
            <p className="text-fine text-fg-muted mt-0.5 leading-snug">{meta.hint}</p>
          </div>
        </div>

        {/* Status Dot & State Badge */}
        <div className="flex items-center gap-1.5 shrink-0">
          <span
            className={`h-2.5 w-2.5 rounded-full shrink-0 ${
              isConnected
                ? 'bg-emerald-500 ring-4 ring-emerald-500/20'
                : isExpired
                ? 'bg-amber-500 ring-4 ring-amber-500/20'
                : 'bg-fg-subtle/40'
            }`}
          />
          <span
            className={`text-fine font-medium ${
              isConnected
                ? 'text-emerald-500'
                : isExpired
                ? 'text-amber-500'
                : 'text-fg-subtle'
            }`}
          >
            {isConnected
              ? 'Session Active'
              : isExpired
              ? 'Session Expired'
              : 'Not Connected'}
          </span>
        </div>
      </div>

      {/* Error Banner */}
      {error && (
        <div className="flex items-center gap-2 rounded-lg bg-red-500/10 border border-red-500/20 p-2 text-fine text-red-500">
          <AlertIcon size={14} className="shrink-0" />
          <span className="flex-1 truncate">{error}</span>
          <button type="button" onClick={() => setError(null)} className="shrink-0 text-red-400 hover:text-red-500">
            <CloseIcon size={14} />
          </button>
        </div>
      )}

      {/* Success Notice */}
      {successNotice && (
        <div className="flex items-center gap-2 rounded-lg bg-emerald-500/10 border border-emerald-500/20 p-2.5 text-fine text-emerald-500">
          <CheckIcon size={14} className="shrink-0" />
          <span className="flex-1">{successNotice}</span>
          <button type="button" onClick={() => setSuccessNotice(null)} className="shrink-0 text-emerald-400 hover:text-emerald-500">
            <CloseIcon size={14} />
          </button>
        </div>
      )}

      {/* Inline Session Token Input Box */}
      {showTokenInput && (
        <form onSubmit={handleConnectWithToken} className="p-3 rounded-xl bg-surface-2 border border-line/80 space-y-2.5 animate-fade-in">
          <div className="flex items-center justify-between">
            <span className="text-micro font-semibold uppercase tracking-wider text-fg-muted">
              Connect {meta.name} via Session ID / Cookie / Token
            </span>
            <button
              type="button"
              onClick={() => setShowTokenInput(false)}
              className="text-fg-subtle hover:text-fg p-0.5"
            >
              <CloseIcon size={14} />
            </button>
          </div>
          <div className="flex gap-2">
            <input
              type="password"
              value={sessionInput}
              onChange={(e) => setSessionInput(e.target.value)}
              placeholder={`Paste ${meta.name} session token, cookie string, or session ID…`}
              className="flex-1 rounded-lg bg-surface px-3 py-2 text-fine text-fg placeholder:text-fg-subtle border border-line/60 focus:outline-none focus:border-accent"
              autoFocus
            />
            <button
              type="submit"
              disabled={!sessionInput.trim() || busy}
              className="px-4 py-2 rounded-lg bg-accent hover:bg-accent-hover text-white text-fine font-semibold transition-colors disabled:opacity-40 shrink-0"
            >
              {busy ? <SpinnerIcon size={14} /> : 'Connect'}
            </button>
          </div>
          <p className="text-micro text-fg-subtle">
            Paste your session token or cookies from {meta.name}. It stays strictly local to your machine.
          </p>
        </form>
      )}

      {/* Actions and Controls */}
      <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
        <div className="flex items-center gap-2">
          {!isConnected ? (
            <>
              <button
                type="button"
                onClick={() => handleSignIn()}
                disabled={busy}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-accent text-white hover:bg-accent-hover text-fine font-semibold transition-colors shadow-2xs disabled:opacity-50"
              >
                {busy ? <SpinnerIcon size={14} /> : <OpenIcon size={14} />}
                <span>{isExpired ? 'Reconnect Session' : 'Sign in'}</span>
              </button>
              <button
                type="button"
                onClick={() => setShowTokenInput(!showTokenInput)}
                className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-surface-2 hover:bg-surface-3 text-fine font-medium text-fg-muted hover:text-fg transition-colors border border-line/60"
              >
                <span>Paste Token</span>
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                onClick={() => {
                  void window.syncpaws.openAiWorkspace(provider.providerId)
                }}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-600 text-white hover:bg-emerald-500 text-fine font-semibold transition-colors shadow-2xs"
              >
                <span>🐾 Open AI Workspace</span>
              </button>
              <button
                type="button"
                onClick={() => handleSignIn()}
                disabled={busy}
                title="Manage session in SyncPaws"
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-surface-2 hover:bg-surface-3 text-fine font-medium text-fg transition-colors border border-line/60"
              >
                <OpenIcon size={14} />
                <span>Manage Session</span>
              </button>
            </>
          )}

          <button
            type="button"
            onClick={handleVerify}
            disabled={busy}
            className="px-2.5 py-1.5 rounded-lg bg-surface-2 hover:bg-surface-3 text-fine font-medium text-fg-muted hover:text-fg transition-colors border border-line/60 disabled:opacity-50"
          >
            Check Status
          </button>

          {provider.updateAvailable && (
            <button
              type="button"
              onClick={handleUpdate}
              disabled={updating}
              className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-accent/10 hover:bg-accent/20 text-fine font-semibold text-accent transition-colors border border-accent/20"
            >
              {updating ? <SpinnerIcon size={14} /> : <CheckIcon size={14} />}
              <span>Update Adapter</span>
            </button>
          )}
        </div>

        <div className="flex items-center gap-2">
          {isConnected ? (
            <button
              type="button"
              onClick={handleSignOut}
              disabled={busy}
              className="text-fine font-medium text-red-500/90 hover:text-red-500 hover:bg-red-500/10 transition-colors px-2.5 py-1 rounded-lg"
              title={`Sign out of ${meta.name} to switch accounts or reset your session`}
            >
              Sign Out / Switch Account
            </button>
          ) : (
            <button
              type="button"
              onClick={handleClearSession}
              disabled={busy}
              className="text-fine font-medium text-fg-subtle hover:text-fg transition-colors px-2 py-1"
            >
              Clear Session Cache
            </button>
          )}
        </div>
      </div>

      {/* The escape hatch. "Sign in" opens the system browser because that is the
          only route Google will accept — an embedded browser attempting OAuth is
          refused no matter what user agent it presents. But the system browser
          route needs the SyncPaws Companion extension loaded, and without it the
          sign-in page has no way to hand the session back, so a user who cannot
          or will not install it would otherwise be left with a button that only
          ever fails. Offering the in-app window here means that case degrades to
          "you may have to sign in again" rather than "you cannot sign in". */}
      {!isConnected && (
        <button
          type="button"
          onClick={() => handleSignIn(false)}
          disabled={busy}
          className="text-micro font-medium text-fg-subtle hover:text-fg transition-colors underline decoration-dotted underline-offset-2 disabled:opacity-50"
        >
          Companion extension not installed? Sign in inside SyncPaws instead
        </button>
      )}
    </div>
  )
}

function ApiProviderCard({
  provider,
  onRefresh
}: {
  provider: AiProviderStatus
  onRefresh: () => Promise<void>
}): JSX.Element {
  const meta = API_METAS[provider.providerId] ?? {
    name: provider.displayName,
    color: '#6366f1',
    hint: 'Developer API',
    docsUrl: '',
    placeholder: 'API Key...'
  }

  const [expanded, setExpanded] = useState(false)
  const [keyInput, setKeyInput] = useState('')
  const [validating, setValidating] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [showKey, setShowKey] = useState(false)

  const handleConnect = async (e?: React.FormEvent): Promise<void> => {
    e?.preventDefault()
    const trimmed = keyInput.trim()
    if (!trimmed) return

    setValidating(true)
    setError(null)
    try {
      const res = await window.syncpaws.ai.connectProvider({
        providerId: provider.providerId,
        apiKey: trimmed
      })
      if (!res.ok) {
        setError(res.error || 'Failed to validate API key.')
      } else {
        setKeyInput('')
        setExpanded(false)
        await onRefresh()
      }
    } catch (err: any) {
      setError(err?.message || String(err))
    } finally {
      setValidating(false)
    }
  }

  const handleDisconnect = async (): Promise<void> => {
    setValidating(true)
    try {
      await window.syncpaws.ai.disconnectProvider(provider.providerId)
      await onRefresh()
    } catch {
      // ignore
    } finally {
      setValidating(false)
    }
  }

  return (
    <div className="py-3 space-y-2">
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2.5 min-w-0">
          <span
            className="h-2.5 w-2.5 rounded-full shrink-0"
            style={{ backgroundColor: meta.color }}
          />
          <div className="min-w-0">
            <span className="font-semibold text-caption text-fg">{meta.name}</span>
            <p className="text-micro text-fg-subtle truncate">{meta.hint}</p>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {provider.connected ? (
            <div className="flex items-center gap-2">
              <span className="text-micro font-medium text-emerald-500 bg-emerald-500/10 px-2 py-0.5 rounded border border-emerald-500/20">
                Key Stored
              </span>
              <button
                type="button"
                onClick={handleDisconnect}
                disabled={validating}
                className="text-micro font-medium text-red-500 hover:text-red-600 transition-colors"
              >
                Remove
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => setExpanded(!expanded)}
              className="text-micro font-medium text-accent hover:text-accent-hover transition-colors"
            >
              {expanded ? 'Cancel' : '+ Add Key'}
            </button>
          )}
        </div>
      </div>

      {expanded && (
        <form onSubmit={handleConnect} className="mt-2 space-y-2 rounded-lg bg-surface-2 p-3 border border-line/60">
          <div className="flex gap-2">
            <input
              type={showKey ? 'text' : 'password'}
              value={keyInput}
              onChange={(e) => setKeyInput(e.target.value)}
              placeholder={meta.placeholder}
              className="flex-1 rounded-md bg-surface px-3 py-1 text-fine text-fg placeholder:text-fg-subtle border border-line/60 focus:outline-hidden focus:ring-1 focus:ring-accent"
            />
            <button
              type="button"
              onClick={() => setShowKey(!showKey)}
              className="px-2 text-micro text-fg-subtle hover:text-fg"
            >
              {showKey ? 'Hide' : 'Show'}
            </button>
            <button
              type="submit"
              disabled={validating || !keyInput.trim()}
              className="px-3 py-1 rounded-md bg-accent text-white text-fine font-semibold hover:bg-accent-hover disabled:opacity-50 transition-colors"
            >
              {validating ? <SpinnerIcon size={14} /> : 'Save'}
            </button>
          </div>
          {error && <div className="text-micro text-red-500">{error}</div>}
        </form>
      )}
    </div>
  )
}
