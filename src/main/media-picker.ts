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
import { basename } from 'node:path'
import type { OutgoingMedia } from '@shared/types'
import { attachmentRefusal, kindFor, resolveMime } from '@shared/attachments'
import type { PickMediaResponse } from '@shared/ipc-channels'

/**
 * Read one chosen file into an attachment, or explain why it cannot be one.
 *
 * Returns a string on refusal rather than throwing: a file the user picked that
 * we decline to carry is an ordinary outcome with something to say about it, and
 * the caller shows that sentence verbatim.
 *
 * The size and MIME decisions live in `@shared/attachments` rather than here,
 * because the same file can also arrive by drag-and-drop — in the renderer, with
 * no path at all — and both routes have to describe it identically.
 */
function readOne(path: string): OutgoingMedia | string {
  const name = basename(path) || 'attachment'

  let size: number
  try {
    size = statSync(path).size
  } catch {
    return `Could not read ${name}.`
  }

  const refusal = attachmentRefusal(name, size)
  if (refusal) return refusal

  let bytes: Buffer
  try {
    bytes = readFileSync(path)
  } catch {
    return `Could not read ${name}.`
  }

  const mime = resolveMime(name)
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
