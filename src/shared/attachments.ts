/**
 * Everything both sides need to know about an attachment, in one place.
 *
 * Two different paths produce an `OutgoingMedia` — the OS file chooser, which
 * runs in main and has a path, and drag-and-drop, which runs in the renderer and
 * never has one — and a file must not be described differently depending on how
 * it arrived. The chooser's answer decides whether the popup shows a thumbnail or
 * a document tile and whether the platform receives a paste or a drop, so a
 * disagreement here would mean the same `.png` attaching two different ways.
 *
 * Nothing in this module touches the filesystem or the network: it is pure
 * classification over a name, a MIME type and a byte count.
 */
import { MAX_ATTACHMENT_BYTES, type OutgoingMedia } from './types'

/**
 * MIME type for each extension we can name. Anything absent is reported as
 * `application/octet-stream`, which is what a chat app needs to see to treat a
 * file as a plain document rather than guessing from a wrong type.
 */
export const MIME_BY_EXTENSION: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.jfif': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.bmp': 'image/bmp',
  '.heic': 'image/heic',
  '.avif': 'image/avif',
  '.mp4': 'video/mp4',
  '.mov': 'video/quicktime',
  '.webm': 'video/webm',
  '.mkv': 'video/x-matroska',
  '.avi': 'video/x-msvideo',
  '.m4v': 'video/x-m4v',
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.ogg': 'audio/ogg',
  '.opus': 'audio/opus',
  '.wav': 'audio/wav',
  '.pdf': 'application/pdf',
  '.txt': 'text/plain',
  '.csv': 'text/csv',
  '.zip': 'application/zip'
}

/** The lowercase `.ext` of a filename, or `''` — including for a dotfile. */
function extensionOf(name: string): string {
  const dot = name.lastIndexOf('.')
  // `dot <= 0` covers both "no dot" and a leading one, which is a hidden file
  // rather than an extension. (`node:path.extname` agrees; this mirrors it
  // because the renderer has no `node:path`.)
  if (dot <= 0) return ''
  return name.slice(dot).toLowerCase()
}

/**
 * The MIME type to send a file as, given its name and whatever the OS claimed.
 *
 * A claimed type is preferred when it says something, because it comes from the
 * file's actual content rather than its spelling — but the fallback an OS emits
 * when it has no idea is `application/octet-stream`, and taking that at face
 * value would throw away an extension we can read perfectly well.
 */
export function resolveMime(name: string, claimed?: string): string {
  if (claimed && claimed !== 'application/octet-stream') return claimed
  return MIME_BY_EXTENSION[extensionOf(name)] ?? 'application/octet-stream'
}

/**
 * Which attachment route the platform should use.
 *
 * Only images have a clipboard form, so only images can go in as a paste — which
 * is what a real Ctrl+V does, and the one mechanism that cannot land in a
 * platform's sticker picker instead of its conversation. Video and documents are
 * always dropped.
 */
export function kindFor(mime: string): OutgoingMedia['kind'] {
  if (mime.startsWith('image/')) return 'image'
  if (mime.startsWith('video/')) return 'video'
  return 'document'
}

/** A human-readable size, for the message shown when a file is too big. */
export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

/**
 * Why this file cannot be carried, or `null` if it can.
 *
 * Returns a sentence rather than a boolean because both callers show it to the
 * user verbatim, and a file that is declined needs to say which file and why —
 * "that one is 300 MB" is actionable, "invalid file" is not.
 */
export function attachmentRefusal(name: string, byteLength: number): string | null {
  if (byteLength === 0) return `${name} is empty.`
  if (byteLength > MAX_ATTACHMENT_BYTES) {
    return `${name} is ${formatBytes(byteLength)} — the limit for sending is ${formatBytes(
      MAX_ATTACHMENT_BYTES
    )}.`
  }
  return null
}
