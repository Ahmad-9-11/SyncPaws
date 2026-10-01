/**
 * Cursor tracking for the mascot.
 *
 * The mascot's eyes/face follow the pointer, but the renderer can't read the
 * global cursor position (it only sees events over its own transparent window),
 * so the main process — which owns the `screen` API — samples the cursor on a
 * light interval and pushes {cursor, mascot-center} geometry to the renderer.
 * The renderer does the cheap angle→direction bucketing with hysteresis.
 *
 * Runs only while the mascot is visible and the session is unlocked (the
 * controller wires those transitions), so it costs nothing when idle/hidden.
 */
import { screen } from 'electron'
import type { MascotCursorSample } from '@shared/types'

type Sampler = (sample: MascotCursorSample) => void

export class MascotCursorTracker {
  private static readonly INTERVAL_MS = 25
  private timer: NodeJS.Timeout | null = null

  /**
   * @param getCenter returns the mascot window's centre in screen coords, or
   *   null if the window isn't available (in which case a tick is skipped).
   * @param emit invoked with each fresh geometry sample.
   */
  constructor(
    private readonly getCenter: () => { x: number; y: number } | null,
    private readonly emit: Sampler
  ) {}

  start(): void {
    if (this.timer) return
    this.timer = setInterval(() => this.tick(), MascotCursorTracker.INTERVAL_MS)
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer)
      this.timer = null
    }
  }

  get running(): boolean {
    return this.timer !== null
  }

  private tick(): void {
    const center = this.getCenter()
    if (!center) return
    const cursor = screen.getCursorScreenPoint()
    this.emit({ cursor, center })
  }
}
