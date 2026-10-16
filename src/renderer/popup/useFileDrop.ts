/**
 * Drag-and-drop intake: a file dragged onto the popup from anywhere on the
 * desktop, turned into an attachment and handed to the destination picker.
 *
 * Why this lives in the renderer rather than going through main like the file
 * chooser does. The chooser is a *path* flow — a dialog hands back a location,
 * and main is the only process that should ever read it. A drop is a *bytes*
 * flow: the browser has already read the file and gives the page a `File` object
 * with its contents in it. There is no path to protect and none to ask for, so
 * the file is read where it lands and travels to the platform the same way every
 * other attachment does — as a data URL.
 *
 * The one thing that has to be taken seriously here is the default behaviour.
 * Electron points the window at a dropped file unless every drag event's default
 * is prevented, which would replace the whole app UI with a picture of the file
 * the user was trying to send. That is why `dragover` and `dragenter` are
 * swallowed as well as `drop`: the drop handler alone runs too late to stop the
 * navigation.
 */
import { useEffect } from 'react'
import type { OutgoingMedia } from '@shared/types'
import { attachmentRefusal, kindFor, resolveMime } from '@shared/attachments'
import { usePopupStore } from './store'

/** Safe upper bound on one `fromCharCode` call; the classic browser idiom. */
const BASE64_CHUNK = 0x8000

/**
 * Base64-encode bytes without ever holding the input as a string.
 *
 * `btoa` needs a binary string, and building one a character at a time for a
 * 25 MB file is tens of millions of string concatenations. Chunking through
 * `String.fromCharCode.apply` is the standard way out: each call converts 32 KB
 * in one go, which keeps the intermediate strings small enough to be collected
 * immediately and stays under the argument-count limit that the spread form of
 * the same call would blow through.
 */
function toBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer)
  let binary = ''
  for (let i = 0; i < bytes.length; i += BASE64_CHUNK) {
    binary += String.fromCharCode.apply(
      null,
      bytes.subarray(i, i + BASE64_CHUNK) as unknown as number[]
    )
  }
  return btoa(binary)
}

/**
 * Read a dropped `File` into an attachment, or explain why it cannot be one.
 *
 * Returns a sentence on refusal rather than throwing, matching the chooser: both
 * are ordinary outcomes that get shown to the user verbatim.
 */
async function readDroppedFile(file: File): Promise<OutgoingMedia | string> {
  const name = file.name || 'attachment'
  const refusal = attachmentRefusal(name, file.size)
  if (refusal) return refusal

  let bytes: ArrayBuffer
  try {
    bytes = await file.arrayBuffer()
  } catch {
    return `Could not read ${name}.`
  }

  // The OS usually knows the type; the extension covers the cases where it does
  // not, and `resolveMime` decides which of the two is the better evidence.
  const mime = resolveMime(name, file.type)
  return {
    name,
    mime,
    dataUrl: `data:${mime};base64,${toBase64(bytes)}`,
    kind: kindFor(mime),
    byteLength: bytes.byteLength
  }
}

/**
 * Whether a drag actually carries files.
 *
 * `dragover` fires for every kind of drag, including the ones that start inside
 * the app — selecting text in the composer and dragging it, for instance. Those
 * are not drops, and lighting up the drop target for them would promise to catch
 * something that is not coming. `types` is the only part of the payload readable
 * before the drop, and 'Files' in it is the yes.
 */
function carriesFiles(event: DragEvent): boolean {
  const types = event.dataTransfer?.types
  return types ? Array.prototype.includes.call(types, 'Files') : false
}

/** Whether a drag has left the window body, rather than moved onto a child. */
function leftWindow(event: DragEvent): boolean {
  return (
    event.clientX <= 0 ||
    event.clientY <= 0 ||
    event.clientX >= window.innerWidth ||
    event.clientY >= window.innerHeight
  )
}

