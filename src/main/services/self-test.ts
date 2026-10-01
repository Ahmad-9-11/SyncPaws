/**
 * Live self-check against the user's own logged-in sessions.
 *
 * A DOM-driving app can only really be *proven* working against the real thing:
 * unit tests pin the pure logic, but nothing else tells you whether WhatsApp
 * renamed a class last week. This runs the shipped code path end to end —
 * `AppController.search` → adapters → ranking — and prints what it found, so a
 * regression shows up as a table of rows rather than a silent empty popup.
 *
 * Entirely env-gated and read-only by default:
 *   SYNCPAWS_SELFTEST="Basitt,nomiherex00"   queries to run (comma-separated)
 *   SYNCPAWS_SELFTEST_SEND=1                 also send one real message, but
 *                                            ONLY to a self-chat it discovers
 *                                            ("… (You)", Saved Messages); it
 *                                            never messages another person.
 *   SYNCPAWS_SELFTEST_EXIT=1                 quit when finished (CI-style run)
 */
import { app } from 'electron'
import type { PlatformRuntimeStatus, SearchResult, SendResult, SendTarget } from '@shared/types'
import { logger } from '../logger'
import { envFlag, envString } from '../env'

/** The slice of AppController the self-check drives. */
export interface SelfTestHost {
  warmEnabledPlatforms(): Promise<void>
  platformStatuses(): PlatformRuntimeStatus[]
  search(query: string): Promise<SearchResult[]>
  recentContacts(limit: number): Promise<SearchResult[]>
  sendText(req: { targets: SendTarget[]; text: string }): Promise<SendResult[]>
  getChatMessages?(req: { platformId: import('@shared/types').PlatformId; chatId: string; limit?: number }): Promise<import('@shared/types').ChatMessage[]>
  testAiProvider?(providerId: string, prompt: string): Promise<{ ok: boolean; reply?: string; error?: string }>
}

/** How long to give the web apps to restore their sessions before querying. */
const SETTLE_TIMEOUT_MS = 90_000
const SETTLE_POLL_MS = 1500

/** The message a `SYNCPAWS_SELFTEST_SEND=1` run puts in the user's own chat. */
const PROBE_TEXT = 'SyncPaws self-test ✔'

/**
 * Rows that are the user talking to themselves — the only safe place to prove
 * the send path for real. WhatsApp marks its own chat "(You)"; Telegram calls
 * it Saved Messages.
 */
const SELF_CHAT = /\(you\)|^saved messages$|^message yourself$/i

const log = logger.scoped('selftest')

/** Parse the query list; blank entries are dropped, so a trailing comma is fine. */
function queriesFrom(raw: string): string[] {
  return raw
    .split(',')
    .map((q) => q.trim())
    .filter(Boolean)
}

/** One aligned line per result, so a run is readable in a terminal. */
function describeRow(row: SearchResult, index: number): string {
  const handle = row.username ? ` @${row.username}` : ''
  const unread = row.unread ? ' •unread' : ''
  const subtitle = row.subtitle ? ` — ${row.subtitle}` : ''
  return `    ${index + 1}. [${row.platformId}] ${row.name}${handle}${unread}` +
    `${subtitle}\n       chatId=${JSON.stringify(row.chatId)} score=${row.matchScore.toFixed(2)}`
}

/**
 * Wait until every enabled platform has stopped saying "connecting". Sessions
 * take their time (WhatsApp Web needs ~17s to render its chat list), and asking
 * it to search before then is what made the app look broken in the first place.
 */
async function awaitSettled(host: SelfTestHost): Promise<PlatformRuntimeStatus[]> {
  const deadline = Date.now() + SETTLE_TIMEOUT_MS
  let statuses = host.platformStatuses()
  while (Date.now() < deadline) {
    statuses = host.platformStatuses()
    const pending = statuses.filter((s) => s.enabled && s.connection === 'connecting')
    if (!pending.length) return statuses
    await new Promise((resolve) => setTimeout(resolve, SETTLE_POLL_MS))
  }
  log.warn('gave up waiting for every platform to settle')
  return statuses
}

