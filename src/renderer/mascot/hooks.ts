/**
 * The mascot's behaviour hooks. Each owns exactly one driver:
 *
 *   useMascotVisibility — mirrors main's visible/hidden pushes, used to pause
 *                         the idle loops (blink + tracking) when off-screen.
 *   useClipboardArmed   — mirrors the "an image is ready" flag for the glow.
 *   useCursorTracking   — turns cursor geometry into a look direction.
 *   useBlink            — the randomised blink metronome-that-isn't.
 *   useClickSequence    — the one-shot snap→pounce→whip→open→idle reaction.
 *
 * They dispatch into {@link mascotReducer}; nothing here renders.
 */
import { useCallback, useEffect, useRef, useState, type Dispatch } from 'react'
import type { MascotDirection } from '@shared/types'
import type { MascotAction } from './machine'
import { nextDirection } from './direction'
import {
  ANGRY_HOLD_MS,
  BLINK_HOLD_MS,
  BLINK_MAX_MS,
  BLINK_MIN_MS,
  CLICK_DEBOUNCE_MS,
  POUNCE_MS,
  TAIL_WHIP_DURATION_MS
} from './constants'

/** Uniform random integer in [min, max]. */
function randBetween(min: number, max: number): number {
  return min + Math.random() * (max - min)
}

/** Visible/hidden, seeded true (the renderer only runs inside a shown window). */
export function useMascotVisibility(): boolean {
  const [visible, setVisible] = useState(true)
  useEffect(() => window.mascot?.onMascotVisibility?.((e) => setVisible(e.visible)), [])
  return visible
}

/** Whether an image is on the clipboard, ready to send (drives the ready glow). */
export function useClipboardArmed(): boolean {
  const [armed, setArmed] = useState(false)
  useEffect(() => window.mascot?.onMascotArmed?.((e) => setArmed(e.armed)), [])
  return armed
}

/**
 * Follow the cursor. Main pushes {cursor, center} geometry; we do the cheap
 * angle→direction bucketing (with hysteresis) here and dispatch only on change.
 * Subscribing is gated on `enabled` so a hidden mascot does no work.
 */
export function useCursorTracking(dispatch: Dispatch<MascotAction>, enabled: boolean): void {
  const directionRef = useRef<MascotDirection>('center')
  useEffect(() => {
    if (!enabled) return
    return window.mascot?.onMascotCursor?.(({ cursor, center }) => {
      const next = nextDirection(directionRef.current, cursor.x - center.x, cursor.y - center.y)
      if (next !== directionRef.current) {
        directionRef.current = next
        dispatch({ type: 'look', direction: next })
      }
    })
  }, [dispatch, enabled])
}

/**
 * Blink on a randomised 3–6s cadence (a fixed interval reads as robotic). Each
 * blink shuts the eyes for {@link BLINK_HOLD_MS} then schedules the next one.
 * Fully torn down when disabled so nothing ticks while hidden.
 */
export function useBlink(dispatch: Dispatch<MascotAction>, enabled: boolean): void {
  useEffect(() => {
    if (!enabled) return
    let openTimer: number
    let closeTimer: number

    const scheduleNext = (): void => {
      openTimer = window.setTimeout(
        () => {
          dispatch({ type: 'blink', on: true })
          closeTimer = window.setTimeout(() => {
            dispatch({ type: 'blink', on: false })
            scheduleNext()
          }, BLINK_HOLD_MS)
        },
        randBetween(BLINK_MIN_MS, BLINK_MAX_MS)
      )
    }

    scheduleNext()
    return () => {
      window.clearTimeout(openTimer)
      window.clearTimeout(closeTimer)
      dispatch({ type: 'blink', on: false })
    }
  }, [dispatch, enabled])
}

/** What {@link useClickSequence} exposes to the view. */
export interface ClickSequence {
  /** Attach to the cat's click handler; ignored while a reaction is playing. */
  trigger: () => void
  /** Cat is mid-pounce — drives the squash/stretch scale animation. */
  pouncing: boolean
  /** Tail is mid-whip — drives the faster/wider sway. */
  whipping: boolean
}

/**
 * The click reaction, as a debounced one-shot timeline:
 *   0ms            snap to angry + start pounce + start tail whip
 *   POUNCE_MS      pounce settles
 *   ANGRY_HOLD_MS  ask main to open the popup
 *   +40ms          face returns to idle/tracking (popup is up; don't stay angry)
 *   WHIP_DURATION  tail whip ends
 *   DEBOUNCE_MS    re-arm for the next click
 * A `busy` ref swallows clicks for the whole window so spam-clicking can't queue
 * up overlapping pounces.
 */
export function useClickSequence(dispatch: Dispatch<MascotAction>): ClickSequence {
  const [pouncing, setPouncing] = useState(false)
  const [whipping, setWhipping] = useState(false)
  const busy = useRef(false)
  const timers = useRef<number[]>([])

  useEffect(
    () => () => {
      timers.current.forEach((t) => window.clearTimeout(t))
    },
    []
  )

  const trigger = useCallback(() => {
    if (busy.current) return
    busy.current = true
    dispatch({ type: 'click', on: true })
    setPouncing(true)
    setWhipping(true)

    timers.current = [
      window.setTimeout(() => setPouncing(false), POUNCE_MS),
      window.setTimeout(() => void window.mascot?.mascotClicked?.(), ANGRY_HOLD_MS),
      window.setTimeout(() => dispatch({ type: 'click', on: false }), ANGRY_HOLD_MS + 40),
      window.setTimeout(() => setWhipping(false), TAIL_WHIP_DURATION_MS),
      window.setTimeout(() => {
        busy.current = false
      }, CLICK_DEBOUNCE_MS)
    ]
  }, [dispatch])

  return { trigger, pouncing, whipping }
}
