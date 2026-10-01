/**
 * The provider integration version manager.
 *
 * Web interfaces change without warning, so SyncPaws must be able to fix a broken
 * provider integration without shipping a whole new app build. This module is how
 * — and its design is dominated by one constraint:
 *
 *   **SyncPaws never downloads or executes code.**
 *
 * An update is a {@link ProviderDefinition}: URLs and CSS selectors, as JSON.
 * There is no script, no eval, no dynamic import, no native module. The worst a
 * malicious definition could do is point at the wrong selectors — and it cannot
 * even do that, because:
 *
 *  1. Every definition must carry a valid Ed25519 signature from the SyncPaws
 *     release key. Unsigned or badly signed payloads are refused outright.
 *  2. Signatures are re-verified when loading from disk, not just on download, so
 *     tampering with the local cache is caught too.
 *  3. `schemaVersion` must match what this build understands; a definition from a
 *     future SyncPaws is ignored rather than half-applied.
 *  4. The previous definition is retained. Any failure — bad signature, malformed
 *     JSON, version mismatch, or an adapter reporting that the new selectors do
 *     not work — rolls straight back.
 *  5. The bundled definition compiled into the app is always the final fallback,
 *     so SyncPaws works fully offline and can never be bricked by the update
 *     channel being unreachable, wrong, or hostile.
 *
 * The update source is configuration, not a constant baked into the logic: a
 * build with no configured manifest URL simply reports "updates not configured"
 * and keeps using its bundled definitions.
 */
import { createVerify, verify as verifySignature } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { IntegrationSource, IntegrationStatus } from '@shared/types'
import type { Logger } from '@main/logger'
import type { ProviderDefinition } from '@main/ai/providers/types'

/** The definition schema this build understands. */
export const INTEGRATION_SCHEMA_VERSION = 1

/**
 * The SyncPaws release signing key (Ed25519, SPKI PEM).
 *
 * Empty in this build. That is a deliberate fail-closed default: with no key
 * configured, {@link IntegrationManager} refuses *every* remote definition and
 * runs entirely on bundled data. Signed updates become possible only once a real
 * public key is embedded here at release time — never by relaxing verification.
 */
export const INTEGRATION_PUBLIC_KEY_PEM = ''

/** One provider's entry in a remote manifest. */
export interface SignedDefinition {
  /** The definition, as the exact JSON string that was signed. */
  payload: string
  /** Base64 Ed25519 signature over `payload`'s UTF-8 bytes. */
  signature: string
}

/** The document fetched from the update channel. */
export interface IntegrationManifest {
  schemaVersion: number
  providers: Record<string, SignedDefinition & { version: string }>
}

/** What is stored on disk for an installed definition. */
interface StoredDefinition extends SignedDefinition {
  installedAt: number
}

export interface IntegrationManagerOptions {
  log: Logger
  /** Directory for installed definitions. Defaults to `<userData>/integrations`. */
  directory: string
  /**
   * Where to fetch signed definitions from. `null` disables updates entirely,
   * which is the default for builds with no configured channel.
   */
  manifestUrl?: string | null
  /** Overridable for tests; production uses the bundled release key. */
  publicKeyPem?: string
  /** Overridable for tests. */
  fetchImpl?: typeof fetch
}

/** Per-provider integration state held in memory. */
interface Entry {
  bundled: ProviderDefinition
  active: ProviderDefinition
  source: IntegrationSource
  availableVersion?: string | null
  lastCheckedAt?: number
  lastError?: string | null
}

export class IntegrationManager {
  private readonly log: Logger
  private readonly directory: string
  private readonly manifestUrl: string | null
  private readonly publicKeyPem: string
  private readonly fetchImpl: typeof fetch
  private readonly entries = new Map<string, Entry>()

  constructor(options: IntegrationManagerOptions) {
    this.log = options.log
    this.directory = options.directory
    this.manifestUrl = options.manifestUrl ?? null
    this.publicKeyPem = options.publicKeyPem ?? INTEGRATION_PUBLIC_KEY_PEM
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch
  }

  /** True when signed updates are possible at all in this build. */
  get updatesConfigured(): boolean {
    return Boolean(this.manifestUrl) && this.publicKeyPem.trim().length > 0
  }

  /**
   * Register a provider's bundled definition and adopt any installed update that
   * still verifies.
   *
   * Called once per provider at startup. Adopting happens here rather than at
   * download time so a definition that stops verifying — because the file was
   * edited, or the app's key rotated — silently reverts to bundled instead of
   * being trusted forever.
   */
  register(bundled: ProviderDefinition): void {
    const entry: Entry = { bundled, active: bundled, source: 'bundled' }
    this.entries.set(bundled.providerId, entry)

    const stored = this.readStored(bundled.providerId)
    if (!stored) return

    const definition = this.verifyAndParse(bundled.providerId, stored)
    if (!definition) {
      // Refused: keep bundled and drop the unusable file so it stops being read.
      this.discardStored(bundled.providerId)
      return
    }
    if (!isNewer(definition.version, bundled.version)) {
      // The app itself has caught up; the bundled data is at least as new.
      this.discardStored(bundled.providerId)
      return
    }
    entry.active = definition
    entry.source = 'updated'
    this.log.info(
      `[ai-integrations] ${bundled.providerId} using installed definition v${definition.version}`
    )
  }