/** Send the probe to the user's own chat, if one turned up in the recents. */
async function sendToSelfChat(host: SelfTestHost, recents: SearchResult[]): Promise<void> {
  const own = recents.find((row) => SELF_CHAT.test(row.name) || SELF_CHAT.test(row.subtitle ?? ''))
  if (!own) {
    log.warn(
      'SEND: skipped — no self-chat in the recents. ' +
        'Open "Message yourself" (WhatsApp) or Saved Messages (Telegram) once, then re-run.'
    )
    return
  }

  log.info(`SEND: → [${own.platformId}] ${own.name} (self-chat)`)
  const [result] = await host.sendText({
    targets: [{ platformId: own.platformId, chatId: own.chatId, name: own.name }],
    text: PROBE_TEXT
  })
  if (result?.ok) log.info('SEND: ok — the message left the composer')
  else log.error(`SEND: FAILED — ${result?.error ?? 'no result'}`)
}

/**
 * Run the check. Fire-and-forget from `AppController.start()`; it contains its
 * own failures so a broken probe can never take the app down with it.
 */
export async function runSelfTest(host: SelfTestHost): Promise<void> {
  const raw = envString('SYNCPAWS_SELFTEST')
  if (!raw) return

  try {
    log.info('=== self-test start ===')
    await host.warmEnabledPlatforms()

    const statuses = await awaitSettled(host)
    for (const status of statuses) {
      const suffix = status.message ? ` (${status.message})` : ''
      log.info(
        `STATUS ${status.id}: ${status.enabled ? status.connection : 'disabled'}${suffix}`
      )
    }

    const recents = await host.recentContacts(10)
    log.info(`RECENTS: ${recents.length} row(s)`)
    recents.forEach((row, i) => log.info(describeRow(row, i)))

    for (const query of queriesFrom(raw)) {
      const rows = await host.search(query)
      log.info(`SEARCH ${JSON.stringify(query)}: ${rows.length} row(s)`)
      rows.slice(0, 8).forEach((row, i) => log.info(describeRow(row, i)))
      if (!rows.length) log.warn(`SEARCH ${JSON.stringify(query)}: NOTHING FOUND`)
    }

    if (envFlag('SYNCPAWS_SELFTEST_SEND')) await sendToSelfChat(host, recents)

    const targetName = envString('SYNCPAWS_TEST_TARGET')
    if (targetName) {
      log.info(`TEST_TARGET: searching for "${targetName}"...`)
      const rows = await host.search(targetName)
      const hit = rows.find((r) => r.platformId === 'whatsapp') || rows[0]
      if (hit) {
        log.info(`TEST_TARGET: sending test message to [${hit.platformId}] ${hit.name} (${hit.chatId})...`)
        const [res] = await host.sendText({
          targets: [{ platformId: hit.platformId, chatId: hit.chatId, name: hit.name }],
          text: `Hello ${hit.name}, test from SyncPaws!`
        })
        log.info(`TEST_TARGET: send result: ${res?.ok ? 'SUCCESS' : res?.error || 'FAILED'}`)
        if (host.getChatMessages) {
          await new Promise((r) => setTimeout(r, 2000))
          const msgs = await host.getChatMessages({ platformId: hit.platformId, chatId: hit.chatId, limit: 10 })
          log.info(`TEST_TARGET: fetched ${msgs.length} messages for ${hit.name}:`)
          msgs.forEach((m, idx) => {
            log.info(`  [${idx + 1}] side=${m.isOutgoing ? 'RIGHT (out)' : 'LEFT (in)'} type=${m.type} sender=${m.senderName || 'none'} text=${JSON.stringify(m.text)}`)
          })
        }
      } else {
        log.warn(`TEST_TARGET: no contact found matching "${targetName}"`)
      }
    }

    if (envFlag('SYNCPAWS_TEST_CHATGPT') && host.testAiProvider) {
      log.info('TEST_CHATGPT: testing ChatGPT provider...')
      const aiRes = await host.testAiProvider('chatgpt', 'Hello ChatGPT, respond with exactly: "SyncPaws ChatGPT integration verified."')
      if (aiRes.ok) {
        log.info(`TEST_CHATGPT: SUCCESS: ${aiRes.reply}`)
      } else {
        log.warn(`TEST_CHATGPT: RESULT: ${aiRes.error}`)
      }
    }

    log.info('=== self-test done ===')
  } catch (err) {
    log.error('self-test crashed', err)
  } finally {
    if (envFlag('SYNCPAWS_SELFTEST_EXIT')) app.quit()
  }
}
