/**
 * Saving a file an AI provider offered alongside its reply.
 *
 * The split of responsibility here is deliberate. The provider adapter knows how
 * to reach the bytes — they live behind its own page, often as a `blob:` URL that
 * means nothing anywhere else — and this module knows what to do with a file:
 * pick a name that cannot escape the download folder, write it, and show the
 * person where it went.
 *
 * Two things are true of every path through here:
 *
 *  - **The renderer never supplies a path.** It sends a filename, which is
 *    reduced to a safe basename and placed in the user's Downloads folder. A
 *    renderer cannot ask SyncPaws to write anywhere else.
 *  - **Nothing is silently lost.** Either the file is saved and its location
 *    reported, or the caller gets a reason it was not — never a success that
 *    wrote nothing.
 */
import { app, shell } from 'electron'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { basename, extname, join } from 'node:path'
import type { ProviderRegistry } from './ProviderRegistry'
import type { Logger } from '@main/logger'
import type { AiFileDownloadRequest, AiFileDownloadResponse } from '@shared/ipc-channels'

/**
 * Characters Windows reserves in a filename. Path separators are handled before
 * this runs, so they are deliberately absent here.
 */
const ILLEGAL_FILENAME_CHARS = /[<>:"|?*]/g

/** Trailing dots and spaces are legal elsewhere but not on Windows. */
const TRAILING_DOTS_OR_SPACES = /[. ]+$/

/** Leading dots hide a file on Unix-like systems and are how `..` is spelled. */
const LEADING_DOTS = /^\.+/

/**
 * A backslash, built from its code point.
 *
 * Escaping one in a source literal is exactly the kind of thing that survives
 * review and then quietly becomes something else in transit, and this module's
 * whole job is to be the last line of defence against a hostile filename — so
 * the one character it is most important to strip is spelled unambiguously.
 */
const BACKSLASH = String.fromCharCode(92)

/** Extensions we will append for a data URL that arrived without a name. */
const MIME_EXTENSIONS: Record<string, string> = {
  'text/csv': 'csv',
  'text/plain': 'txt',
  'text/markdown': 'md',
  'application/json': 'json',
  'application/pdf': 'pdf',
  'application/zip': 'zip',
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/svg+xml': 'svg',
  'audio/mpeg': 'mp3',
  'audio/ogg': 'ogg',
  'audio/wav': 'wav',
  'video/mp4': 'mp4'
}

/**
 * Drop C0 control characters, which no filename may contain.
 *
 * Done by code point rather than with a range in a character class: the range
 * would have to contain literal control bytes to be spelled without escapes.
 */
function stripControlChars(value: string): string {
  let out = ''
  for (const ch of value) {
    if ((ch.codePointAt(0) ?? 0) >= 32) out += ch
  }
  return out
}

/**
 * Reduce a provider-supplied filename to something safe to create.
 *
 * A name comes from a web page, so it is treated as hostile input: path
 * separators are removed outright rather than escaped — a name that arrived as
 * `../../x` must not survive as anything path-shaped — and what remains is
 * reduced to its basename, stripped of the characters Windows rejects, and
 * bounded in length.
 */
export function safeFilename(raw: string, fallbackExt?: string | null): string {
  const collapsed = stripControlChars(String(raw || ''))
    .split('/')
    .join(' ')
    .split(BACKSLASH)
    .join(' ')
    .replace(ILLEGAL_FILENAME_CHARS, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(TRAILING_DOTS_OR_SPACES, '')

  const cleaned = basename(collapsed).replace(LEADING_DOTS, '').slice(0, 120).trim()
  if (cleaned) return extname(cleaned) ? cleaned : `${cleaned}.${fallbackExt || 'txt'}`
  return `syncpaws-file.${fallbackExt || 'txt'}`
}

/** A path in Downloads that does not collide with anything already there. */
function uniquePath(dir: string, filename: string): string {
  const ext = extname(filename)
  const stem = filename.slice(0, filename.length - ext.length)
  let candidate = join(dir, filename)
  for (let n = 1; existsSync(candidate) && n < 500; n += 1) {
    candidate = join(dir, `${stem} (${n})${ext}`)
  }
  return candidate
}

export interface FileDownloadDeps {
  registry: ProviderRegistry
  log: Logger
}

/**
 * Resolve one attachment handle to a saved file.
 *
 * Reports `viaProvider` when the provider ran its own save flow (a download
 * control had to be clicked) — that flow owns the destination, so the caller is
 * told the file is on its way rather than given a path we did not choose.
 */
export async function saveAiFile(
  deps: FileDownloadDeps,
  req: AiFileDownloadRequest
): Promise<AiFileDownloadResponse> {
  const { registry, log } = deps
  const provider = registry.get(req.providerId)

  if (!provider || typeof provider.downloadFile !== 'function') {
    return { ok: false, error: 'This AI cannot hand files out that way.' }
  }

  let result
  try {
    result = await provider.downloadFile(req.url)
  } catch (err) {
    log.warn('AI file download threw', { providerId: req.providerId, err: String(err) })
    return { ok: false, error: 'Could not reach the file. Try asking for it again.' }
  }

  if (!result?.ok) {
    return {
      ok: false,
      error:
        result?.reason === 'gone'
          ? 'That file is no longer available — ask for it again to regenerate it.'
          : 'That file could not be fetched. Try asking for it again.'
    }
  }

  // The provider's own export is running; it chooses where the file lands.
  if (result.clicked) return { ok: true, viaProvider: true }

  if (!result.dataUrl) {
    return { ok: false, error: 'That file came back empty. Try asking for it again.' }
  }

  const comma = result.dataUrl.indexOf(',')
  if (comma === -1) {
    return { ok: false, error: 'That file came back in an unreadable form.' }
  }
  const meta = result.dataUrl.slice(0, comma)
  const mime = (meta.match(/data:([^;]+)/) || [])[1] || result.type || ''
  const base64 = meta.includes('base64')
  const payload = result.dataUrl.slice(comma + 1)

  let bytes: Buffer
  try {
    bytes = base64
      ? Buffer.from(payload, 'base64')
      : Buffer.from(decodeURIComponent(payload), 'utf8')
  } catch (err) {
    log.warn('AI file payload could not be decoded', {
      providerId: req.providerId,
      err: String(err)
    })
    return { ok: false, error: 'That file came back in an unreadable form.' }
  }

  if (bytes.length === 0) {
    return { ok: false, error: 'That file came back empty. Try asking for it again.' }
  }

  try {
    const dir = app.getPath('downloads')
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
    const target = uniquePath(dir, safeFilename(req.name, MIME_EXTENSIONS[mime] || null))
    writeFileSync(target, bytes)
    shell.showItemInFolder(target)
    log.info('saved AI file', { providerId: req.providerId, bytes: bytes.length })
    return { ok: true, path: target }
  } catch (err) {
    log.warn('AI file could not be written', { err: String(err) })
    return { ok: false, error: 'Could not save the file to your Downloads folder.' }
  }
}
