/**
 * ConversationStore — local SQLite persistence for SyncPaws conversations, memory
 * and provider bookkeeping.
 *
 * Pure-WASM `sql.js`, so there is no native build step on any platform, and the
 * whole database is one file in the user's app-data directory. Nothing here talks
 * to a network; the user's conversations and memory never leave the machine.
 *
 * Schema (v2):
 *   - `ai_conversations`          one row per conversation, including its memory
 *   - `ai_messages`              every turn, attributed to the provider that gave it
 *   - `ai_conversation_providers` which provider thread each conversation maps to
 *   - `ai_global_memory`         facts that outlive a single conversation
 *   - `ai_provider_connections`  when a provider was first connected / last verified
 *   - `ai_provider_credentials`  encrypted API keys for the optional API transport
 *   - `ai_meta`                  schema version and migration bookkeeping
 *
 * Upgrading from v1 is additive and non-destructive: columns are added, existing
 * rows are kept, and the old `summary` / `decisions_json` fields are *folded into*
 * structured memory rather than dropped. A user who had conversations before this
 * release keeps every one of them, with their summaries and decisions intact.
 *
 * Every write persists immediately — a crash must never cost the user a message.
 */
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs'
import { app } from 'electron'
import initSqlJs, { type Database as SqlDatabase, type SqlValue } from 'sql.js'
import type {
  AiAttachment,
  AiConversation,
  AiConversationDetail,
  AiConversationSummary,
  AiMessage,
  ConversationMemory,
  GlobalMemoryEntry,
  MemoryCategory,
  ProviderSessionLink
} from '@shared/types'
import { emptyConversationMemory } from '@shared/types'
import { logger } from '@main/logger'

const log = logger.scoped('conversation-store')

/** The schema version this build writes. */
export const SCHEMA_VERSION = 3

/**
 * Read back a stored attachment list.
 *
 * Tolerant by design: a hand-edited or half-written row must cost the user their
 * file chips, not their whole conversation history — so anything unparseable
 * resolves to "no attachments" rather than throwing out of `getMessages`.
 */
function parseAttachments(raw: string | null | undefined): AiAttachment[] | null {
  if (!raw) return null
  try {
    const parsed = JSON.parse(raw) as unknown
    if (!Array.isArray(parsed)) return null
    const files = parsed.filter(
      (entry): entry is AiAttachment =>
        Boolean(entry) &&
        typeof entry === 'object' &&
        typeof (entry as AiAttachment).name === 'string' &&
        typeof (entry as AiAttachment).url === 'string'
    )
    return files.length ? files : null
  } catch {
    return null
  }
}

export interface StoredCredential {
  providerId: string
  encryptedKey: Buffer
  connectedAt: number
  label?: string
}

/** When a provider was first connected and last seen working. */
export interface StoredProviderConnection {
  providerId: string
  connectedAt: number
  lastVerifiedAt: number
}

function getUserDataDir(): string {
  try {
    if (app?.getPath) {
      return app.getPath('userData')
    }
  } catch {
    // running in test / non-electron environment
  }
  return join(process.cwd(), '.syncpaws-data')
}

let SQL_PROMISE: ReturnType<typeof initSqlJs> | null = null
function getSqlPromise(): ReturnType<typeof initSqlJs> {
  if (!SQL_PROMISE) {
    SQL_PROMISE = initSqlJs()
  }
  return SQL_PROMISE
}

export class ConversationStore {
  private db!: SqlDatabase
  private readonly dbPath: string
  private isMemory = false

  private constructor(dbPath: string, db: SqlDatabase, isMemory: boolean) {
    this.dbPath = dbPath
    this.db = db
    this.isMemory = isMemory
  }