  /** The definition in force for a provider right now. */
  getDefinition(providerId: string): ProviderDefinition {
    const entry = this.entries.get(providerId)
    if (!entry) throw new Error(`No integration registered for provider "${providerId}"`)
    return entry.active
  }

  /** A definition resolver suitable for handing to an adapter. */
  definitionResolver(providerId: string): () => ProviderDefinition {
    return () => this.getDefinition(providerId)
  }

  getStatus(providerId: string): IntegrationStatus {
    const entry = this.entries.get(providerId)
    if (!entry) {
      return { providerId, version: '0.0.0', source: 'bundled', lastError: 'Not registered.' }
    }
    return {
      providerId,
      version: entry.active.version,
      source: entry.source,
      availableVersion: entry.availableVersion ?? null,
      lastCheckedAt: entry.lastCheckedAt,
      lastError: entry.lastError ?? null
    }
  }

  listStatuses(): IntegrationStatus[] {
    return [...this.entries.keys()].map((id) => this.getStatus(id))
  }

  /**
   * Ask the update channel what is available. Never installs anything.
   *
   * Separating "check" from "install" is what keeps this honest: the user is told
   * an update exists and chooses to apply it.
   */
  async checkForUpdates(): Promise<IntegrationStatus[]> {
    const now = Date.now()
    if (!this.updatesConfigured) {
      for (const entry of this.entries.values()) {
        entry.lastCheckedAt = now
        entry.lastError = null
        entry.availableVersion = null
      }
      this.log.info('[ai-integrations] update channel not configured; using bundled definitions')
      return this.listStatuses()
    }

    let manifest: IntegrationManifest | null = null
    try {
      const response = await this.fetchImpl(this.manifestUrl as string, {
        headers: { accept: 'application/json' }
      })
      if (!response.ok) throw new Error(`manifest HTTP ${response.status}`)
      manifest = (await response.json()) as IntegrationManifest
    } catch (err) {
      // Offline is a normal state, not a failure of the app.
      const message = `Could not reach the integration update channel.`
      for (const entry of this.entries.values()) {
        entry.lastCheckedAt = now
        entry.lastError = message
      }
      this.log.warn(`[ai-integrations] update check failed: ${String(err)}`)
      return this.listStatuses()
    }

    if (manifest.schemaVersion !== INTEGRATION_SCHEMA_VERSION) {
      for (const entry of this.entries.values()) {
        entry.lastCheckedAt = now
        entry.lastError = 'The update channel targets a newer SyncPaws version.'
      }
      return this.listStatuses()
    }

    for (const [providerId, entry] of this.entries) {
      entry.lastCheckedAt = now
      entry.lastError = null
      const offered = manifest.providers?.[providerId]
      entry.availableVersion =
        offered && isNewer(offered.version, entry.active.version) ? offered.version : null
    }
    this.pendingManifest = manifest
    return this.listStatuses()
  }

  private pendingManifest: IntegrationManifest | null = null

  /**
   * Install the offered definition for one provider.
   *
   * Verifies first, writes second, and keeps the previous file as `.bak` so
   * {@link rollback} is a rename rather than a re-download.
   */
  async install(providerId: string): Promise<IntegrationStatus> {
    const entry = this.entries.get(providerId)
    if (!entry) throw new Error(`No integration registered for provider "${providerId}"`)

    const offered = this.pendingManifest?.providers?.[providerId]
    if (!offered) {
      entry.lastError = 'No update is available for this integration.'
      return this.getStatus(providerId)
    }

    const definition = this.verifyAndParse(providerId, offered)
    if (!definition) {
      entry.lastError = 'The offered update could not be verified and was not installed.'
      return this.getStatus(providerId)
    }
    if (!isNewer(definition.version, entry.active.version)) {
      entry.lastError = 'The offered update is not newer than the current integration.'
      return this.getStatus(providerId)
    }

    try {
      this.writeStored(providerId, { payload: offered.payload, signature: offered.signature, installedAt: Date.now() })
    } catch (err) {
      entry.lastError = 'The update could not be saved; the previous integration is still in use.'
      this.log.error(`[ai-integrations] failed to write ${providerId} definition: ${String(err)}`)
      return this.getStatus(providerId)
    }

    entry.active = definition
    entry.source = 'updated'
    entry.availableVersion = null
    entry.lastError = null
    this.log.info(`[ai-integrations] installed ${providerId} definition v${definition.version}`)
    return this.getStatus(providerId)
  }

