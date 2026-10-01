/**
 * AiComposer — Input composer bar for the AI Workspace.
 *
 * Houses the auto-expanding prompt textarea, the mid-thread ModelSwitcher,
 * and the send action.
 */
import { useState, useRef, useEffect, useCallback, type KeyboardEvent } from 'react'
import { useAiStore } from './store'
import { ModelSwitcher } from './ModelSwitcher'
import { SendIcon, SpinnerIcon } from '../../shared/icons'

export function AiComposer(): JSX.Element {
  const [draft, setDraft] = useState('')
  const textareaRef = useRef<HTMLTextAreaElement>(null)

  const activeConversationId = useAiStore((s) => s.activeConversationId)
  const activeConversation = useAiStore((s) => s.activeConversation)
  const selectedProviderId = useAiStore((s) => s.selectedProviderId)
  const selectedModelId = useAiStore((s) => s.selectedModelId)
  const streaming = useAiStore((s) => s.streaming)
  const setActiveConversationId = useAiStore((s) => s.setActiveConversationId)
  const setActiveConversation = useAiStore((s) => s.setActiveConversation)
  const setConversations = useAiStore((s) => s.setConversations)
  const setStreaming = useAiStore((s) => s.setStreaming)

  const isStreaming = streaming !== null && !streaming.error

  // Auto-resize textarea height
  useEffect(() => {
    if (textareaRef.current) {
      textareaRef.current.style.height = 'auto'
      textareaRef.current.style.height = `${Math.min(textareaRef.current.scrollHeight, 120)}px`
    }
  }, [draft])

  const handleSend = useCallback(async () => {
    const text = draft.trim()
    if (!text || isStreaming) return

    let convId = activeConversationId

    // If no active conversation, create one first
    if (!convId) {
      const created = await window.syncpaws.ai.createConversation({
        title: text.length > 38 ? `${text.slice(0, 35)}…` : text
      })
      convId = created.id
      setActiveConversationId(convId)
      setActiveConversation({ ...created, messages: [] })
    }

    const requestId = `req_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`

    // Optimistically add user message to local state
    if (activeConversation) {
      setActiveConversation({
        ...activeConversation,
        messages: [
          ...activeConversation.messages,
          {
            id: `usr_${Date.now()}`,
            conversationId: convId,
            role: 'user',
            content: text,
            createdAt: Date.now()
          }
        ]
      })
    }

    setDraft('')
    if (textareaRef.current) {
      textareaRef.current.style.height = 'auto'
    }

    // Set streaming state
    setStreaming({
      requestId,
      conversationId: convId,
      providerId: selectedProviderId,
      modelId: selectedModelId,
      content: ''
    })

    try {
      await window.syncpaws.ai.sendMessage({
        conversationId: convId,
        providerId: selectedProviderId,
        modelId: selectedModelId,
        text,
        requestId
      })

      // Refresh conversations list to show updated timestamps & snippet
      const list = await window.syncpaws.ai.listConversations()
      setConversations(list)
    } catch (err: any) {
      setStreaming({
        requestId,
        conversationId: convId,
        providerId: selectedProviderId,
        modelId: selectedModelId,
        content: '',
        error: err?.message || 'Failed to dispatch AI prompt.'
      })
    }
  }, [
    draft,
    isStreaming,
    activeConversationId,
    activeConversation,
    selectedProviderId,
    selectedModelId,
    setActiveConversationId,
    setActiveConversation,
    setConversations,
    setStreaming
  ])

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>): void => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      void handleSend()
    }
  }

  return (
    <div className="p-3 border-t border-line/60 bg-surface">
      <div className="flex flex-col rounded-xl bg-surface-2 p-2 border border-line/60 focus-within:border-accent transition-colors shadow-2xs">
        {/* Text Input */}
        <textarea
          ref={textareaRef}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={onKeyDown}
          placeholder="Ask anything, switch models anytime…"
          rows={1}
          disabled={isStreaming}
          className="w-full resize-none bg-transparent px-1 py-0.5 text-fine text-fg placeholder:text-fg-subtle focus:outline-none max-h-32"
        />

        {/* Toolbar: Model Switcher & Send Button */}
        <div className="mt-2 flex items-center justify-between pt-1">
          <ModelSwitcher />

          <button
            type="button"
            onClick={() => void handleSend()}
            disabled={!draft.trim() || isStreaming}
            className="flex h-7 w-7 items-center justify-center rounded-full bg-accent text-white shadow-2xs transition-transform active:scale-95 disabled:opacity-40 disabled:scale-100"
          >
            {isStreaming ? <SpinnerIcon size={14} /> : <SendIcon size={14} />}
          </button>
        </div>
      </div>
    </div>
  )
}