/**
 * How long the window may go without a `dragover` before the drag is presumed
 * gone, and how often to check. Drag events repeat roughly every 50ms, so a
 * quarter of a second of silence is unambiguous and the sweep is cheap.
 */
const DRAG_STALE_MS = 400
const DRAG_SWEEP_MS = 200

/**
 * Listen for files dropped anywhere on the popup and stage them for sending.
 *
 * One file per drop, because one file per message is what every platform's
 * composer accepts. A drop carrying several keeps the first and says so — the
 * alternative, silently sending only one of five files, is how a user ends up
 * believing they sent an album.
 *
 * A file being *carried* over the popup is reported too, so the panel can show
 * that it is a target. Dragging is a blind gesture: the pointer is holding
 * something the app cannot see, and without an answer on screen the user has no
 * way to know whether letting go here would send or do nothing.
 */
export function useFileDrop(): void {
  useEffect(() => {
    const { setPendingDrop } = usePopupStore.getState()

    let lastOver = 0
    let watchdog: number | null = null

    const clear = (): void => {
      if (watchdog !== null) {
        window.clearInterval(watchdog)
        watchdog = null
      }
      const state = usePopupStore.getState()
      if (state.dragActive) state.setDragActive(false)
    }

    // `dragover` repeats for as long as the pointer is over the window, so its
    // silence is the only reliable sign the drag has gone: `dragleave` reports
    // in-bounds coordinates when a fast drag exits within a single frame, and the
    // `dragend` that ends the gesture fires in the window the drag *started* in,
    // which for a file dragged off the desktop is not this one. Without the
    // watchdog the panel would keep advertising a drop that is already over.
    const watch = (): void => {
      if (watchdog !== null) return
      watchdog = window.setInterval(() => {
        if (Date.now() - lastOver > DRAG_STALE_MS) clear()
      }, DRAG_SWEEP_MS)
    }

    // `dragover` is also where the navigation is prevented: preventing the drop
    // alone is too late, and the window would have already gone to the file.
    const onDragOver = (event: DragEvent): void => {
      event.preventDefault()
      lastOver = Date.now()
      // Guarded because this fires many times a second for one drag, and the
      // answer only changes when a drag starts or stops carrying files.
      const active = carriesFiles(event)
      const state = usePopupStore.getState()
      if (state.dragActive !== active) state.setDragActive(active)
      if (active) watch()
    }

    // Entering is swallowed for the same reason, but says nothing about state: a
    // drag that only ever passes over the transparent gutter should not claim the
    // window is a target.
    const onDragEnter = (event: DragEvent): void => {
      event.preventDefault()
    }

    // Leaving for a *child* fires this too, and the popup is nothing but nested
    // children — hence the bounds check rather than a depth counter, which drifts
    // the moment a drag ends somewhere that fires no matching leave.
    const onDragLeave = (event: DragEvent): void => {
      if (leftWindow(event)) clear()
    }

    const onDrop = (event: DragEvent): void => {
      event.preventDefault()
      clear()
      const files = Array.from(event.dataTransfer?.files ?? [])
      if (files.length === 0) return

      void (async () => {
        const read = await readDroppedFile(files[0])
        if (typeof read === 'string') {
          usePopupStore.getState().setError(read)
          return
        }
        setPendingDrop({
          media: read,
          note:
            files.length > 1
              ? `${files.length} files were dropped — only ${read.name} was attached, as one file goes per message.`
              : undefined
        })
      })()
    }

    window.addEventListener('dragenter', onDragEnter)
    window.addEventListener('dragover', onDragOver)
    window.addEventListener('dragleave', onDragLeave)
    window.addEventListener('drop', onDrop)
    window.addEventListener('dragend', clear)
    return () => {
      window.removeEventListener('dragenter', onDragEnter)
      window.removeEventListener('dragover', onDragOver)
      window.removeEventListener('dragleave', onDragLeave)
      window.removeEventListener('drop', onDrop)
      window.removeEventListener('dragend', clear)
      clear()
    }
  }, [])
}
