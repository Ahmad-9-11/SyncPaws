/**
 * App — the popup shell. Composes the search bar, an optional clipboard preview,
 * the result list and the message composer into one floating card, and owns the
 * keyboard model: arrows move the highlight, Escape dismisses, Enter in search
 * drops focus into the composer, and Enter in the composer sends. Data flows
 * through the Zustand store; the hooks here bind that store to the typed
 * main-process bridge.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent } from 'react'
import type { SearchResult } from '@shared/types'
import { useTheme } from '../shared/useTheme'
import { usePopupStore } from './store'
import { useAiStore } from './ai/store'
import { useSearch, usePopupLifecycle, useAutoResize, useSend, useSendText, useSendMedia } from './hooks'
import { useFileDrop } from './useFileDrop'
import { SearchBar } from './SearchBar'
import { ClipboardBanner } from './ClipboardBanner'
import { ResultList } from './ResultList'
import { Composer } from './Composer'
import { ChatModal } from './ChatModal'
import { DropPicker, DropConfirm, DropHint, ErrorToast } from './DropPicker'
import { AiWorkspace } from './ai/AiWorkspace'

export function App(): JSX.Element {
  useTheme(window.syncpaws)

  const [viewMode, setViewMode] = useState<'search' | 'ai'>(() => {
    return (localStorage.getItem('syncpaws_active_tab') as 'search' | 'ai') || 'search'
  })

  const setMode = useCallback((mode: 'search' | 'ai') => {
    setViewMode(mode)
    localStorage.setItem('syncpaws_active_tab', mode)
  }, [])

  useEffect(() => {
    const unsub = window.syncpaws.ai?.onOpenAiWorkspace?.(({ providerId }) => {
      setMode('ai')
      if (providerId) {
        useAiStore.getState().setSelectedModel(providerId, 'current')
      }
    })
    return unsub
  }, [setMode])

  const inputRef = useRef<HTMLInputElement>(null)
  const composerRef = useRef<HTMLInputElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)

  const activeChat = usePopupStore((s) => s.activeChat)
  const setActiveChat = usePopupStore((s) => s.setActiveChat)
  const pendingDrop = usePopupStore((s) => s.pendingDrop)
  const dragActive = usePopupStore((s) => s.dragActive)
  const results = usePopupStore((s) => s.results)
  const highlight = usePopupStore((s) => s.highlight)
  const selected = usePopupStore((s) => s.selected)
  const clipboardImage = usePopupStore((s) => s.clipboardImage)
  const attachedMedia = usePopupStore((s) => s.attachedMedia)
  const moveHighlight = usePopupStore((s) => s.moveHighlight)
  const toggleSelect = usePopupStore((s) => s.toggleSelect)

  const send = useSend()
  const sendText = useSendText()
  const sendMedia = useSendMedia()

  // Dragging support for search header
  const isDraggingRef = useRef(false)
  const dragStartPosRef = useRef({ x: 0, y: 0 })

  const handleHeaderMouseDown = useCallback((e: MouseEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest('input, button, a')) return
    isDraggingRef.current = true
    dragStartPosRef.current = { x: e.screenX, y: e.screenY }

    const onMouseMove = (ev: globalThis.MouseEvent): void => {
      if (!isDraggingRef.current) return
      const dx = ev.screenX - dragStartPosRef.current.x
      const dy = ev.screenY - dragStartPosRef.current.y
      if (Math.abs(dx) > 0 || Math.abs(dy) > 0) {
        dragStartPosRef.current = { x: ev.screenX, y: ev.screenY }
        void window.syncpaws.movePopup(dx, dy)
      }
    }

    const onMouseUp = (): void => {
      isDraggingRef.current = false
      window.removeEventListener('mousemove', onMouseMove)
      window.removeEventListener('mouseup', onMouseUp)
    }

    window.addEventListener('mousemove', onMouseMove)
    window.addEventListener('mouseup', onMouseUp)
  }, [])

  // On each (re)open: reset search query/selection while preserving open conversation if active.
  const handleShown = useCallback(() => {
    usePopupStore.getState().softReset()
    requestAnimationFrame(() => inputRef.current?.focus())
  }, [])

  usePopupLifecycle(handleShown)
  useSearch()
  useAutoResize(panelRef)
  // Listens at the window, so a file dropped anywhere on the popup is caught no
  // matter which view happens to be up.
  useFileDrop()

  // The explicit multi-select wins; otherwise fall back to the highlighted row
  // so a single Enter still sends without an extra click.
  const targets = useMemo<SearchResult[]>(() => {
    if (selected.size > 0) return [...selected.values()]
    const row = highlight >= 0 ? results[highlight] : undefined
    return row ? [row] : []
  }, [selected, highlight, results])

  // The primary action. A typed message wins; failing that a staged file, then
  // an armed clipboard image. That order is deliberate: each step down is the
  // more transient thing, and the draft is what the user is actively typing.
  const handleSubmit = useCallback(() => {
    if (targets.length === 0) return
    const draft = usePopupStore.getState().draft.trim()
    if (draft) void sendText(targets, draft)
    else if (attachedMedia) void sendMedia(targets)
    else if (clipboardImage) void send(targets)
  }, [targets, clipboardImage, attachedMedia, send, sendText, sendMedia])

  const handleOpen = useCallback((result: SearchResult) => {
    void window.syncpaws.openChat({ platformId: result.platformId, chatId: result.chatId })
    void window.syncpaws.closePopup()
  }, [])

  // Panel-level keys: navigation and dismissal.
  const onKeyDown = useCallback(
    (e: KeyboardEvent<HTMLDivElement>) => {
      switch (e.key) {
        case 'ArrowDown':
          e.preventDefault()
          moveHighlight(1)
          break
        case 'ArrowUp':
          e.preventDefault()
          moveHighlight(-1)
          break
        case 'Escape':
          e.preventDefault()
          if (activeChat) setActiveChat(null)
          else void window.syncpaws.closePopup()
          break
      }
    },
    [moveHighlight, activeChat, setActiveChat]
  )

  const focusComposer = useCallback(() => {
    // If Enter pressed in search and there's a highlighted contact, open their Mini-Chat
    if (highlight >= 0 && results[highlight]) {
      setActiveChat(results[highlight])
    } else {
      composerRef.current?.focus()
    }
  }, [highlight, results, setActiveChat])

  // True when the panel is showing the search card — which is the one view that
  // reports an error itself, through `ResultList`. Every other view needs the
  // toast, or a problem that happened while it was up goes unmentioned.
  const showsList = !pendingDrop && viewMode === 'search' && !activeChat

  return (
    // Transparent gutter so the card's drop shadow isn't clipped by the window.
    // `relative` so the drag hint can cover the whole card while a file is
    // carried over it.
    <div ref={panelRef} className="relative inline-block p-2.5">
      {pendingDrop && !activeChat ? (
        // A dropped file takes over the panel. It is a deliberate act with an
        // unanswered question attached — who is this for? — and the answer needs
        // the room a list takes. Nothing else can be in progress at that moment,
        // since the picker replaces every other view rather than stacking on one.
        <DropPicker />
      ) : viewMode === 'ai' ? (
        <AiWorkspace
          onBack={() => setMode('search')}
          onClose={() => void window.syncpaws.closePopup()}
        />
      ) : activeChat ? (
        // `relative` so the drop confirmation covers exactly this card and not
        // the transparent gutter around it.
        <div className="relative">
          <ChatModal
            chat={activeChat}
            onBack={() => setActiveChat(null)}
            onClose={() => void window.syncpaws.closePopup()}
          />
          <DropConfirm chat={activeChat} />
        </div>
      ) : (
        <div
          onKeyDown={onKeyDown}
          className="flex w-[390px] flex-col overflow-hidden rounded-2xl bg-surface text-fg shadow-popup ring-1 ring-inset ring-line/60"
        >
          <div onMouseDown={handleHeaderMouseDown} className="cursor-move">
            <SearchBar
              ref={inputRef}
              onEnter={focusComposer}
              onOpenAi={() => setMode('ai')}
              onClose={() => void window.syncpaws.closePopup()}
            />
          </div>
          <ClipboardBanner />
          <ResultList
            onToggle={toggleSelect}
            onSelectChat={(chat) => setActiveChat(chat)}
            onOpen={handleOpen}
          />
          <Composer ref={composerRef} targets={targets} onSubmit={handleSubmit} />
        </div>
      )}
      {dragActive && !pendingDrop && <DropHint />}
      {!showsList && <ErrorToast />}
    </div>
  )
}