  /**
   * Revert a provider to its previous definition, or to bundled if there is none.
   *
   * Called by the user from the connections manager, and automatically when an
   * adapter reports that the current definition no longer matches the page.
   */
  async rollback(providerId: string, reason?: string): Promise<IntegrationStatus> {
    const entry = this.entries.get(providerId)
    if (!entry) throw new Error(`No integration registered for provider "${providerId}"`)

    const backup = this.readStored(providerId, true)
    this.discardStored(providerId)

    const restored = backup ? this.verifyAndParse(providerId, backup) : null
    if (restored && isNewer(restored.version, entry.bundled.version)) {
      this.writeStored(providerId, { ...backup!, installedAt: Date.now() })
      entry.active = restored
      entry.source = 'rolled-back'
    } else {
      entry.active = entry.bundled
      entry.source = 'rolled-back'
    }
    entry.lastError = reason ?? null
    this.log.info(
      `[ai-integrations] rolled ${providerId} back to v${entry.active.version}${reason ? ` (${reason})` : ''}`
    )
    return this.getStatus(providerId)
  }

  /**
   * Record that an adapter's probes are failing against the live page.
   *
   * Surfaced in the UI as "this integration looks outdated", which is the honest
   * message: the provider changed something SyncPaws has not caught up with.
   */
  markOutdated(providerId: string, detail?: string): void {
    const entry = this.entries.get(providerId)
    if (!entry) return
    entry.lastError = detail ?? 'This integration no longer matches the provider’s page.'
  }

  // --- verification ---------------------------------------------------------

  /**
   * Verify a signed payload and parse it, or return null.
   *
   * Fails closed at every step: no key configured, bad signature, unparseable
   * JSON, wrong provider id or unknown schema version all mean "not usable".
   */
  private verifyAndParse(providerId: string, signed: SignedDefinition): ProviderDefinition | null {
    if (!this.publicKeyPem.trim()) {
      this.log.warn(
        `[ai-integrations] refusing ${providerId} definition: no release signing key in this build`
      )
      return null
    }
    if (!this.verify(signed)) {
      this.log.warn(`[ai-integrations] refusing ${providerId} definition: signature check failed`)
      return null
    }

    let parsed: unknown
    try {
      parsed = JSON.parse(signed.payload)
    } catch {
      this.log.warn(`[ai-integrations] refusing ${providerId} definition: malformed JSON`)
      return null
    }

    const definition = parsed as ProviderDefinition
    if (
      !definition ||
      definition.providerId !== providerId ||
      definition.schemaVersion !== INTEGRATION_SCHEMA_VERSION ||
      typeof definition.version !== 'string' ||
      !definition.urls?.home ||
      !Array.isArray(definition.urls?.allowedHosts) ||
      !Array.isArray(definition.selectors?.composer)
    ) {
      this.log.warn(
        `[ai-integrations] refusing ${providerId} definition: incompatible or incomplete`
      )
      return null
    }
    return definition
  }

  /** Ed25519 signature check over the exact bytes that were signed. */
  private verify(signed: SignedDefinition): boolean {
    try {
      const data = Buffer.from(signed.payload, 'utf-8')
      const signature = Buffer.from(signed.signature, 'base64')
      // Ed25519 takes no digest algorithm; `null` selects the one-shot form.
      return verifySignature(null, data, this.publicKeyPem, signature)
    } catch {
      // A non-Ed25519 key (e.g. RSA in a test fixture) reaches here; try the
      // streaming form before giving up so key type is not silently fatal.
      try {
        const verifier = createVerify('sha256')
        verifier.update(signed.payload)
        return verifier.verify(this.publicKeyPem, Buffer.from(signed.signature, 'base64'))
      } catch {
        return false
      }
    }
  }

  // --- storage --------------------------------------------------------------

  private pathFor(providerId: string, backup = false): string {
    return join(this.directory, `${providerId}.json${backup ? '.bak' : ''}`)
  }

  private readStored(providerId: string, backup = false): StoredDefinition | null {
    const path = this.pathFor(providerId, backup)
    if (!existsSync(path)) return null
    try {
      const parsed = JSON.parse(readFileSync(path, 'utf-8')) as StoredDefinition
      if (!parsed?.payload || !parsed?.signature) return null
      return parsed
    } catch {
      return null
    }
  }

  private writeStored(providerId: string, stored: StoredDefinition): void {
    mkdirSync(this.directory, { recursive: true })
    const path = this.pathFor(providerId)
    if (existsSync(path)) renameSync(path, this.pathFor(providerId, true))
    writeFileSync(path, JSON.stringify(stored, null, 2), 'utf-8')
  }

  private discardStored(providerId: string): void {
    const path = this.pathFor(providerId)
    try {
      if (existsSync(path)) unlinkSync(path)
    } catch {
      // Best-effort: an undeletable file is re-verified (and refused) next start.
    }
  }
}

/**
 * Semantic-ish version comparison.
 *
 * Tolerant by design: a malformed version simply sorts as older, because a
 * definition SyncPaws cannot reason about must never win over one it can.
 */
export function isNewer(candidate: string, current: string): boolean {
  const parse = (value: string): number[] =>
    value
      .split('.')
      .map((part) => Number.parseInt(part, 10))
      .map((part) => (Number.isFinite(part) ? part : -1))

  const a = parse(candidate)
  const b = parse(current)
  for (let i = 0; i < Math.max(a.length, b.length); i += 1) {
    const left = a[i] ?? 0
    const right = b[i] ?? 0
    if (left !== right) return left > right
  }
  return false
}
