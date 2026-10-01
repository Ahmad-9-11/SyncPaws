/**
 * AiSidebar — Left conversation history sidebar for the AI Workspace.
 *
 * Lists all conversations sorted by latest activity with provider badges,
 * relative timestamps, delete actions, and "+ New conversation" creation.
 */
import { useState } from 'react'
import { useAiStore } from './store'
import { formatTime } from '../../shared/format'
import { CloseIcon, SpinnerIcon } from '../../shared/icons'

const PROVIDER_COLORS: Record<string, string> = {
  openai: '#10a37f',
  anthropic: '#d97706',
  gemini: '#0284c7',
  openrouter: '#8b5cf6'
}

export function AiSidebar(): JSX.Element {
  const conversations = useAiStore((s) => s.conversations)
  const activeConversationId = useAiStore((s) => s.activeConversationId)
  const setConversations = useAiStore((s) => s.setConversations)
  const setActiveConversationId = useAiStore((s) => s.setActiveConversationId)
  const setActiveConversation = useAiStore((s) => s.setActiveConversation)
  const setLoadingThread = useAiStore((s) => s.setLoadingThread)
  const [creating, setCreating] = useState(false)

  const handleSelect = async (id: string): Promise<void> => {
    if (id === activeConversationId) return
    setActiveConversationId(id)
    setLoadingThread(true)
    try {
      const detail = await window.syncpaws.ai.getConversation(id)
      setActiveConversation(detail)
    } finally {
      setLoadingThread(false)
    }
  }

  const handleNewConversation = async (): Promise<void> => {
    setCreating(true)
    try {
      const created = await window.syncpaws.ai.createConversation({
        title: 'New Conversation'
      })
      const list = await window.syncpaws.ai.listConversations()
      setConversations(list)
      setActiveConversationId(created.id)
      const detail = await window.syncpaws.ai.getConversation(created.id)
      setActiveConversation(detail)
    } finally {
      setCreating(false)
    }
  }

  const handleDelete = async (e: React.MouseEvent, id: string): Promise<void> => {
    e.stopPropagation()
    await window.syncpaws.ai.deleteConversation(id)
    const list = await window.syncpaws.ai.listConversations()
    setConversations(list)

    if (activeConversationId === id) {
      if (list.length > 0) {
        void handleSelect(list[0].id)
      } else {
        setActiveConversationId(null)
        setActiveConversation(null)
      }
    }
  }

  return (
    <div className="flex w-52 flex-col border-r border-line/60 bg-surface-2/60">
      {/* Sidebar Header with + New Conversation */}
      <div className="p-2 border-b border-line/60">
        <button
          type="button"
          onClick={handleNewConversation}
          disabled={creating}
          className="flex w-full items-center justify-center gap-1.5 rounded-lg bg-surface px-3 py-1.5 text-fine font-semibold text-fg shadow-2xs border border-line/60 hover:bg-surface-3 transition-transform active:scale-98"
        >
          {creating ? <SpinnerIcon size={14} /> : <span>+ New chat</span>}
        </button>
      </div>

      {/* Conversations List */}
      <div className="sp-scroll flex-1 overflow-y-auto p-1.5 space-y-0.5">
        {conversations.length === 0 ? (
          <div className="p-3 text-center text-micro text-fg-subtle">
            No past conversations
          </div>
        ) : (
          conversations.map((conv) => {
            const isActive = conv.id === activeConversationId
            const providerColor = conv.lastProviderId
              ? PROVIDER_COLORS[conv.lastProviderId] ?? '#6366f1'
              : undefined
            const timeStr = formatTime(conv.updatedAt)

            return (
              <div
                key={conv.id}
                onClick={() => void handleSelect(conv.id)}
                className={`group flex items-center justify-between rounded-lg px-2.5 py-2 cursor-pointer transition-colors ${
                  isActive
                    ? 'bg-surface text-fg shadow-2xs ring-1 ring-line/60 font-medium'
                    : 'text-fg-muted hover:bg-surface/50 hover:text-fg'
                }`}
              >
                <div className="min-w-0 flex-1 pr-1.5">
                  <div className="flex items-center gap-1.5">
                    {providerColor && (
                      <span
                        className="h-1.5 w-1.5 rounded-full shrink-0 shadow-2xs"
                        style={{ backgroundColor: providerColor }}
                      />
                    )}
                    <span className="truncate text-fine">{conv.title}</span>
                  </div>
                  <div className="mt-0.5 flex items-center gap-1 text-[10px] text-fg-subtle">
                    <span>{timeStr}</span>
                    {conv.messageCount > 0 && (
                      <>
                        <span>·</span>
                        <span>{conv.messageCount} msgs</span>
                      </>
                    )}
                  </div>
                </div>

                {/* Delete action on hover */}
                <button
                  type="button"
                  onClick={(e) => void handleDelete(e, conv.id)}
                  title="Delete conversation"
                  className="rounded p-1 text-fg-subtle opacity-0 transition-opacity hover:text-red-500 group-hover:opacity-100"
                >
                  <CloseIcon size={12} />
                </button>
              </div>
            )
          })
        )}
      </div>
    </div>
  )
}
