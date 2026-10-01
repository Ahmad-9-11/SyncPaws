/**
 * AiMemoryModal — Inspection and control modal for SyncPaws Shared AI Memory.
 *
 * Allows users to transparently view retained user facts, project context,
 * decisions, preferences, and summaries, and selectively delete items or clear memory.
 */
import { useEffect, useState, useCallback } from 'react'
import type { ConversationMemory, MemoryCategory, MemoryEntry, MemorySummary } from '@shared/types'
import { BrainIcon, CloseIcon, TrashIcon, SpinnerIcon } from '../../shared/icons'
import { formatTime } from '../../shared/format'

interface AiMemoryModalProps {
  conversationId?: string
  conversationTitle?: string
  onClose: () => void
}

type TabKey = MemoryCategory | 'summaries'

const CATEGORY_LABELS: Record<TabKey, { label: string; icon: string }> = {
  userFacts: { label: 'User Facts', icon: '👤' },
  projectContext: { label: 'Project Context', icon: '📁' },
  importantDecisions: { label: 'Important Decisions', icon: '⚖️' },
  preferences: { label: 'Preferences', icon: '⭐' },
  goals: { label: 'Goals', icon: '🎯' },
  unresolvedTasks: { label: 'Open Tasks', icon: '📋' },
  summaries: { label: 'Summaries', icon: '📝' }
}