  /**
   * Async factory: loads (or creates) the database file and migrates it to
   * {@link SCHEMA_VERSION}.
   *
   * Named rather than numbered: the version moves, and a comment that spells it
   * out is a comment that is wrong the next time it does.
   */
  static async create(customDbPath?: string): Promise<ConversationStore> {
    const SQL = await getSqlPromise()

    let dbPath: string
    let isMemory = false

    if (customDbPath === ':memory:') {
      dbPath = ':memory:'
      isMemory = true
    } else if (customDbPath) {
      dbPath = customDbPath
    } else {
      const userDataDir = getUserDataDir()
      mkdirSync(userDataDir, { recursive: true })
      dbPath = join(userDataDir, 'syncpaws-ai.db')
    }

    let db: SqlDatabase
    if (!isMemory && existsSync(dbPath)) {
      try {
        const fileBuffer = readFileSync(dbPath)
        db = new SQL.Database(fileBuffer)
      } catch (err) {
        log.warn('Could not read existing database file, creating fresh', { err: String(err) })
        db = new SQL.Database()
      }
    } else {
      db = new SQL.Database()
    }

    const store = new ConversationStore(dbPath, db, isMemory)
    store.initSchema()
    store.migrate()
    return store
  }

  private initSchema(): void {
    this.db.run(`
      PRAGMA foreign_keys = ON;

      CREATE TABLE IF NOT EXISTS ai_conversations (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        system_instructions TEXT,
        summary TEXT,
        decisions_json TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS ai_messages (
        id TEXT PRIMARY KEY,
        conversation_id TEXT NOT NULL REFERENCES ai_conversations(id) ON DELETE CASCADE,
        role TEXT NOT NULL CHECK (role IN ('user', 'assistant', 'system')),
        content TEXT NOT NULL,
        provider_id TEXT,
        model_id TEXT,
        created_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS ai_provider_credentials (
        provider_id TEXT PRIMARY KEY,
        encrypted_key BLOB NOT NULL,
        connected_at INTEGER NOT NULL,
        label TEXT
      );

      CREATE TABLE IF NOT EXISTS ai_conversation_providers (
        conversation_id TEXT NOT NULL REFERENCES ai_conversations(id) ON DELETE CASCADE,
        provider_id TEXT NOT NULL,
        external_conversation_id TEXT,
        first_used_at INTEGER NOT NULL,
        last_used_at INTEGER NOT NULL,
        message_count INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (conversation_id, provider_id)
      );

      CREATE TABLE IF NOT EXISTS ai_global_memory (
        id TEXT PRIMARY KEY,
        category TEXT NOT NULL,
        text TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        source_provider_id TEXT,
        learned_in_conversation_id TEXT
      );

      CREATE TABLE IF NOT EXISTS ai_provider_connections (
        provider_id TEXT PRIMARY KEY,
        connected_at INTEGER NOT NULL,
        last_verified_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS ai_meta (
        key TEXT PRIMARY KEY,
        value TEXT
      );

      CREATE INDEX IF NOT EXISTS idx_ai_messages_conv_created
        ON ai_messages(conversation_id, created_at ASC);

      CREATE INDEX IF NOT EXISTS idx_ai_conv_updated
        ON ai_conversations(updated_at DESC);

      CREATE INDEX IF NOT EXISTS idx_ai_global_memory_category
        ON ai_global_memory(category, created_at DESC);
    `)

    // v2 columns, added in place so existing rows survive untouched.
    this.addColumn('ai_conversations', 'active_provider_id', 'TEXT')
    this.addColumn('ai_conversations', 'active_model_id', 'TEXT')
    this.addColumn('ai_conversations', 'memory_json', 'TEXT')
    this.addColumn('ai_messages', 'handoff_from', 'TEXT')

    // v3: the files a turn offered, as JSON. Stored beside the message rather
    // than in its own table — they are only ever read back with it.
    this.addColumn('ai_messages', 'attachments_json', 'TEXT')

    this.persist()
    log.info('ConversationStore ready', { dbPath: this.dbPath, schema: SCHEMA_VERSION })
  }

