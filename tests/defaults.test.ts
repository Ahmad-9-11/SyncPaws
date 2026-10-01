import { describe, expect, it } from 'vitest'
import {
  createDefaultConfig,
  DEFAULT_SHORTCUT,
  PLATFORM_META,
  PLATFORM_META_LIST
} from '@shared/defaults'
import { PLATFORM_IDS } from '@shared/types'

describe('createDefaultConfig', () => {
  it('produces the documented defaults', () => {
    const cfg = createDefaultConfig()
    expect(cfg.shortcut).toBe(DEFAULT_SHORTCUT)
    expect(cfg.launchOnStartup).toBe(false)
    expect(cfg.theme).toBe('auto')
    expect(cfg.focusMode).toBe(false)
    expect(cfg.mascotEnabled).toBe(true)
    expect(cfg.recentContactsLimit).toBe(8)
    expect(cfg.contactPreferences).toEqual({})
  })

  it('enables exactly the "full" platforms and disables the stubs', () => {
    const cfg = createDefaultConfig()
    for (const id of PLATFORM_IDS) {
      expect(cfg.platforms[id].enabled).toBe(PLATFORM_META[id].maturity === 'full')
    }
    expect(cfg.platforms.whatsapp.enabled).toBe(true)
    expect(cfg.platforms.instagram.enabled).toBe(true)
    expect(cfg.platforms.telegram.enabled).toBe(true)
    expect(cfg.platforms.discord.enabled).toBe(false)
    expect(cfg.platforms.slack.enabled).toBe(false)
  })

  it('returns a fresh, independent object each call', () => {
    const a = createDefaultConfig()
    const b = createDefaultConfig()
    expect(a).not.toBe(b)
    expect(a).toEqual(b)
    // Mutating one must not bleed into another (no shared nested references).
    a.platforms.whatsapp.enabled = false
    a.contactPreferences['x'] = 'slack'
    expect(b.platforms.whatsapp.enabled).toBe(true)
    expect(b.contactPreferences).toEqual({})
  })

  it('has a config entry for every known platform', () => {
    const cfg = createDefaultConfig()
    expect(Object.keys(cfg.platforms).sort()).toEqual([...PLATFORM_IDS].sort())
  })
})

describe('DEFAULT_SHORTCUT', () => {
  it('is the documented cross-platform accelerator', () => {
    expect(DEFAULT_SHORTCUT).toBe('CommandOrControl+Shift+K')
  })
})

describe('PLATFORM_META', () => {
  it('has one entry per platform id, self-consistent on id', () => {
    for (const id of PLATFORM_IDS) {
      expect(PLATFORM_META[id].id).toBe(id)
    }
  })

  it('uses a persist: partition and a hex brand colour for every platform', () => {
    for (const id of PLATFORM_IDS) {
      expect(PLATFORM_META[id].sessionPartition).toMatch(/^persist:/)
      expect(PLATFORM_META[id].color).toMatch(/^#[0-9a-fA-F]{6}$/)
      expect(PLATFORM_META[id].webUrl).toMatch(/^https:\/\//)
    }
  })

  it('gives every platform a unique session partition (isolated logins)', () => {
    const partitions = PLATFORM_IDS.map((id) => PLATFORM_META[id].sessionPartition)
    expect(new Set(partitions).size).toBe(partitions.length)
  })

  it('marks WhatsApp/Instagram/Telegram full and Discord/Slack stub', () => {
    expect(PLATFORM_META.whatsapp.maturity).toBe('full')
    expect(PLATFORM_META.instagram.maturity).toBe('full')
    expect(PLATFORM_META.telegram.maturity).toBe('full')
    expect(PLATFORM_META.discord.maturity).toBe('stub')
    expect(PLATFORM_META.slack.maturity).toBe('stub')
  })
})

describe('PLATFORM_META_LIST', () => {
  it('mirrors PLATFORM_IDS in order and length', () => {
    expect(PLATFORM_META_LIST.map((m) => m.id)).toEqual([...PLATFORM_IDS])
  })
})
