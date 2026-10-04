/**
 * ModelSwitcher — Provider & model selection dropdown for the AI Workspace composer.
 *
 * Allows switching models mid-conversation across Web Sessions (ChatGPT, Claude, Gemini)
 * and optional API providers without clearing or splitting the continuous history thread.
 */
import { useState, useRef, useEffect } from 'react'
import { useAiStore } from './store'
import { ChevronDownIcon, CheckIcon, SettingsIcon } from '../../shared/icons'
import { isWebSessionProviderId, providerPresentation } from '@shared/types'

export function ModelSwitcher(): JSX.Element {
  const [open, setOpen] = useState(false)
  const menuRef = useRef<HTMLDivElement>(null)

  const providers = useAiStore((s) => s.providers)
  const selectedProviderId = useAiStore((s) => s.selectedProviderId)
  const selectedModelId = useAiStore((s) => s.selectedModelId)
  const setSelectedModel = useAiStore((s) => s.setSelectedModel)

  const activePresentation = providerPresentation(selectedProviderId)
  const activeProvider = providers.find((p) => p.providerId === selectedProviderId)
  const activeModel = activeProvider?.models.find((m) => m.modelId === selectedModelId)

  const activeDisplayName = activePresentation.displayName
  // A web session has no model SyncPaws can name or set — the provider's own site
  // is where that lives — so the trigger says that outright rather than printing
  // whichever model name the adapter happened to guess.
  const activeModelDisplay = isWebSessionProviderId(selectedProviderId)
    ? 'Site model'
    : activeModel?.displayName || selectedModelId
  const activeColor = activePresentation.color

  // Close on outside click
  useEffect(() => {
    const handleOutside = (e: MouseEvent): void => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setOpen(false)
      }
    }
    if (open) {
      window.addEventListener('mousedown', handleOutside)
    }
    return () => window.removeEventListener('mousedown', handleOutside)
  }, [open])

  const handleSelect = (providerId: string, modelId: string): void => {
    setSelectedModel(providerId, modelId)
    setOpen(false)
  }

  const handleConnectProvider = (providerId: string): void => {
    setOpen(false)
    if (isWebSessionProviderId(providerId)) {
      void window.syncpaws.ai.revealLogin(providerId)
    } else {
      void window.syncpaws.openSettings()
    }
  }

  const webSessions = providers.filter((p) => isWebSessionProviderId(p.providerId))
  const apiProviders = providers.filter((p) => !isWebSessionProviderId(p.providerId))

  return (
    <div ref={menuRef} className="relative inline-block text-left">
      {/* Trigger Button */}
      <button
        type="button"
        onClick={() => setOpen(!open)}
        className="flex items-center gap-1.5 rounded-full bg-surface-2 px-2.5 py-1 text-fine font-medium text-fg border border-line/60 shadow-2xs hover:bg-surface-3 transition-colors active:scale-95"
      >
        <span
          className="h-2 w-2 rounded-full shrink-0 shadow-2xs"
          style={{ backgroundColor: activeColor }}
        />
        <span className="font-semibold">{activeDisplayName}</span>
        <span className="text-fg-muted">·</span>
        <span className="truncate max-w-[130px]">{activeModelDisplay}</span>
        <ChevronDownIcon size={12} className="text-fg-subtle shrink-0 ml-0.5" />
      </button>

      {/* Grouped Dropdown Popover */}
      {open && (
        <div className="sp-scroll absolute bottom-full left-0 mb-1.5 w-72 max-h-96 overflow-y-auto rounded-xl bg-surface p-2 text-fg shadow-popup ring-1 ring-line/80 z-50 animate-pop-in space-y-3">
          {/* 1. Web Session Providers */}
          <div>
            <div className="px-2 py-1 text-micro font-semibold uppercase tracking-wider text-fg-subtle">
              AI Web Sessions (Local)
            </div>
            {/*
              SyncPaws types into these sites as the user, so the model in force is
              the one the site itself has selected. Saying so is the whole point:
              the alternative is naming a model we cannot set, which reads as the
              app having changed it behind the user's back.
            */}
            <div className="px-2 pb-1 text-micro text-fg-subtle leading-snug">
              Each AI answers with the model selected on its own site. SyncPaws sends
              your message and reads the reply back — it never changes the model.
            </div>
            <div className="space-y-1 mt-1">
              {webSessions.map((p) => {
                const pres = providerPresentation(p.providerId)
                const isSelected = p.providerId === selectedProviderId
                const isConnected = p.state === 'connected'
                const isExpired = p.state === 'expired'

                return (
                  <div
                    key={p.providerId}
                    className={[
                      'flex items-center justify-between rounded-lg p-2 transition-colors',
                      isSelected ? 'bg-accent/10 border border-accent/30' : 'hover:bg-surface-2 border border-transparent'
                    ].join(' ')}
                  >
                    <button
                      type="button"
                      onClick={() => handleSelect(p.providerId, p.models[0]?.modelId || 'current')}
                      className="flex items-center gap-2 flex-1 text-left min-w-0"
                    >
                      <span
                        className="h-2 w-2 rounded-full shrink-0"
                        style={{ backgroundColor: pres.color }}
                      />
                      <div className="min-w-0">
                        <div className="text-fine font-semibold text-fg truncate flex items-center gap-1.5">
                          <span>{pres.displayName}</span>
                          {isSelected && <span className="text-[10px] text-accent font-bold">Active</span>}
                        </div>
                        <div className="text-micro text-fg-subtle flex items-center gap-1">
                          <span
                            className={`h-1.5 w-1.5 rounded-full ${
                              isConnected ? 'bg-emerald-500' : isExpired ? 'bg-amber-500' : 'bg-fg-subtle'
                            }`}
                          />
                          <span>{isConnected ? 'Connected' : isExpired ? 'Session expired' : 'Not signed in'}</span>
                        </div>
                      </div>
                    </button>

                    {!isConnected && (
                      <button
                        type="button"
                        onClick={() => handleConnectProvider(p.providerId)}
                        className="text-micro font-medium text-accent hover:text-accent-hover bg-accent/10 px-2 py-1 rounded transition-colors shrink-0 ml-2"
                      >
                        Sign in
                      </button>
                    )}

                    {isSelected && isConnected && (
                      <CheckIcon size={14} className="text-accent shrink-0 ml-2" />
                    )}
                  </div>
                )
              })}
            </div>
          </div>

          {/* 2. Developer API Models (if configured) */}
          {apiProviders.length > 0 && (
            <div className="border-t border-line/60 pt-2">
              <div className="px-2 py-1 text-micro font-semibold uppercase tracking-wider text-fg-subtle">
                Developer API Models
              </div>
              <div className="space-y-1.5 mt-1">
                {apiProviders.map((p) => {
                  const pres = providerPresentation(p.providerId)
                  return (
                    <div key={p.providerId} className="px-1">
                      <div className="flex items-center justify-between py-1 text-micro text-fg-subtle">
                        <span>{pres.displayName}</span>
                        {p.connected ? (
                          <span className="text-emerald-500 font-medium">Key stored</span>
                        ) : (
                          <button
                            type="button"
                            onClick={() => handleConnectProvider(p.providerId)}
                            className="text-accent hover:underline"
                          >
                            + Add key
                          </button>
                        )}
                      </div>

                      {p.connected && p.models.length > 0 && (
                        <div className="space-y-0.5">
                          {p.models.map((m) => {
                            const isSelected =
                              p.providerId === selectedProviderId && m.modelId === selectedModelId
                            return (
                              <button
                                key={m.modelId}
                                type="button"
                                onClick={() => handleSelect(p.providerId, m.modelId)}
                                className={[
                                  'flex w-full items-center justify-between rounded-md px-2 py-1 text-fine transition-colors text-left',
                                  isSelected
                                    ? 'bg-accent text-white font-semibold'
                                    : 'hover:bg-surface-2 text-fg'
                                ].join(' ')}
                              >
                                <span className="truncate">{m.displayName}</span>
                                {isSelected && <CheckIcon size={14} className="shrink-0 text-white" />}
                              </button>
                            )
                          })}
                        </div>
                      )}
                    </div>
                  )
                })}
              </div>
            </div>
          )}

          {/* Settings Footer */}
          <div className="border-t border-line/60 pt-1.5">
            <button
              type="button"
              onClick={() => {
                setOpen(false)
                void window.syncpaws.openSettings()
              }}
              className="flex w-full items-center gap-1.5 px-2 py-1 text-micro text-fg-subtle hover:text-fg transition-colors"
            >
              <SettingsIcon size={12} />
              <span>Manage AI Provider Settings & Memory</span>
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
