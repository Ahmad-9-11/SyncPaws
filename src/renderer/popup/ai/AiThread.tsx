/**
 * AiThread — Scrollable message history thread view for the AI Workspace.
 *
 * Renders unbroken conversation history with model badges, live token streaming,
 * dismissible error notices, direct in-thread login CTAs, and 1-click model switching.
 */
import { useRef, useEffect, useCallback } from 'react'
import { useAiStore } from './store'
import { AiBubble } from './AiBubble'
import { AlertIcon, CloseIcon, OpenIcon } from '../../shared/icons'
import { isWebSessionProviderId, providerPresentation } from '@shared/types'

export function AiThread(): JSX.Element {
  const scrollRef = useRef<HTMLDivElement>(null)
  const activeConversation = useAiStore((s) => s.activeConversation)
  const streaming = useAiStore((s) => s.streaming)
  const clearStreaming = useAiStore((s) => s.clearStreaming)
  const loadingThread = useAiStore((s) => s.loadingThread)
  const providers = useAiStore((s) => s.providers)
  const selectedProviderId = useAiStore((s) => s.selectedProviderId)
  const selectedModelId = useAiStore((s) => s.selectedModelId)
  const setSelectedModel = useAiStore((s) => s.setSelectedModel)
  const setStreaming = useAiStore((s) => s.setStreaming)

  const messages = activeConversation?.messages ?? []

  // Auto-scroll to bottom on messages or stream update
  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight
    }
  }, [messages.length, streaming?.content, streaming?.error])

  const targetProviderId = streaming?.providerId || selectedProviderId
  const targetPresentation = providerPresentation(targetProviderId)
  const isAuthError = Boolean(
    streaming?.error &&
      (streaming.needsReconnect ||
        streaming.code === 'NOT_AUTHENTICATED' ||
        streaming.code === 'SESSION_EXPIRED' ||
        /not signed in|sign in|session expired|login|auth|reconnect/i.test(streaming.error))
  )

  const isWebSession = isWebSessionProviderId(targetProviderId)

  // Find last user message for easy retry
  const lastUserMessage = [...messages].reverse().find((m) => m.role === 'user')

  const handleSignIn = useCallback(
    async (external = false) => {
      try {
        await window.syncpaws.ai.revealLogin(targetProviderId, { externalBrowser: external })
      } catch (e) {
        console.error('Failed to open login view', e)
      }
    },
    [targetProviderId]
  )

  const handleSwitchProvider = useCallback(
    (provId: string, modelId?: string) => {
      clearStreaming()
      setSelectedModel(provId, modelId || 'current')
    },
    [clearStreaming, setSelectedModel]
  )

  const handleRetry = useCallback(async () => {
    if (!lastUserMessage || !activeConversation) return
    clearStreaming()
    const requestId = `req_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`
    setStreaming({
      requestId,
      conversationId: activeConversation.id,
      providerId: selectedProviderId,
      modelId: selectedModelId,
      content: ''
    })
    try {
      await window.syncpaws.ai.sendMessage({
        conversationId: activeConversation.id,
        providerId: selectedProviderId,
        modelId: selectedModelId,
        text: lastUserMessage.content,
        requestId
      })
    } catch (err: any) {
      useAiStore
        .getState()
        .setStreamError(
          requestId,
          err?.message || 'Failed to dispatch AI prompt.',
          undefined,
          selectedProviderId
        )
    }
  }, [
    lastUserMessage,
    activeConversation,
    clearStreaming,
    selectedProviderId,
    selectedModelId,
    setStreaming
  ])

  // Alternative providers to offer quick switch
  const alternativeProviders = providers.filter(
    (p) => p.providerId !== targetProviderId && (p.connected || isWebSessionProviderId(p.providerId))
  )

  if (loadingThread) {
    return (
      <div className="flex h-full items-center justify-center text-fine text-fg-subtle">
        <span>Loading thread…</span>
      </div>
    )
  }

  if (messages.length === 0 && !streaming) {
    return (
      <div className="flex h-full flex-col items-center justify-center p-lg text-center text-fg-muted">
        <h3 className="text-caption font-semibold text-fg mb-1">
          {activeConversation?.title || 'New Conversation'}
        </h3>
        <p className="max-w-[280px] text-fine text-fg-subtle">
          Ask anything. You can switch between OpenAI, Anthropic, Gemini, and OpenRouter mid-thread anytime without losing context.
        </p>
      </div>
    )
  }

  return (
    <div ref={scrollRef} className="sp-scroll flex-1 overflow-y-auto px-md py-sm space-y-2">
      {messages.map((msg) => (
        <AiBubble key={msg.id} message={msg} />
      ))}

      {/* Live Streaming Response Bubble (only when actively streaming without error) */}
      {streaming && !streaming.error && streaming.conversationId === activeConversation?.id && (
        <AiBubble
          message={{
            id: streaming.requestId,
            conversationId: streaming.conversationId,
            role: 'assistant',
            content: streaming.content || 'Thinking…',
            providerId: streaming.providerId,
            modelId: streaming.modelId,
            createdAt: Date.now()
          }}
          isStreaming={true}
        />
      )}

      {/* Streaming Error Notice in Thread */}
      {streaming?.error && (
        <div className="my-2.5 rounded-xl bg-red-500/10 p-3.5 text-fine text-red-500 border border-red-500/25 shadow-2xs space-y-2.5">
          <div className="flex items-start justify-between gap-2">
            <div className="flex items-center gap-2 font-semibold text-fg">
              <AlertIcon size={16} className="text-red-500 shrink-0" />
              <span>
                {isAuthError
                  ? `${targetPresentation.displayName} Session Required`
                  : 'Model Request Failed'}
              </span>
            </div>
            <button
              type="button"
              onClick={clearStreaming}
              title="Dismiss error"
              className="rounded p-1 text-fg-subtle hover:text-fg hover:bg-surface-2 transition-colors"
            >
              <CloseIcon size={14} />
            </button>
          </div>

          <p className="text-xs text-red-400 leading-relaxed break-words">{streaming.error}</p>

          {/* Action CTAs */}
          <div className="pt-1 flex flex-wrap items-center gap-2">
            {isAuthError && isWebSession && (
              <div className="flex flex-col items-center gap-1.5">
                {/*
                  The system browser leads, because it is the route that works:
                  signing in to a Google account from inside the app's own window
                  is refused by Google itself ("This browser or app may not be
                  secure"), no matter what the window claims to be. The session the
                  real browser produces is imported into the provider's persistent
                  store, so this is a one-time step rather than a per-launch one.
                */}
                <button
                  type="button"
                  onClick={() => void handleSignIn(true)}
                  className="flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-accent text-white hover:bg-accent-hover text-fine font-semibold transition-colors shadow-2xs"
                >
                  <OpenIcon size={13} />
                  <span>Sign in to {targetPresentation.displayName} in your browser</span>
                </button>
                <button
                  type="button"
                  onClick={() => void handleSignIn(false)}
                  className="text-[11px] text-fg-subtle hover:text-fg underline underline-offset-2 transition-colors"
                >
                  Or sign in inside SyncPaws
                </button>
              </div>
            )}

            {lastUserMessage && (
              <button
                type="button"
                onClick={() => void handleRetry()}
                className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-surface-2 hover:bg-surface-3 text-fine font-semibold text-fg transition-colors border border-line/60"
              >
                <span>↻ Retry Message</span>
              </button>
            )}

            {alternativeProviders.length > 0 && (
              <div className="flex items-center gap-1.5 flex-wrap">
                <span className="text-micro text-fg-subtle">Or switch to:</span>
                {alternativeProviders.slice(0, 3).map((p) => {
                  const pres = providerPresentation(p.providerId)
                  return (
                    <button
                      key={p.providerId}
                      type="button"
                      onClick={() => handleSwitchProvider(p.providerId, p.models[0]?.modelId)}
                      className="flex items-center gap-1 px-2 py-1 rounded-md bg-surface-2 hover:bg-surface-3 text-fine font-medium text-fg-muted hover:text-fg transition-colors border border-line/50"
                    >
                      <span
                        className="h-1.5 w-1.5 rounded-full"
                        style={{ backgroundColor: pres.color }}
                      />
                      <span>{pres.displayName}</span>
                    </button>
                  )
                })}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  )
}
