/**
 * AI Workspace Zustand Store.
 *
 * Manages client state for conversations, active thread, provider statuses,
 * active model selection, and token streaming buffers.
 */
import { create } from 'zustand'
import { isWebSessionProviderId } from '@shared/types'
import type {
  AiConversationSummary,
  AiMessage,
  AiProviderStatus
} from '@shared/types'
import type { AiConversationDetail } from '@shared/ipc-channels'

interface StreamingState {
  requestId: string
  conversationId: string
  providerId: string
  modelId: string
  content: string
  error?: string
  code?: string
  needsReconnect?: boolean
}

interface AiWorkspaceState {
  conversations: AiConversationSummary[]
  activeConversationId: string | null
  activeConversation: AiConversationDetail | null
  providers: AiProviderStatus[]
  selectedProviderId: string
  selectedModelId: string
  streaming: StreamingState | null
  loadingConversations: boolean
  loadingThread: boolean

  // Actions
  setConversations: (conversations: AiConversationSummary[]) => void
  setActiveConversationId: (id: string | null) => void
  setActiveConversation: (conv: AiConversationDetail | null) => void
  setProviders: (providers: AiProviderStatus[]) => void
  setSelectedModel: (providerId: string, modelId: string) => void
  setStreaming: (streaming: StreamingState | null) => void
  clearStreaming: () => void
  appendStreamChunk: (requestId: string, chunk: string) => void
  setStreamError: (
    requestId: string,
    error: string,
    code?: string,
    providerId?: string,
    needsReconnect?: boolean
  ) => void
  finishStreamMessage: (requestId: string, message: AiMessage) => void
  setLoadingConversations: (loading: boolean) => void
  setLoadingThread: (loading: boolean) => void
}

export const useAiStore = create<AiWorkspaceState>((set, get) => ({
  conversations: [],
  activeConversationId: null,
  activeConversation: null,
  providers: [],
  selectedProviderId: 'chatgpt',
  selectedModelId: 'current',
  streaming: null,
  loadingConversations: false,
  loadingThread: false,

  setConversations: (conversations) => set({ conversations }),

  setActiveConversationId: (id) => {
    set({ activeConversationId: id })
    if (id) {
      localStorage.setItem('syncpaws_last_ai_conv_id', id)
    }
  },

  setActiveConversation: (conv) => set({ activeConversation: conv }),

  setProviders: (providers) => {
    set({ providers })

    // If the selected provider is not connected, fall back to the first connected
    // *web session* — deliberately not the first connected provider of any kind.
    //
    // An API provider counts as connected as soon as a key is stored, so the old
    // unqualified `find` meant that whenever no browser session happened to be
    // live, SyncPaws silently moved the user onto a keyed API, answered them from
    // a model they never chose, and relabelled itself to match — the exact
    // complaint of the model changing on its own. It also spends their credits.
    // Picking a paid transport is a decision the user makes in the picker, never
    // one made on their behalf because a cookie had gone stale.
    const { selectedProviderId } = get()
    const currentProvider = providers.find((p) => p.providerId === selectedProviderId)

    if (!currentProvider?.connected) {
      const firstConnected = providers.find(
        (p) => p.connected && isWebSessionProviderId(p.providerId)
      )
      if (firstConnected) {
        set({
          selectedProviderId: firstConnected.providerId,
          selectedModelId: firstConnected.models[0]?.modelId || 'current'
        })
      }
    }
  },

  setSelectedModel: (providerId, modelId) => {
    const { streaming } = get()
    // If there was a previous error, reset streaming state when switching models
    const nextStreaming = streaming?.error ? null : streaming
    set({ selectedProviderId: providerId, selectedModelId: modelId, streaming: nextStreaming })
    localStorage.setItem('syncpaws_last_ai_provider', providerId)
    localStorage.setItem('syncpaws_last_ai_model', modelId)
  },

  setStreaming: (streaming) => set({ streaming }),
  clearStreaming: () => set({ streaming: null }),

  appendStreamChunk: (requestId, chunk) => {
    const current = get().streaming
    if (current && current.requestId === requestId) {
      set({
        streaming: {
          ...current,
          content: current.content + chunk
        }
      })
    }
  },

  setStreamError: (requestId, error, code, providerId, needsReconnect) => {
    const current = get().streaming
    if (current && current.requestId === requestId) {
      set({
        streaming: {
          ...current,
          error,
          code: code ?? current.code,
          providerId: providerId ?? current.providerId,
          needsReconnect: needsReconnect !== undefined ? needsReconnect : current.needsReconnect
        }
      })
    } else {
      set({
        streaming: {
          requestId,
          conversationId: get().activeConversationId || '',
          providerId: providerId || get().selectedProviderId,
          modelId: get().selectedModelId,
          content: '',
          error,
          code,
          needsReconnect
        }
      })
    }
  },

  finishStreamMessage: (requestId, message) => {
    const { activeConversation, streaming } = get()
    if (streaming && streaming.requestId === requestId) {
      set({ streaming: null })
    }

    if (activeConversation && activeConversation.id === message.conversationId) {
      // Append if not already in messages list
      const exists = activeConversation.messages.some((m) => m.id === message.id)
      if (!exists) {
        set({
          activeConversation: {
            ...activeConversation,
            messages: [...activeConversation.messages, message]
          }
        })
      }
    }
  },

  setLoadingConversations: (loading) => set({ loadingConversations: loading }),
  setLoadingThread: (loading) => set({ loadingThread: loading })
}))