  /** True when a column already exists, so `ALTER TABLE` is only run once. */
  private addColumn(table: string, column: string, type: string): void {
    const info = this.db.exec(`PRAGMA table_info(${table})`)
    const existing = new Set<string>()
    for (const result of info) {
      const nameIndex = result.columns.indexOf('name')
      for (const row of result.values) existing.add(String(row[nameIndex]))
    }
    if (existing.has(column)) return
    this.db.run(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`)
  }

  /**
   * Bring a v1 database forward.
   *
   * Deliberately conservative: it *adds* structure derived from what is already
   * there and never deletes or rewrites a user's messages. The legacy `summary`
   * and `decisions_json` columns are left in place after being folded into
   * memory, so a downgrade would still find them.
   */
  private migrate(): void {
    const from = Number.parseInt(this.getMeta('schema_version') ?? '1', 10)
    if (from >= SCHEMA_VERSION) return

    log.info('Migrating AI database', { from, to: SCHEMA_VERSION })

    const rows = this.db.exec(
      `SELECT id, summary, decisions_json, memory_json FROM ai_conversations`
    )
    for (const result of rows) {
      const index = (name: string): number => result.columns.indexOf(name)
      for (const row of result.values) {
        const id = String(row[index('id')])
        // Already migrated (or created new) — leave it alone.
        if (row[index('memory_json')]) continue

        const memory = emptyConversationMemory()
        const summary = row[index('summary')]
        if (typeof summary === 'string' && summary.trim()) {
          memory.summaries.push({
            id: randomUUID(),
            text: summary.trim(),
            createdAt: Date.now(),
            messageCount: 0
          })
        }
        const decisionsRaw = row[index('decisions_json')]
        if (typeof decisionsRaw === 'string') {
          try {
            const decisions = JSON.parse(decisionsRaw) as unknown
            if (Array.isArray(decisions)) {
              for (const decision of decisions) {
                if (typeof decision !== 'string' || !decision.trim()) continue
                memory.importantDecisions.push({
                  id: randomUUID(),
                  text: decision.trim(),
                  createdAt: Date.now()
                })
              }
            }
          } catch {
            // A corrupt legacy field must not block the migration.
          }
        }

        this.db.run(`UPDATE ai_conversations SET memory_json = ? WHERE id = ?`, [
          JSON.stringify(memory),
          id
        ])
        this.backfillProviderHistory(id)
      }
    }

    this.setMeta('schema_version', String(SCHEMA_VERSION))
    this.persist()
    log.info('Migration complete', { conversations: rows[0]?.values.length ?? 0 })
  }

  /**
   * Reconstruct which providers took part in an old conversation, and which one
   * was last active, from the messages themselves.
   */
  private backfillProviderHistory(conversationId: string): void {
    const stmt = this.db.prepare(
      `SELECT provider_id, MIN(created_at) AS first_at, MAX(created_at) AS last_at, COUNT(*) AS turns
       FROM ai_messages
       WHERE conversation_id = ? AND provider_id IS NOT NULL
       GROUP BY provider_id
       ORDER BY first_at ASC`
    )
    stmt.bind([conversationId])
    let lastProvider: string | null = null
    let lastAt = 0
    while (stmt.step()) {
      const row = stmt.getAsObject() as {
        provider_id: string
        first_at: number
        last_at: number
        turns: number
      }
      this.db.run(
        `INSERT OR REPLACE INTO ai_conversation_providers
           (conversation_id, provider_id, external_conversation_id, first_used_at, last_used_at, message_count)
         VALUES (?, ?, NULL, ?, ?, ?)`,
        [conversationId, row.provider_id, row.first_at, row.last_at, row.turns]
      )
      if (row.last_at >= lastAt) {
        lastAt = row.last_at
        lastProvider = row.provider_id
      }
    }
    stmt.free()

    if (lastProvider) {
      const model = this.db.exec(
        `SELECT model_id FROM ai_messages
         WHERE conversation_id = '${conversationId.replace(/'/g, "''")}' AND provider_id IS NOT NULL
         ORDER BY created_at DESC LIMIT 1`
      )
      const modelId = model[0]?.values[0]?.[0] ?? null
      this.db.run(
        `UPDATE ai_conversations SET active_provider_id = ?, active_model_id = ? WHERE id = ?`,
        [lastProvider, modelId as SqlValue, conversationId]
      )
    }
  }

  private persist(): void {
    if (this.isMemory || this.dbPath === ':memory:') return
    try {
      const binaryArray = this.db.export()
      writeFileSync(this.dbPath, Buffer.from(binaryArray))
    } catch (err) {
      log.error('Failed to write database to disk', { dbPath: this.dbPath, err: String(err) })
    }
  }

  // --- Meta -----------------------------------------------------------------

  getMeta(key: string): string | null {
    const stmt = this.db.prepare(`SELECT value FROM ai_meta WHERE key = ?`)
    stmt.bind([key])
    let value: string | null = null
    if (stmt.step()) value = (stmt.getAsObject().value as string | null) ?? null
    stmt.free()
    return value
  }

  setMeta(key: string, value: string | null): void {
    this.db.run(`INSERT OR REPLACE INTO ai_meta (key, value) VALUES (?, ?)`, [key, value])
    this.persist()
  }

  // --- Conversations --------------------------------------------------------

  createConversation(title: string, systemInstructions?: string): AiConversation {
    const id = randomUUID()
    const now = Date.now()
    const safeTitle = title.trim() || 'New Conversation'
    const memory = emptyConversationMemory()

    this.db.run(
      `INSERT INTO ai_conversations
         (id, title, system_instructions, summary, decisions_json, created_at, updated_at,
          active_provider_id, active_model_id, memory_json)
       VALUES (?, ?, ?, NULL, ?, ?, ?, NULL, NULL, ?)`,
      [id, safeTitle, systemInstructions ?? null, JSON.stringify([]), now, now, JSON.stringify(memory)]
    )
    this.persist()

    return {
      id,
      title: safeTitle,
      systemInstructions: systemInstructions ?? null,
      createdAt: now,
      updatedAt: now,
      activeProviderId: null,
      activeModelId: null,
      participants: [],
      memory,
      providerSessions: []
    }
  }

  /** The conversation without its messages — enough for context assembly. */
  getConversationMeta(id: string): AiConversation | null {
    const stmt = this.db.prepare(`SELECT * FROM ai_conversations WHERE id = ?`)
    stmt.bind([id])
    if (!stmt.step()) {
      stmt.free()
      return null
    }
    const row = stmt.getAsObject() as {
      id: string
      title: string
      system_instructions: string | null
      created_at: number
      updated_at: number
      active_provider_id: string | null
      active_model_id: string | null
      memory_json: string | null
    }
    stmt.free()

    const providerSessions = this.getProviderSessions(id)
    const memory = parseMemory(row.memory_json)
    return {
      id: row.id,
      title: row.title,
      systemInstructions: row.system_instructions,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      activeProviderId: row.active_provider_id,
      activeModelId: row.active_model_id,
      participants: providerSessions.map((link) => link.providerId),
      memory,
      providerSessions,
      summary: memory.summaries[0]?.text ?? null,
      decisions: memory.importantDecisions.map((d) => d.text)
    }
  }

  getConversation(id: string): AiConversationDetail | null {
    const meta = this.getConversationMeta(id)
    if (!meta) return null
    return { ...meta, messages: this.getMessages(id) }
  }

  listConversations(): AiConversationSummary[] {
    const stmt = this.db.prepare(`
      SELECT
        c.id,
        c.title,
        c.system_instructions,
        c.created_at,
        c.updated_at,
        c.active_provider_id,
        c.active_model_id,
        c.memory_json,
        (SELECT COUNT(*) FROM ai_messages m WHERE m.conversation_id = c.id) AS message_count,
        (SELECT m2.provider_id FROM ai_messages m2 WHERE m2.conversation_id = c.id ORDER BY m2.created_at DESC LIMIT 1) AS last_provider_id,
        (SELECT m2.model_id FROM ai_messages m2 WHERE m2.conversation_id = c.id ORDER BY m2.created_at DESC LIMIT 1) AS last_model_id,
        (SELECT SUBSTR(m3.content, 1, 90) FROM ai_messages m3 WHERE m3.conversation_id = c.id ORDER BY m3.created_at DESC LIMIT 1) AS last_message_snippet
      FROM ai_conversations c
      ORDER BY c.updated_at DESC
    `)

    const results: AiConversationSummary[] = []
    while (stmt.step()) {
      const row = stmt.getAsObject() as {
        id: string
        title: string
        system_instructions: string | null
        created_at: number
        updated_at: number
        active_provider_id: string | null
        active_model_id: string | null
        memory_json: string | null
        message_count: number
        last_provider_id: string | null
        last_model_id: string | null
        last_message_snippet: string | null
      }

      const providerSessions = this.getProviderSessions(row.id)
      results.push({
        id: row.id,
        title: row.title,
        systemInstructions: row.system_instructions,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
        activeProviderId: row.active_provider_id,
        activeModelId: row.active_model_id,
        participants: providerSessions.map((link) => link.providerId),
        memory: parseMemory(row.memory_json),
        providerSessions,
        messageCount: row.message_count ?? 0,
        lastProviderId: row.last_provider_id,
        lastModelId: row.last_model_id ?? undefined,
        lastMessageSnippet: row.last_message_snippet ?? undefined
      })
    }
    stmt.free()
    return results
  }

  deleteConversation(id: string): void {
    this.db.run(`DELETE FROM ai_messages WHERE conversation_id = ?`, [id])
    this.db.run(`DELETE FROM ai_conversation_providers WHERE conversation_id = ?`, [id])
    this.db.run(`DELETE FROM ai_conversations WHERE id = ?`, [id])
    this.persist()
  }

  updateConversation(
    id: string,
    updates: {
      title?: string
      systemInstructions?: string | null
      activeProviderId?: string | null
      activeModelId?: string | null
      memory?: ConversationMemory
      summary?: string
      decisions?: string[]
      /** Suppress the `updated_at` bump for background writes (e.g. summarising). */
      touch?: boolean
    }
  ): void {
    if (updates.summary !== undefined || updates.decisions !== undefined) {
      const current = this.getConversationMeta(id)
      if (current) {
        const mem = updates.memory ?? current.memory
        if (updates.summary !== undefined) {
          mem.summaries = [
            {
              id: randomUUID(),
              text: updates.summary,
              createdAt: Date.now(),
              messageCount: 0
            }
          ]
        }
        if (updates.decisions !== undefined) {
          mem.importantDecisions = updates.decisions.map((d) => ({
            id: randomUUID(),
            text: d,
            createdAt: Date.now()
          }))
        }
        updates.memory = mem
      }
    }

    const fields: string[] = []
    const values: SqlValue[] = []

    if (updates.touch !== false) {
      fields.push('updated_at = ?')
      values.push(Date.now())
    }
    if (updates.title !== undefined) {
      fields.push('title = ?')
      values.push(updates.title)
    }
    if (updates.systemInstructions !== undefined) {
      fields.push('system_instructions = ?')
      values.push(updates.systemInstructions)
    }
    if (updates.activeProviderId !== undefined) {
      fields.push('active_provider_id = ?')
      values.push(updates.activeProviderId)
    }
    if (updates.activeModelId !== undefined) {
      fields.push('active_model_id = ?')
      values.push(updates.activeModelId)
    }
    if (updates.memory !== undefined) {
      fields.push('memory_json = ?')
      values.push(JSON.stringify(updates.memory))
    }
    if (fields.length === 0) return

    values.push(id)
    this.db.run(`UPDATE ai_conversations SET ${fields.join(', ')} WHERE id = ?`, values)
    this.persist()
  }

  // --- Messages -------------------------------------------------------------

  addMessage(params: {
    conversationId: string
    role: 'user' | 'assistant' | 'system'
    content: string
    providerId?: string | null
    modelId?: string | null
    /** The provider that spoke before this turn, when this turn is a handoff. */
    handoffFrom?: string | null
    /** Files this turn offered for download, when it offered any. */
    attachments?: AiAttachment[] | null
  }): AiMessage {
    const id = randomUUID()
    const now = Date.now()
    const attachments = params.attachments?.length ? params.attachments : null

    this.db.run(
      `INSERT INTO ai_messages
         (id, conversation_id, role, content, provider_id, model_id, created_at, handoff_from, attachments_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id,
        params.conversationId,
        params.role,
        params.content,
        params.providerId ?? null,
        params.modelId ?? null,
        now,
        params.handoffFrom ?? null,
        attachments ? JSON.stringify(attachments) : null
      ]
    )

    this.db.run(`UPDATE ai_conversations SET updated_at = ? WHERE id = ?`, [
      now,
      params.conversationId
    ])
    this.persist()

    return {
      id,
      conversationId: params.conversationId,
      role: params.role,
      content: params.content,
      providerId: params.providerId ?? null,
      modelId: params.modelId ?? null,
      createdAt: now,
      handoffFrom: params.handoffFrom ?? null,
      attachments: attachments ?? null
    }
  }

  getMessages(conversationId: string): AiMessage[] {
    const stmt = this.db.prepare(`
      SELECT id, conversation_id, role, content, provider_id, model_id, created_at, handoff_from, attachments_json
      FROM ai_messages
      WHERE conversation_id = ?
      ORDER BY created_at ASC
    `)
    stmt.bind([conversationId])

    const messages: AiMessage[] = []
    while (stmt.step()) {
      const row = stmt.getAsObject() as {
        id: string
        conversation_id: string
        role: 'user' | 'assistant' | 'system'
        content: string
        provider_id: string | null
        model_id: string | null
        created_at: number
        handoff_from: string | null
        attachments_json: string | null
      }

      messages.push({
        id: row.id,
        conversationId: row.conversation_id,
        role: row.role,
        content: row.content,
        providerId: row.provider_id ?? null,
        modelId: row.model_id ?? null,
        createdAt: row.created_at,
        handoffFrom: row.handoff_from ?? null,
        attachments: parseAttachments(row.attachments_json)
      })
    }
    stmt.free()
    return messages
  }

  getMessageCount(conversationId: string): number {
    const stmt = this.db.prepare(
      `SELECT COUNT(*) as count FROM ai_messages WHERE conversation_id = ?`
    )
    stmt.bind([conversationId])
    let count = 0
    if (stmt.step()) {
      count = (stmt.getAsObject().count as number) ?? 0
    }
    stmt.free()
    return count
  }

  /** Full-text-ish local search across titles and message content. */
  searchConversations(query: string, limit = 30): AiConversationSummary[] {
    const needle = query.trim().toLowerCase()
    if (!needle) return this.listConversations().slice(0, limit)
    return this.listConversations()
      .filter(
        (conversation) =>
          conversation.title.toLowerCase().includes(needle) ||
          (conversation.lastMessageSnippet ?? '').toLowerCase().includes(needle) ||
          this.getMessages(conversation.id).some((message) =>
            message.content.toLowerCase().includes(needle)
          )
      )
      .slice(0, limit)
  }

  // --- Conversation ↔ provider thread mapping -------------------------------

  getProviderSessions(conversationId: string): ProviderSessionLink[] {
    const stmt = this.db.prepare(`
      SELECT provider_id, external_conversation_id, last_used_at, message_count
      FROM ai_conversation_providers
      WHERE conversation_id = ?
      ORDER BY first_used_at ASC
    `)
    stmt.bind([conversationId])
    const links: ProviderSessionLink[] = []
    while (stmt.step()) {
      const row = stmt.getAsObject() as {
        provider_id: string
        external_conversation_id: string | null
        last_used_at: number
        message_count: number
      }
      links.push({
        providerId: row.provider_id,
        externalConversationId: row.external_conversation_id,
        lastUsedAt: row.last_used_at,
        messageCount: row.message_count ?? 0
      })
    }
    stmt.free()
    return links
  }

  /**
   * Record that a provider handled a turn in a conversation.
   *
   * `externalConversationId` is only ever written, never cleared by a later call
   * that does not know it — losing a provider's thread id would silently turn
   * every following turn into a fresh thread with a full context re-send.
   */
  recordProviderTurn(params: {
    conversationId: string
    providerId: string
    externalConversationId?: string | null
  }): void {
    const now = Date.now()
    this.db.run(
      `INSERT INTO ai_conversation_providers
         (conversation_id, provider_id, external_conversation_id, first_used_at, last_used_at, message_count)
       VALUES (?, ?, ?, ?, ?, 1)
       ON CONFLICT(conversation_id, provider_id) DO UPDATE SET
         last_used_at = excluded.last_used_at,
         message_count = message_count + 1,
         external_conversation_id = COALESCE(excluded.external_conversation_id, external_conversation_id)`,
      [
        params.conversationId,
        params.providerId,
        params.externalConversationId ?? null,
        now,
        now
      ]
    )
    this.persist()
  }

  /** Forget a provider's thread mapping, e.g. after its local session is removed. */
  clearProviderThreads(providerId: string): void {
    this.db.run(
      `UPDATE ai_conversation_providers SET external_conversation_id = NULL WHERE provider_id = ?`,
      [providerId]
    )
    this.persist()
  }

  // --- Provider connections -------------------------------------------------

  recordProviderConnection(providerId: string): void {
    const now = Date.now()
    this.db.run(
      `INSERT INTO ai_provider_connections (provider_id, connected_at, last_verified_at)
       VALUES (?, ?, ?)
       ON CONFLICT(provider_id) DO UPDATE SET last_verified_at = excluded.last_verified_at`,
      [providerId, now, now]
    )
    this.persist()
  }

  getProviderConnection(providerId: string): StoredProviderConnection | null {
    const stmt = this.db.prepare(`SELECT * FROM ai_provider_connections WHERE provider_id = ?`)
    stmt.bind([providerId])
    if (!stmt.step()) {
      stmt.free()
      return null
    }
    const row = stmt.getAsObject() as {
      provider_id: string
      connected_at: number
      last_verified_at: number
    }
    stmt.free()
    return {
      providerId: row.provider_id,
      connectedAt: row.connected_at,
      lastVerifiedAt: row.last_verified_at
    }
  }

  deleteProviderConnection(providerId: string): void {
    this.db.run(`DELETE FROM ai_provider_connections WHERE provider_id = ?`, [providerId])
    this.persist()
  }

  // --- Global (cross-conversation) memory -----------------------------------

  addGlobalMemory(entry: {
    category: MemoryCategory
    text: string
    sourceProviderId?: string | null
    learnedInConversationId?: string | null
  }): GlobalMemoryEntry {
    const id = randomUUID()
    const now = Date.now()
    this.db.run(
      `INSERT INTO ai_global_memory
         (id, category, text, created_at, source_provider_id, learned_in_conversation_id)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [
        id,
        entry.category,
        entry.text,
        now,
        entry.sourceProviderId ?? null,
        entry.learnedInConversationId ?? null
      ]
    )
    this.persist()
    return {
      id,
      category: entry.category,
      text: entry.text,
      createdAt: now,
      sourceProviderId: entry.sourceProviderId ?? null,
      learnedInConversationId: entry.learnedInConversationId ?? null
    }
  }

  listGlobalMemory(): GlobalMemoryEntry[] {
    const stmt = this.db.prepare(
      `SELECT * FROM ai_global_memory ORDER BY category ASC, created_at DESC`
    )
    const entries: GlobalMemoryEntry[] = []
    while (stmt.step()) {
      const row = stmt.getAsObject() as {
        id: string
        category: string
        text: string
        created_at: number
        source_provider_id: string | null
        learned_in_conversation_id: string | null
      }
      entries.push({
        id: row.id,
        category: row.category as MemoryCategory,
        text: row.text,
        createdAt: row.created_at,
        sourceProviderId: row.source_provider_id,
        learnedInConversationId: row.learned_in_conversation_id
      })
    }
    stmt.free()
    return entries
  }

  deleteGlobalMemory(id: string): void {
    this.db.run(`DELETE FROM ai_global_memory WHERE id = ?`, [id])
    this.persist()
  }

  /** Erase every long-term memory entry. The "Clear All SyncPaws Memory" action. */
  clearGlobalMemory(): void {
    this.db.run(`DELETE FROM ai_global_memory`)
    this.persist()
  }

  /** Reset every conversation's structured memory, keeping the conversations. */
  clearAllConversationMemory(): void {
    this.db.run(`UPDATE ai_conversations SET memory_json = ?`, [
      JSON.stringify(emptyConversationMemory())
    ])
    this.persist()
  }

  /** Reset a single conversation's structured memory. */
  clearConversationMemory(conversationId: string): void {
    this.db.run(`UPDATE ai_conversations SET memory_json = ? WHERE id = ?`, [
      JSON.stringify(emptyConversationMemory()),
      conversationId
    ])
    this.persist()
  }

  /** Delete a single memory entry from a conversation. */
  deleteConversationMemoryEntry(
    conversationId: string,
    category: MemoryCategory | 'summaries',
    entryId: string
  ): void {
    const conv = this.getConversation(conversationId)
    if (!conv) return
    const mem = conv.memory
    if ((category as string) === 'summaries') {
      mem.summaries = mem.summaries.filter((s) => s.id !== entryId)
    } else if (Array.isArray(mem[category as MemoryCategory])) {
      mem[category as MemoryCategory] = (mem[category as MemoryCategory] as any[]).filter(
        (e) => e.id !== entryId
      )
    }
    this.updateConversation(conversationId, { memory: mem, touch: false })
  }

  // --- Credentials (optional API transport) ---------------------------------

  saveCredential(providerId: string, encryptedKey: Buffer, label?: string): void {
    const now = Date.now()
    const uintArray = new Uint8Array(encryptedKey)

    this.db.run(
      `INSERT OR REPLACE INTO ai_provider_credentials (provider_id, encrypted_key, connected_at, label)
       VALUES (?, ?, ?, ?)`,
      [providerId, uintArray, now, label ?? null]
    )
    this.persist()
  }

  getCredential(providerId: string): StoredCredential | null {
    const stmt = this.db.prepare(`SELECT * FROM ai_provider_credentials WHERE provider_id = ?`)
    stmt.bind([providerId])
    if (!stmt.step()) {
      stmt.free()
      return null
    }

    const row = stmt.getAsObject() as {
      provider_id: string
      encrypted_key: Uint8Array
      connected_at: number
      label: string | null
    }
    stmt.free()

    return {
      providerId: row.provider_id,
      encryptedKey: Buffer.from(row.encrypted_key),
      connectedAt: row.connected_at,
      label: row.label ?? undefined
    }
  }

  listCredentials(): StoredCredential[] {
    const stmt = this.db.prepare(
      `SELECT * FROM ai_provider_credentials ORDER BY connected_at ASC`
    )
    const list: StoredCredential[] = []
    while (stmt.step()) {
      const row = stmt.getAsObject() as {
        provider_id: string
        encrypted_key: Uint8Array
        connected_at: number
        label: string | null
      }
      list.push({
        providerId: row.provider_id,
        encryptedKey: Buffer.from(row.encrypted_key),
        connectedAt: row.connected_at,
        label: row.label ?? undefined
      })
    }
    stmt.free()
    return list
  }

  deleteCredential(providerId: string): void {
    this.db.run(`DELETE FROM ai_provider_credentials WHERE provider_id = ?`, [providerId])
    this.persist()
  }

  /** Move a credential to a new provider id, preserving the encrypted bytes. */
  renameCredential(fromProviderId: string, toProviderId: string): boolean {
    const existing = this.getCredential(fromProviderId)
    if (!existing) return false
    if (this.getCredential(toProviderId)) {
      // The destination already has a key; drop the stale duplicate rather than
      // overwrite something the user configured more recently.
      this.deleteCredential(fromProviderId)
      return false
    }
    this.saveCredential(toProviderId, existing.encryptedKey, existing.label)
    this.deleteCredential(fromProviderId)
    return true
  }

  close(): void {
    try {
      this.persist()
      this.db.close()
    } catch {
      // ignore
    }
  }
}

/**
 * Parse a stored memory blob, tolerating anything.
 *
 * A conversation must remain readable even if its memory record is missing or
 * corrupt — losing the memory is recoverable, losing the conversation is not.
 */
function parseMemory(raw: string | null): ConversationMemory {
  const base = emptyConversationMemory()
  if (!raw) return base
  try {
    const parsed = JSON.parse(raw) as Partial<ConversationMemory>
    return {
      userFacts: parsed.userFacts ?? base.userFacts,
      projectContext: parsed.projectContext ?? base.projectContext,
      importantDecisions: parsed.importantDecisions ?? base.importantDecisions,
      preferences: parsed.preferences ?? base.preferences,
      goals: parsed.goals ?? base.goals,
      unresolvedTasks: parsed.unresolvedTasks ?? base.unresolvedTasks,
      summaries: parsed.summaries ?? base.summaries,
      currentTask: parsed.currentTask ?? null
    }
  } catch {
    return base
  }
}
