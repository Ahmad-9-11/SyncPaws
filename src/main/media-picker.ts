/**
 * Choosing a file to send as a message attachment.
 *
 * This module exists so that exactly one place in SyncPaws ever touches a path the
 * user chose, and that place is the main process. The renderer asks for a file and
 * receives bytes plus a safe basename; it cannot name a path, cannot ask for one
 * outside the chooser, and never sees where the file came from.
 *
 * Everything it returns is content-shaped rather than location-shaped, which is
 * also why a chosen file is never written to disk: the bytes go straight into the
 * platform page as a `File` built from the data URL.
 *
 * The chooser is deliberately *not* limited to images and video. Chat apps attach
 * documents too, and the platform's own UI is the thing that decides what it will
 * accept — guessing here would refuse a `.pdf` the user is plainly allowed to
 * send. The filter list is a convenience for finding the common cases, with "All
 * files" always available.
 */
import { dialog, type BrowserWindow } from 'electron'
import { readFileSync, statSync } from 'node:fs'
import { basename, extname } from 'node:path'
import { MAX_ATTACHMENT_BYTES, type OutgoingMedia } from '@shared/types'
import type { PickMediaResponse } from '@shared/ipc-channels'

/**
 * MIME type for each extension we can name. Anything absent is reported as
 * `application/octet-stream`, which is what a chat app needs to see to treat a
 * file as a plain document rather than guessing from a wrong type.
 */
const MIME_BY_EXTENSION: Record<string, string> = {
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

/**
 * Which attachment route the platform should use.
 *
 * Only images have a clipboard form, so only images can go in as a paste — which
 * is what a real Ctrl+V does, and the one mechanism that cannot land in a
 * platform's sticker picker instead of its conversation. Video and documents are
 * always dropped.
 */
function kindFor(mime: string): OutgoingMedia['kind'] {
  if (mime.startsWith('image/')) return 'image'
  if (mime.startsWith('video/')) return 'video'
  return 'document'
}

/** A human-readable size, for the message shown when a file is too big. */
function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

/**
 * Read one chosen file into an attachment, or explain why it cannot be one.
 *
 * Returns a string on refusal rather than throwing: a file the user picked that
 * we decline to carry is an ordinary outcome with something to say about it, and
 * the caller shows that sentence verbatim.
 */
function readOne(path: string): OutgoingMedia | string {
  let size: number
  try {
    size = statSync(path).size
  } catch {
    return `Could not read ${basename(path)}.`
  }
  if (size === 0) return `${basename(path)} is empty.`
  if (size > MAX_ATTACHMENT_BYTES) {
    return `${basename(path)} is ${formatBytes(size)} — the limit for sending is ${formatBytes(
      MAX_ATTACHMENT_BYTES
    )}.`
  }

  let bytes: Buffer
  try {
    bytes = readFileSync(path)
  } catch {
    return `Could not read ${basename(path)}.`
  }

  const name = basename(path) || 'attachment'
  const mime = MIME_BY_EXTENSION[extname(name).toLowerCase()] ?? 'application/octet-stream'
  return {
    name,
    mime,
    dataUrl: `data:${mime};base64,${bytes.toString('base64')}`,
    kind: kindFor(mime),
    byteLength: bytes.length
  }
}

/**
 * Show the OS file chooser and read whatever the user picked.
 *
 * One file at a time: a message carries one attachment, and the popup shows one
 * armed file. Asking for several and sending only the first would be a lie about
 * what the chooser does.
 *
 * `parent` is passed only to make the dialog modal to the popup it was opened
 * from; it is optional so the call works before any window is up.
 */
export async function pickMedia(parent?: BrowserWindow | null): Promise<PickMediaResponse> {
  const result = parent
    ? await dialog.showOpenDialog(parent, OPEN_OPTIONS)
    : await dialog.showOpenDialog(OPEN_OPTIONS)

  if (result.canceled || result.filePaths.length === 0) {
    // Distinct from an error: an armed attachment must survive the user simply
    // closing the dialog, so the popup needs to tell the two apart.
    return { cancelled: true, files: [] }
  }

  const read = readOne(result.filePaths[0])
  if (typeof read === 'string') return { cancelled: false, files: [], error: read }
  return { cancelled: false, files: [read] }
}

const OPEN_OPTIONS: Electron.OpenDialogOptions = {
  title: 'Attach a file',
  buttonLabel: 'Attach',
  properties: ['openFile'],
  filters: [
    { name: 'Images & videos', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif', 'heic', 'mp4', 'mov', 'webm', 'm4v'] },
    { name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'heic', 'avif'] },
    { name: 'Videos', extensions: ['mp4', 'mov', 'webm', 'mkv', 'avi', 'm4v'] },
    { name: 'Documents', extensions: ['pdf', 'txt', 'csv', 'zip'] },
    { name: 'All files', extensions: ['*'] }
  ]
}
