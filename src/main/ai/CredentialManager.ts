/**
 * CredentialManager — Secure storage and retrieval of AI provider API keys.
 *
 * Encrypts keys via Electron's built-in `safeStorage` API before storing as BLOBs
 * in SQLite. Decrypts keys strictly in the main process at the moment of an outbound
 * API call, holding the decrypted key in memory only for the duration of that call.
 *
 * Keys NEVER touch the renderer process or localStorage.
 */
import type { ConversationStore } from './ConversationStore'
import { logger } from '@main/logger'

const log = logger.scoped('credential-manager')

function getSafeStorage(): any {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const electron = require('electron')
    if (electron && typeof electron === 'object' && electron.safeStorage) {
      return electron.safeStorage
    }
  } catch {
    // running in test / non-electron environment
  }
  return null
}

export class CredentialManager {
  private readonly store: ConversationStore

  constructor(store: ConversationStore) {
    this.store = store
  }

  /**
   * Encrypts and persists an API key for a provider.
   */
  async setKey(providerId: string, apiKey: string, label?: string): Promise<void> {
    const trimmed = apiKey.trim()
    if (!trimmed) {
      throw new Error('API key cannot be empty.')
    }

    const storage = getSafeStorage()
    let encrypted: Buffer
    if (storage?.isEncryptionAvailable && storage.isEncryptionAvailable()) {
      encrypted = storage.encryptString(trimmed)
    } else {
      // Fallback for non-Electron test environments (prefixed to distinguish)
      log.warn('safeStorage encryption unavailable, using fallback buffer')
      encrypted = Buffer.from(`fallback:${Buffer.from(trimmed, 'utf-8').toString('base64')}`, 'utf-8')
    }

    this.store.saveCredential(providerId, encrypted, label)
    log.info('Saved credential for provider', {
      providerId,
      maskedKey: this.maskKey(trimmed)
    })
  }

  /**
   * Retrieves and decrypts the API key for a provider.
   * Returns null if not configured.
   */
  async getKey(providerId: string): Promise<string | null> {
    const cred = this.store.getCredential(providerId)
    if (!cred) return null

    try {
      const storage = getSafeStorage()
      if (storage?.isEncryptionAvailable && storage.isEncryptionAvailable()) {
        const text = storage.decryptString(cred.encryptedKey)
        return text
      } else {
        const raw = cred.encryptedKey.toString('utf-8')
        if (raw.startsWith('fallback:')) {
          const b64 = raw.slice(9)
          return Buffer.from(b64, 'base64').toString('utf-8')
        }
        return storage?.decryptString ? storage.decryptString(cred.encryptedKey) : raw
      }
    } catch (err) {
      log.error('Failed to decrypt credential for provider', { providerId, err: String(err) })
      return null
    }
  }

  /**
   * Checks if an API key exists for a provider without decrypting it.
   */
  hasKey(providerId: string): boolean {
    return this.store.getCredential(providerId) !== null
  }

  /**
   * Returns all connected provider IDs.
   */
  listConnected(): string[] {
    return this.store.listCredentials().map((c) => c.providerId)
  }

  /**
   * Removes a provider's credential from persistent storage.
   */
  async deleteKey(providerId: string): Promise<void> {
    this.store.deleteCredential(providerId)
    log.info('Deleted credential for provider', { providerId })
  }

  /**
   * Helper to mask an API key for safe diagnostics logging.
   */
  maskKey(key: string): string {
    if (!key) return ''
    if (key.length <= 6) return '••••'
    return `••••••••${key.slice(-4)}`
  }
}
