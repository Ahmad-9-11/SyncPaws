/**
 * Avatar resolver + cache.
 *
 * Why this exists: the popup renderer runs under a strict CSP
 * (`img-src 'self' data: blob:`), and a cross-renderer `blob:` URL from a
 * platform's own view is meaningless in the popup's document. So a scraped
 * avatar is only ever displayable if it arrives as a self-contained **`data:`
 * URL**. This service turns whatever an adapter scraped into that:
 *
 *   - `data:`   → already portable, passed straight through.
 *   - `http(s)` → fetched **in the main process** through the platform's own
 *                 partitioned session (so its cookies/UA apply and private CDN
 *                 avatars like Instagram's actually load), then base64-encoded
 *                 into a `data:` URL. Renderer CORS/CSP never enters into it.
 *   - anything else (`blob:`, empty) → dropped to `undefined` so the UI falls
 *                 back to its deterministic initials tile instead of a broken
 *                 image. (WhatsApp/Telegram convert their same-origin `blob:`
 *                 avatars to `data:` in-page, so those never reach here as blobs.)
 *
 * Results are cached by source URL and de-duplicated while in flight, so a
 * contact's avatar is fetched at most once regardless of how many keystrokes
 * re-surface them. Everything is best-effort: a failed/slow/oversized fetch
 * yields no avatar rather than an error.
 */
import { session } from 'electron'
import type { ChatMessage, PlatformId, SearchResult } from '@shared/types'
import { PLATFORM_META } from '@shared/defaults'
import { logger } from '../logger'

/** Avatars are tiny; anything larger than this is not an avatar worth inlining. */
const MAX_BYTES = 512 * 1024
/** Cap the URL→dataURL cache so a long session can't grow it without bound. */
const MAX_ENTRIES = 500
/** How many avatar fetches run at once (they share the network with search). */
const CONCURRENCY = 6
/** A single avatar must never hold up the results list for long. */
const FETCH_TIMEOUT_MS = 6000

export type AvatarKind = 'data' | 'remote' | 'unusable'

/** Classify a scraped avatar source by how the popup can (or can't) consume it. */
export function avatarKind(url: string | undefined | null): AvatarKind {
  if (!url) return 'unusable'
  if (url.startsWith('data:')) return 'data'
  if (url.startsWith('http://') || url.startsWith('https://')) return 'remote'
  // blob:, filesystem:, chrome-extension:, … — not resolvable in the popup.
  return 'unusable'
}

/** Encode raw image bytes as a `data:` URL, defaulting to a safe image MIME. */
export function toDataUrl(bytes: Uint8Array, mime: string): string {
  const safeMime = /^image\/[a-z0-9.+-]+$/i.test(mime) ? mime : 'image/jpeg'
  return `data:${safeMime};base64,${Buffer.from(bytes).toString('base64')}`
}

/** Run thunks with a bounded number in flight, preserving input order. */
async function runBounded<T>(tasks: Array<() => Promise<T>>, limit: number): Promise<T[]> {
  const results = new Array<T>(tasks.length)
  let next = 0
  const worker = async (): Promise<void> => {
    for (;;) {
      const i = next++
      if (i >= tasks.length) return
      results[i] = await tasks[i]()
    }
  }
  const workers = Array.from({ length: Math.max(1, Math.min(limit, tasks.length)) }, worker)
  await Promise.all(workers)
  return results
}

export class AvatarCache {
  private readonly cache = new Map<string, string>()
  private readonly inflight = new Map<string, Promise<string | undefined>>()
  private readonly log = logger.scoped('avatars')

  /**
   * Resolve every result's avatar to a popup-displayable `data:` URL (or none),
   * in place-preserving order. Best-effort and bounded — safe to await in the
   * search/recents hot path.
   */
  async resolveResults(results: SearchResult[]): Promise<SearchResult[]> {
    if (results.length === 0) return results
    return runBounded(
      results.map((r) => () => this.resolveOne(r)),
      CONCURRENCY
    )
  }

  /**
   * Resolve remote media URLs (photos, screenshots) in chat messages to portable
   * `data:` URLs using the platform's isolated session, avoiding CORS / auth blocks.
   */
  async resolveChatMessages(platformId: PlatformId, messages: ChatMessage[]): Promise<ChatMessage[]> {
    if (!messages || messages.length === 0) return messages
    const tasks = messages.map((msg) => async () => {
      if (!msg.mediaUrl || msg.mediaUrl.startsWith('data:')) return msg
      if (msg.mediaUrl.startsWith('http://') || msg.mediaUrl.startsWith('https://')) {
        const dataUrl = await this.resolveRemote(platformId, msg.mediaUrl, 8 * 1024 * 1024)
        if (dataUrl) return { ...msg, mediaUrl: dataUrl }
      }
      return msg
    })
    return runBounded(tasks, CONCURRENCY)
  }

  private async resolveOne(result: SearchResult): Promise<SearchResult> {
    const kind = avatarKind(result.avatarUrl)
    if (kind === 'data') return result
    if (kind === 'unusable') {
      // Strip an unusable source so the renderer shows initials, not a broken img.
      return result.avatarUrl ? { ...result, avatarUrl: undefined } : result
    }
    const dataUrl = await this.resolveRemote(result.platformId, result.avatarUrl as string)
    return { ...result, avatarUrl: dataUrl }
  }

  resolveRemote(platformId: PlatformId, url: string, maxBytes = MAX_BYTES): Promise<string | undefined> {
    const cached = this.cache.get(url)
    if (cached) return Promise.resolve(cached)
    const existing = this.inflight.get(url)
    if (existing) return existing

    const pending = this.fetchAsDataUrl(platformId, url, maxBytes).then(
      (dataUrl) => {
        this.inflight.delete(url)
        if (dataUrl) this.remember(url, dataUrl)
        return dataUrl
      },
      () => {
        this.inflight.delete(url)
        return undefined
      }
    )
    this.inflight.set(url, pending)
    return pending
  }

  private async fetchAsDataUrl(platformId: PlatformId, url: string, maxBytes = MAX_BYTES): Promise<string | undefined> {
    const meta = PLATFORM_META[platformId]
    if (!meta) return undefined
    const ses = session.fromPartition(meta.sessionPartition)
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS)
    try {
      // Fetch through the platform's own session so its auth cookies/UA apply —
      // this is what makes private CDN avatars & media (e.g. Instagram) actually load.
      const res = await ses.fetch(url, {
        signal: controller.signal,
        referrerPolicy: 'no-referrer'
      })
      if (!res.ok) return undefined
      const type = (res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase()
      // Reject obvious non-images (an auth wall / error page), but tolerate
      // octet-stream and the like — <img> decodes a data: URL by its bytes.
      if (type.startsWith('text/') || type === 'application/json') return undefined
      const declared = Number(res.headers.get('content-length') || '0')
      if (declared && declared > maxBytes) return undefined
      const bytes = new Uint8Array(await res.arrayBuffer())
      if (bytes.byteLength === 0 || bytes.byteLength > maxBytes) return undefined
      return toDataUrl(bytes, type)
    } catch (err) {
      this.log.debug('avatar/media fetch failed', err)
      return undefined
    } finally {
      clearTimeout(timer)
    }
  }

  private remember(url: string, dataUrl: string): void {
    this.cache.set(url, dataUrl)
    if (this.cache.size > MAX_ENTRIES) {
      // Map preserves insertion order → the first key is the oldest entry.
      const oldest = this.cache.keys().next().value
      if (oldest !== undefined) this.cache.delete(oldest)
    }
  }
}
