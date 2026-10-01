/**
 * PriorityContactsSection — Settings UI for managing priority contacts
 * and smart notifications with live search suggestions.
 */
import { useState, useCallback, useEffect, useRef } from 'react'
import type { SearchResult } from '@shared/types'
import { useSettingsStore } from './store'
import { usePatchConfig } from './hooks'
import { Section, SettingRow, Segmented } from './controls'
import { CloseIcon } from '../shared/icons'
import { Avatar } from '../shared/Avatar'
import { PlatformIcon } from '../shared/PlatformIcon'

export function PriorityContactsSection(): JSX.Element | null {
  const config = useSettingsStore((s) => s.config)
  const patch = usePatchConfig()
  const [newContact, setNewContact] = useState('')
  const [suggestions, setSuggestions] = useState<SearchResult[]>([])
  const containerRef = useRef<HTMLDivElement>(null)

  if (!config) return null

  const priorityContacts = config.priorityContacts ?? []
  const notificationMode = config.notificationMode ?? (config.notificationsEnabled === false ? 'off' : 'all')

  // Fetch search suggestions as the user types
  useEffect(() => {
    const q = newContact.trim()
    if (!q) {
      setSuggestions([])
      return
    }

    let active = true
    const timer = setTimeout(async () => {
      try {
        const results = await window.syncpaws.search(q)
        if (active) {
          // Filter out already added priority contacts
          const filtered = (results || []).filter(
            (r) => !priorityContacts.includes(r.name) && !priorityContacts.includes(r.username || '')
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
  }, [newContact, priorityContacts])

  const handleAddName = useCallback(
    (nameToAdd?: string) => {
      const target = nameToAdd || newContact
      const trimmed = target.trim()
      if (!trimmed || priorityContacts.includes(trimmed)) return
      void patch({ priorityContacts: [...priorityContacts, trimmed] })
      setNewContact('')
      setSuggestions([])
    },
    [priorityContacts, patch, newContact]
  )

  const handleRemove = useCallback(
    (name: string) => {
      void patch({ priorityContacts: priorityContacts.filter((c) => c !== name) })
    },
    [priorityContacts, patch]
  )

  return (
    <Section
      title="Notifications & Priority Contacts"
      description="Choose notification preference and add VIP contacts to prioritize their messages."
    >
      <SettingRow
        label="Notification mode"
        description={
          notificationMode === 'all'
            ? 'Notifies you on every new message from any contact across active platforms.'
            : notificationMode === 'priority'
              ? 'Only notifies you when people in your Priority Contacts list message you.'
              : 'Desktop notifications are completely muted.'
        }
      >
        <Segmented<'all' | 'priority' | 'off'>
          value={notificationMode}
          onChange={(val) => void patch({ notificationMode: val, notificationsEnabled: val !== 'off' })}
          options={[
            { value: 'all', label: 'All Contacts' },
            { value: 'priority', label: 'Priority Only' },
            { value: 'off', label: 'Off' }
          ]}
        />
      </SettingRow>

      <div ref={containerRef} className="relative py-sm space-y-sm">
        <label className="block text-caption font-medium leading-tight text-fg">
          Add Priority Contact
        </label>
        <div className="flex gap-xs">
          <input
            type="text"
            value={newContact}
            onChange={(e) => setNewContact(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault()
                if (suggestions.length > 0) {
                  handleAddName(suggestions[0].name)
                } else if (newContact.trim()) {
                  handleAddName(newContact)
                }
              }
            }}
            placeholder="Type contact name or @handle (e.g. Noaman, @nomiherex00)…"
            className="flex-1 rounded-md border border-line bg-surface-2 px-sm py-1.5 text-fine text-fg placeholder:text-fg-subtle focus:border-accent focus:outline-none shadow-inner"
          />
          <button
            type="button"
            onClick={() => handleAddName(newContact)}
            disabled={!newContact.trim()}
            className="rounded-md bg-accent px-md py-1.5 text-fine font-medium text-white shadow-sm transition-all hover:brightness-110 disabled:cursor-not-allowed disabled:bg-surface-3 disabled:text-fg-subtle"
          >
            Add
          </button>
        </div>

        {/* Live Search Suggestions Dropdown */}
        {suggestions.length > 0 && (
          <div className="absolute left-0 right-0 top-[68px] z-50 overflow-hidden rounded-lg border border-line bg-surface shadow-xl backdrop-blur-md">
            <div className="p-1 space-y-0.5">
              {suggestions.map((res) => (
                <div
                  key={`${res.platformId}-${res.chatId}`}
                  onClick={() => handleAddName(res.name)}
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

                  <span className="text-[11px] font-medium text-accent hover:underline">
                    + Add to VIP
                  </span>
                </div>
              ))}
            </div>
          </div>
        )}

        {priorityContacts.length > 0 ? (
          <div className="flex flex-wrap gap-xs pt-xs">
            {priorityContacts.map((contact) => (
              <span
                key={contact}
                className="flex items-center gap-1.5 rounded-full border border-line bg-surface-2 px-2.5 py-0.5 text-fine font-medium text-fg shadow-xs"
              >
                <span>{contact}</span>
                <button
                  type="button"
                  onClick={() => handleRemove(contact)}
                  title={`Remove ${contact}`}
                  className="flex h-4 w-4 items-center justify-center rounded-full text-fg-subtle hover:bg-surface-3 hover:text-fg"
                >
                  <CloseIcon size={11} />
                </button>
              </span>
            ))}
          </div>
        ) : (
          <p className="text-micro text-fg-subtle">
            No priority contacts added yet. Type a name above to pick from your contacts list.
          </p>
        )}
      </div>
    </Section>
  )
}
