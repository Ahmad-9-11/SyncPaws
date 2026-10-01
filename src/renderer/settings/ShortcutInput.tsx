/**
 * ShortcutInput — records a global accelerator by capturing the next key combo
 * the user presses. It emits Electron accelerator syntax (e.g.
 * `CommandOrControl+Shift+K`) and renders a platform-appropriate pretty form
 * (⌘⇧K on macOS, Ctrl + Shift + K elsewhere). A modifier is required, since a
 * bare key would hijack that key system-wide.
 */
import { useState, type KeyboardEvent } from 'react'
import { useSettingsStore } from './store'
import { usePatchConfig } from './hooks'

const isMac = typeof navigator !== 'undefined' && /mac/i.test(navigator.userAgent)

export function ShortcutInput(): JSX.Element {
  const shortcut = useSettingsStore((s) => s.config?.shortcut ?? '')
  const patch = usePatchConfig()
  const [recording, setRecording] = useState(false)

  const onKeyDown = (e: KeyboardEvent<HTMLButtonElement>): void => {
    if (!recording) return
    e.preventDefault()
    if (e.key === 'Escape') {
      setRecording(false)
      return
    }
    const accelerator = acceleratorFromEvent(e)
    if (accelerator) {
      void patch({ shortcut: accelerator })
      setRecording(false)
    }
  }

  return (
    <button
      type="button"
      onClick={() => setRecording(true)}
      onKeyDown={onKeyDown}
      onBlur={() => setRecording(false)}
      className={[
        'min-w-[132px] rounded-md px-sm py-1.5 text-caption font-medium tabular-nums transition-colors',
        recording
          ? 'bg-accent/10 text-accent ring-2 ring-inset ring-accent'
          : 'bg-surface-3 text-fg ring-1 ring-inset ring-line hover:ring-accent/50'
      ].join(' ')}
    >
      {recording ? 'Press keys…' : prettify(shortcut)}
    </button>
  )
}

/** Build an Electron accelerator from a keydown, or null if it's not a valid combo. */
function acceleratorFromEvent(e: KeyboardEvent<HTMLElement>): string | null {
  const key = e.key
  // Ignore lone modifier presses — wait for the actual key.
  if (['Control', 'Shift', 'Alt', 'Meta', 'OS'].includes(key)) return null

  const base = normalizeKey(key)
  if (!base) return null

  const parts: string[] = []
  if (e.ctrlKey || e.metaKey) parts.push('CommandOrControl')
  if (e.altKey) parts.push('Alt')
  if (e.shiftKey) parts.push('Shift')

  // A global shortcut without a modifier would swallow that key everywhere.
  if (parts.length === 0) return null

  parts.push(base)
  return parts.join('+')
}

/** Map a DOM `KeyboardEvent.key` to an Electron accelerator key token. */
function normalizeKey(key: string): string | null {
  if (key.length === 1) {
    // Letters/digits/punctuation — accelerators expect uppercase letters.
    return key.toUpperCase()
  }
  const named: Record<string, string> = {
    ' ': 'Space',
    ArrowUp: 'Up',
    ArrowDown: 'Down',
    ArrowLeft: 'Left',
    ArrowRight: 'Right',
    Enter: 'Return',
    Tab: 'Tab',
    Backspace: 'Backspace',
    Delete: 'Delete'
  }
  if (named[key]) return named[key]
  if (/^F([1-9]|1[0-2])$/.test(key)) return key // F1–F12
  return null
}

/** Render an accelerator as a human-friendly, platform-aware string. */
function prettify(accelerator: string): string {
  if (!accelerator) return 'Not set'
  const symbols: Record<string, string> = isMac
    ? {
        CommandOrControl: '⌘',
        CmdOrCtrl: '⌘',
        Command: '⌘',
        Super: '⌘',
        Alt: '⌥',
        Option: '⌥',
        Shift: '⇧',
        Up: '↑',
        Down: '↓',
        Left: '←',
        Right: '→'
      }
    : {
        CommandOrControl: 'Ctrl',
        CmdOrCtrl: 'Ctrl',
        Command: 'Win',
        Super: 'Win',
        Alt: 'Alt',
        Option: 'Alt',
        Shift: 'Shift',
        Up: '↑',
        Down: '↓',
        Left: '←',
        Right: '→'
      }
  const tokens = accelerator.split('+').map((t) => symbols[t] ?? t)
  return isMac ? tokens.join('') : tokens.join(' + ')
}
