/**
 * HiddenContactsSection — Settings UI for managing hidden/private contacts
 * so they are concealed from search results and recent chats during screen
 * recordings, live streams, or video demonstrations.
 */
import { useState, useCallback, useEffect, useRef } from 'react'
import type { SearchResult } from '@shared/types'
import { useSettingsStore } from './store'
import { usePatchConfig } from './hooks'
import { Section, SettingRow, Toggle } from './controls'
import { CloseIcon } from '../shared/icons'
import { Avatar } from '../shared/Avatar'
import { PlatformIcon } from '../shared/PlatformIcon'

export function HiddenContactsSection(): JSX.Element | null {
  const config = useSettingsStore((s) => s.config)
  const patch = usePatchConfig()
  const [newHidden, setNewHidden] = useState('')
  const [suggestions, setSuggestions] = useState<SearchResult[]>([])
  const containerRef = useRef<HTMLDivElement>(null)

  if (!config) return null

  const hiddenContacts = config.hiddenContacts ?? []
  const hideSensitiveContacts = config.hideSensitiveContacts !== false

  // Fetch search suggestions as user types
  useEffect(() => {
    const q = newHidden.trim()
    if (!q) {
      setSuggestions([])
      return
    }

    let active = true
    const timer = setTimeout(async () => {
      try {
        const results = await window.syncpaws.search(q)
        if (active) {
          // Filter out already hidden contacts
          const filtered = (results || []).filter(
            (r) => !hiddenContacts.includes(r.name) && !hiddenContacts.includes(r.username || '')
          )
          setSuggestions(filtered.slice(0, 5))
        }
      } catch {
        if (active) setSuggestions([])
      }
    }, 150)

    return () => {
      active = false
      clearTimeout(timer)
    }
  }, [newHidden, hiddenContacts])

  const handleAddHidden = useCallback(
    (nameToAdd?: string) => {
      const target = nameToAdd || newHidden
      const trimmed = target.trim()
      if (!trimmed || hiddenContacts.includes(trimmed)) return
      void patch({ hiddenContacts: [...hiddenContacts, trimmed] })
      setNewHidden('')
      setSuggestions([])
    },
    [hiddenContacts, patch, newHidden]
  )

  const handleRemove = useCallback(
    (name: string) => {
      void patch({ hiddenContacts: hiddenContacts.filter((c) => c !== name) })
    },
    [hiddenContacts, patch]
  )

  return (
    <Section
      title="Privacy & Hidden Contacts"
      description="Conceal sensitive contacts from search results and recent lists while recording videos or sharing your screen."
    >
      <SettingRow
        label="Hide sensitive contacts"
        description="Filter out all hidden contacts from the popup search bar and recent chat list."
      >
        <Toggle
          label="Hide sensitive contacts"
          checked={hideSensitiveContacts}
          onChange={(checked) => void patch({ hideSensitiveContacts: checked })}
        />
      </SettingRow>

      <div ref={containerRef} className="relative py-sm space-y-sm">
        <label className="block text-caption font-medium leading-tight text-fg">
          Add Contact to Hide
        </label>
        <div className="flex gap-xs">
          <input
            type="text"
            value={newHidden}
            onChange={(e) => setNewHidden(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault()
                if (suggestions.length > 0) {
                  handleAddHidden(suggestions[0].name)
                } else if (newHidden.trim()) {
                  handleAddHidden(newHidden)
                }
              }
            }}
            placeholder="Type name or @handle to hide from video recordings…"
            className="flex-1 rounded-md border border-line bg-surface-2 px-sm py-1.5 text-fine text-fg placeholder:text-fg-subtle focus:border-accent focus:outline-none shadow-inner"
          />
          <button
            type="button"
            onClick={() => handleAddHidden(newHidden)}
            disabled={!newHidden.trim()}
            className="rounded-md bg-accent px-md py-1.5 text-fine font-medium text-white shadow-sm transition-all hover:brightness-110 disabled:cursor-not-allowed disabled:bg-surface-3 disabled:text-fg-subtle"
          >
            Hide
          </button>
        </div>

        {/* Live Suggestions Dropdown */}
        {suggestions.length > 0 && (
          <div className="absolute left-0 right-0 top-[68px] z-50 overflow-hidden rounded-lg border border-line bg-surface shadow-xl backdrop-blur-md">
            <div className="p-1 space-y-0.5">
              {suggestions.map((res) => (
                <div
                  key={`${res.platformId}-${res.chatId}`}
                  onClick={() => handleAddHidden(res.name)}
                  className="flex cursor-pointer items-center justify-between gap-sm rounded-md px-2.5 py-1.5 transition-colors hover:bg-surface-2"
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <Avatar
                      name={res.name}
                      platformId={res.platformId}
                      avatarUrl={res.avatarUrl}
                      size={28}
                    />
                    <div className="min-w-0">
                      <div className="truncate text-[13px] font-semibold text-fg leading-tight">
                        {res.name}
                      </div>
                      <div className="flex items-center gap-1 text-[11px] text-fg-subtle leading-tight">
                        <PlatformIcon platformId={res.platformId} size={11} />
                        <span className="truncate">{res.username ? `@${res.username}` : res.platformId}</span>
                      </div>
                    </div>
                  </div>

                  <span className="text-[11px] font-medium text-rose-500 hover:underline">
                    + Hide Contact
                  </span>
                </div>
              ))}
            </div>
          </div>
        )}

        {hiddenContacts.length > 0 ? (
          <div className="flex flex-wrap gap-xs pt-xs">
            {hiddenContacts.map((contact) => (
              <span
                key={contact}
                className="flex items-center gap-1.5 rounded-full border border-rose-500/20 bg-rose-500/10 px-2.5 py-0.5 text-fine font-medium text-rose-600 dark:text-rose-400 shadow-xs"
              >
                <span>🚫 {contact}</span>
                <button
                  type="button"
                  onClick={() => handleRemove(contact)}
                  title={`Unhide ${contact}`}
                  className="flex h-4 w-4 items-center justify-center rounded-full text-rose-500 hover:bg-rose-500/20"
                >
                  <CloseIcon size={11} />
                </button>
              </span>
            ))}
          </div>
        ) : (
          <p className="text-micro text-fg-subtle">
            No contacts hidden yet. Add names above to hide them while recording videos or streaming.
          </p>
        )}
      </div>
    </Section>
  )
}