export function AiMemoryModal({
  conversationId,
  conversationTitle,
  onClose
}: AiMemoryModalProps): JSX.Element {
  const [memory, setMemory] = useState<ConversationMemory | null>(null)
  const [loading, setLoading] = useState(true)
  const [activeTab, setActiveTab] = useState<TabKey>('userFacts')
  const [clearing, setClearing] = useState(false)

  const loadMemory = useCallback(async () => {
    if (!conversationId) {
      setLoading(false)
      return
    }
    try {
      setLoading(true)
      const data = await window.syncpaws.ai.getMemory(conversationId)
      setMemory(data)
    } catch {
      // ignore
    } finally {
      setLoading(false)
    }
  }, [conversationId])

  useEffect(() => {
    void loadMemory()
  }, [loadMemory])

  const handleDeleteEntry = async (category: TabKey, id: string): Promise<void> => {
    if (!conversationId || category === 'summaries') return
    try {
      await window.syncpaws.ai.deleteMemoryEntry(conversationId, category, id)
      await loadMemory()
    } catch {
      // ignore
    }
  }

  const handleClearConversationMemory = async (): Promise<void> => {
    if (!conversationId) return
    if (!window.confirm('Clear all shared memory for this conversation?')) return
    try {
      setClearing(true)
      await window.syncpaws.ai.clearConversationMemory(conversationId)
      await loadMemory()
    } catch {
      // ignore
    } finally {
      setClearing(false)
    }
  }

  const handleClearAllMemory = async (): Promise<void> => {
    if (!window.confirm('Clear ALL SyncPaws shared memory across all conversations?')) return
    try {
      setClearing(true)
      await window.syncpaws.ai.clearAllMemory()
      await loadMemory()
    } catch {
      // ignore
    } finally {
      setClearing(false)
    }
  }

  const currentItems: Array<MemoryEntry | MemorySummary> =
    activeTab === 'summaries'
      ? (memory?.summaries ?? [])
      : (memory ? (memory[activeTab] as MemoryEntry[]) : [])

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-xs p-4 animate-fade-in">
      <div className="flex h-[440px] w-[560px] flex-col overflow-hidden rounded-2xl bg-surface text-fg shadow-popup ring-1 ring-inset ring-line/80">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-line/60 bg-surface-2 px-4 py-3">
          <div className="flex items-center gap-2">
            <div className="rounded-md bg-accent/10 p-1 text-accent">
              <BrainIcon size={16} />
            </div>
            <div>
              <h3 className="font-semibold text-fine text-fg">SyncPaws Shared Memory</h3>
              <p className="text-micro text-fg-muted truncate max-w-[340px]">
                {conversationTitle ? `Context for: ${conversationTitle}` : 'Global AI context'}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            title="Close"
            className="rounded-md p-1 text-fg-muted hover:bg-surface hover:text-fg transition-colors"
          >
            <CloseIcon size={14} />
          </button>
        </div>

        {/* Category Tabs */}
        <div className="flex border-b border-line/60 bg-surface-2/40 px-2 pt-1 gap-1 overflow-x-auto">
          {(Object.keys(CATEGORY_LABELS) as TabKey[]).map((cat) => {
            const count =
              cat === 'summaries'
                ? memory?.summaries?.length ?? 0
                : memory?.[cat]?.length ?? 0
            const active = activeTab === cat
            return (
              <button
                key={cat}
                type="button"
                onClick={() => setActiveTab(cat)}
                className={`flex items-center gap-1.5 border-b-2 px-2.5 py-1.5 text-micro font-medium transition-colors whitespace-nowrap ${
                  active
                    ? 'border-accent text-fg font-semibold'
                    : 'border-transparent text-fg-muted hover:text-fg'
                }`}
              >
                <span>{CATEGORY_LABELS[cat].icon}</span>
                <span>{CATEGORY_LABELS[cat].label}</span>
                {count > 0 && (
                  <span className="rounded-full bg-surface-3 px-1.5 py-0.2 text-[10px] text-fg-subtle">
                    {count}
                  </span>
                )}
              </button>
            )
          })}
        </div>

        {/* Memory Content List */}
        <div className="sp-scroll flex-1 overflow-y-auto p-3 space-y-2">
          {loading ? (
            <div className="flex h-full items-center justify-center text-fg-subtle text-fine gap-2">
              <SpinnerIcon size={14} />
              <span>Loading memory context…</span>
            </div>
          ) : currentItems.length === 0 ? (
            <div className="flex h-full flex-col items-center justify-center text-center p-4 text-fg-subtle">
              <span className="text-2xl mb-1">{CATEGORY_LABELS[activeTab].icon}</span>
              <p className="text-fine font-medium text-fg-muted">No {CATEGORY_LABELS[activeTab].label} retained</p>
              <p className="text-micro text-fg-subtle mt-0.5 max-w-[280px]">
                As you chat across ChatGPT, Claude, and Gemini, key details are automatically distilled and shared.
              </p>
            </div>
          ) : (
            currentItems.map((item) => (
              <div
                key={item.id}
                className="group flex items-start justify-between gap-2 rounded-xl bg-surface-2/60 p-2.5 text-fine ring-1 ring-line/50 hover:bg-surface-2 transition-colors"
              >
                <div className="flex-1 min-w-0">
                  <p className="text-fine text-fg leading-relaxed select-text break-words">
                    {item.text}
                  </p>
                  <div className="mt-1 flex items-center gap-2 text-micro text-fg-subtle select-none">
                    {item.createdAt && (
                      <span>Retained {formatTime(item.createdAt)}</span>
                    )}
                    {'messageCount' in item && typeof item.messageCount === 'number' && (
                      <span>• Summarizes {item.messageCount} messages</span>
                    )}
                  </div>
                </div>
                {conversationId && activeTab !== 'summaries' && (
                  <button
                    type="button"
                    onClick={() => void handleDeleteEntry(activeTab, item.id)}
                    title="Delete memory item"
                    className="opacity-0 group-hover:opacity-100 rounded p-1 text-fg-muted hover:text-red-500 hover:bg-red-500/10 transition-all shrink-0"
                  >
                    <TrashIcon size={13} />
                  </button>
                )}
              </div>
            ))
          )}
        </div>

        {/* Footer Actions */}
        <div className="flex items-center justify-between border-t border-line/60 bg-surface-2/60 px-3 py-2">
          <div className="flex items-center gap-2">
            {conversationId && (
              <button
                type="button"
                disabled={clearing || !memory}
                onClick={() => void handleClearConversationMemory()}
                className="rounded-lg px-2.5 py-1 text-micro font-medium text-red-400 hover:bg-red-500/10 transition-colors disabled:opacity-50"
              >
                Clear Conversation Memory
              </button>
            )}
            <button
              type="button"
              disabled={clearing}
              onClick={() => void handleClearAllMemory()}
              className="rounded-lg px-2.5 py-1 text-micro font-medium text-fg-subtle hover:text-red-400 hover:bg-red-500/10 transition-colors disabled:opacity-50"
            >
              Clear All Memory
            </button>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg bg-surface-3 px-3 py-1 text-micro font-semibold text-fg hover:bg-surface-2 transition-colors"
          >
            Done
          </button>
        </div>
      </div>
    </div>
  )
}
