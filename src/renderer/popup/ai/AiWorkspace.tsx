/**
 * AiWorkspace — Main Unified AI Workspace container.
 *
 * Combines AiSidebar, AiThread, and AiComposer into a single cohesive,
 * continuous multi-provider chat environment.
 */
import { useEffect, useState, useCallback, type MouseEvent } from 'react'
import { useAiStore } from './store'
import { AiSidebar } from './AiSidebar'
import { AiThread } from './AiThread'
import { AiComposer } from './AiComposer'
import { AiMemoryModal } from './AiMemoryModal'
import { CloseIcon, SettingsIcon, ArrowBackIcon, BrainIcon } from '../../shared/icons'

interface AiWorkspaceProps {
  onBack?: () => void
  onClose?: () => void
}

export function AiWorkspace({ onBack, onClose }: AiWorkspaceProps): JSX.Element {
  const setConversations = useAiStore((s) => s.setConversations)
  const setProviders = useAiStore((s) => s.setProviders)
  const setActiveConversationId = useAiStore((s) => s.setActiveConversationId)
  const setActiveConversation = useAiStore((s) => s.setActiveConversation)
  const appendStreamChunk = useAiStore((s) => s.appendStreamChunk)
  const finishStreamMessage = useAiStore((s) => s.finishStreamMessage)
  const setStreamError = useAiStore((s) => s.setStreamError)
  const activeConversation = useAiStore((s) => s.activeConversation)
  const [showMemoryModal, setShowMemoryModal] = useState(false)

  // Initialize conversations, providers, and auto-load last active conversation on launch
  useEffect(() => {
    let unmounted = false

    async function init(): Promise<void> {
      // Main registers the AI channels a beat after the rest of the IPC contract:
      // it has to open the conversation database first, and that is the slowest
      // thing launch does. A popup opened inside that beat would otherwise fail
      // once — `No handler registered for 'sp:ai:conversations:list'` — and stay
      // blank for the rest of its life. So retry a few times rather than treat the
      // first failure as the answer.
      const ATTEMPTS = 6
      for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
        try {
          const [convList, providerList] = await Promise.all([
            window.syncpaws.ai.listConversations(),
            window.syncpaws.ai.listProviders()
          ])

          if (unmounted) return
          setConversations(convList)
          setProviders(providerList)

          // Restore last active conversation or pick newest
          const lastSavedId = localStorage.getItem('syncpaws_last_ai_conv_id')
          const targetId =
            (lastSavedId && convList.find((c) => c.id === lastSavedId)?.id) ||
            convList[0]?.id

          if (targetId) {
            setActiveConversationId(targetId)
            const detail = await window.syncpaws.ai.getConversation(targetId)
            if (!unmounted) setActiveConversation(detail)
          }
          return
        } catch {
          if (unmounted) return
          // Backing off linearly: the database opens in well under a second on a
          // warm disk, and a cold one is worth a brief wait.
          const wait = Math.min(150 * (attempt + 1), 1000)
          await new Promise((resolve) => setTimeout(resolve, wait))
        }
      }
    }

    void init()

    // Subscriptions
    const unStream = window.syncpaws.ai.onMessageStream((evt) => {
      appendStreamChunk(evt.requestId, evt.chunk)
    })

    const unDone = window.syncpaws.ai.onMessageDone((evt) => {
      finishStreamMessage(evt.requestId, evt.message)
      // Refresh list to update message counts & snippets
      void window.syncpaws.ai.listConversations().then(setConversations)
    })

    const unError = window.syncpaws.ai.onMessageError((evt) => {
      setStreamError(evt.requestId, evt.error, evt.code, evt.providerId, evt.needsReconnect)
    })

    const unProviders = window.syncpaws.ai.onProvidersChanged((updated) => {
      setProviders(updated)
    })

    return () => {
      unmounted = true
      unStream()
      unDone()
      unError()
      unProviders()
    }
  }, [
    setConversations,
    setProviders,
    setActiveConversationId,
    setActiveConversation,
    appendStreamChunk,
    finishStreamMessage,
    setStreamError
  ])

  // Drag handler for the top header bar
  const handleHeaderMouseDown = useCallback((e: MouseEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest('button, a, input, textarea')) return
    const startX = e.screenX
    const startY = e.screenY

    const onMouseMove = (ev: globalThis.MouseEvent): void => {
      const dx = ev.screenX - startX
      const dy = ev.screenY - startY
      if (Math.abs(dx) > 0 || Math.abs(dy) > 0) {
        void window.syncpaws.movePopup(dx, dy)
      }
    }

    const onMouseUp = (): void => {
      window.removeEventListener('mousemove', onMouseMove)
      window.removeEventListener('mouseup', onMouseUp)
    }

    window.addEventListener('mousemove', onMouseMove)
    window.addEventListener('mouseup', onMouseUp)
  }, [])

  return (
    <div className="flex h-[520px] w-[680px] flex-col overflow-hidden rounded-2xl bg-surface text-fg shadow-popup ring-1 ring-inset ring-line/60">
      {/* Workspace Header Bar */}
      <div
        onMouseDown={handleHeaderMouseDown}
        className="flex items-center justify-between border-b border-line/60 bg-surface-2 px-3 py-2 cursor-move select-none"
      >
        <div className="flex items-center gap-2">
          {onBack && (
            <button
              type="button"
              onClick={onBack}
              title="Back to Contact Search"
              className="rounded-md p-1 text-fg-muted hover:bg-surface hover:text-fg transition-colors"
            >
              <ArrowBackIcon size={16} />
            </button>
          )}
          <div className="flex items-center gap-1.5 font-semibold text-fine text-fg">
            <span>🐾</span>
            <span>SyncPaws AI</span>
          </div>
          {activeConversation?.title && (
            <span className="truncate max-w-[280px] text-micro text-fg-muted">
              / {activeConversation.title}
            </span>
          )}
        </div>

        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => setShowMemoryModal(true)}
            title="Inspect SyncPaws Shared Memory"
            className="flex items-center gap-1 rounded-md px-1.5 py-1 text-fg-muted hover:bg-surface hover:text-fg transition-colors"
          >
            <BrainIcon size={14} />
            <span className="text-[11px] font-medium hidden sm:inline">Memory</span>
          </button>
          <button
            type="button"
            onClick={() => void window.syncpaws.openSettings()}
            title="AI Provider Settings"
            className="rounded-md p-1 text-fg-muted hover:bg-surface hover:text-fg transition-colors"
          >
            <SettingsIcon size={14} />
          </button>
          {onClose && (
            <button
              type="button"
              onClick={onClose}
              title="Close"
              className="rounded-md p-1 text-fg-muted hover:bg-surface hover:text-fg transition-colors"
            >
              <CloseIcon size={14} />
            </button>
          )}
        </div>
      </div>

      {/* Main Workspace: Sidebar + Thread + Composer */}
      <div className="flex flex-1 min-h-0">
        <AiSidebar />
        <div className="flex flex-1 flex-col min-w-0 bg-surface">
          <AiThread />
          <AiComposer />
        </div>
      </div>

      {/* Shared Memory Inspector Modal */}
      {showMemoryModal && (
        <AiMemoryModal
          conversationId={activeConversation?.id}
          conversationTitle={activeConversation?.title}
          onClose={() => setShowMemoryModal(false)}
        />
      )}
    </div>
  )
}
