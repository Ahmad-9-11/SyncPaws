/**
 * Mascot — the floating cat widget's root component.
 *
 * It wires the {@link mascotReducer} state machine to its three drivers (blink,
 * cursor tracking, click sequence), composes the stacked art layers, and owns
 * the click-through hit-test: the window is transparent and ignores the mouse
 * everywhere, so as the (forwarded) pointer moves we test whether it's over the
 * painted cat and, only then, ask main to capture the mouse — releasing again
 * the instant it leaves. That's what lets clicks land on the cat while every
 * pixel around it stays click-through to the apps behind.
 */
import { useCallback, useEffect, useReducer, useRef, useState, type CSSProperties } from 'react'
import { useTheme } from '../shared/useTheme'
import { mascotReducer, initialMascotState } from './machine'
import {
  useBlink,
  useClickSequence,
  useClipboardArmed,
  useCursorTracking,
  useMascotVisibility
} from './hooks'
import { AngryFrame, BodyLayer, EyesLayer, TailLayer } from './frames'
import {
  BLINK_FADE_MS,
  HOVER_MS,
  HOVER_SCALE,
  LOOK_FADE_MS,
  POUNCE_EASING,
  POUNCE_MS,
  POUNCE_SCALE
} from './constants'

/** Timing/curve constants surfaced to CSS. Custom properties inherit, so setting
 *  them once on the stage cascades to every layer that reads them. */
const STAGE_VARS: CSSProperties = {
  ['--hover-dur' as string]: `${HOVER_MS}ms`,
  ['--hover-scale' as string]: String(HOVER_SCALE),
  ['--pounce-dur' as string]: `${POUNCE_MS}ms`,
  ['--pounce-ease' as string]: POUNCE_EASING,
  ['--pounce-scale' as string]: String(POUNCE_SCALE),
  ['--blink-fade' as string]: `${BLINK_FADE_MS}ms`,
  ['--look-fade' as string]: `${LOOK_FADE_MS}ms`
}

export function Mascot(): JSX.Element {
  useTheme(window.mascot) // applies data-theme so the armed glow picks up --sp-accent

  const [state, dispatch] = useReducer(mascotReducer, initialMascotState)
  const visible = useMascotVisibility()
  const armed = useClipboardArmed()
  const [hovering, setHovering] = useState(false)
  const [dragging, setDragging] = useState(false)

  // Idle loops run only while the mascot is live (visible + unlocked).
  useCursorTracking(dispatch, visible)
  useBlink(dispatch, visible)
  const click = useClickSequence(dispatch)

  // --- click-through hit-testing ------------------------------------------
  // Tracks whether we currently hold the mouse (ignore === false). Starts false:
  // the window is created ignoring the mouse.
  const captured = useRef(false)
  const isDraggingRef = useRef(false)
  const dragStartRef = useRef<{ screenX: number; screenY: number; moved: boolean } | null>(null)

  const setCaptured = useCallback((over: boolean): void => {
    if (over === captured.current) return
    captured.current = over
    // over the cat ⇒ stop ignoring (capture the click); off it ⇒ pass through.
    void window.mascot?.mascotSetIgnoreMouse?.(!over)
    setHovering(over)
  }, [])

  useEffect(() => {
    const onMove = (e: MouseEvent): void => {
      // If we are actively dragging, don't re-test elementFromPoint
      if (dragStartRef.current?.moved) return
      const el = document.elementFromPoint(e.clientX, e.clientY)
      setCaptured(!!el?.closest('[data-cat-hit]'))
    }
    // If the pointer leaves the window entirely, make sure we release (unless dragging).
    const onLeave = (): void => {
      if (!dragStartRef.current) setCaptured(false)
    }

    window.addEventListener('mousemove', onMove)
    document.addEventListener('mouseleave', onLeave)
    return () => {
      window.removeEventListener('mousemove', onMove)
      document.removeEventListener('mouseleave', onLeave)
    }
  }, [setCaptured])

  // Dragging support
  const onPointerDown = (e: React.PointerEvent): void => {
    if (e.button !== 0) return
    dragStartRef.current = {
      screenX: e.screenX,
      screenY: e.screenY,
      moved: false
    }
  }

  useEffect(() => {
    const onPointerMove = (e: PointerEvent): void => {
      if (!dragStartRef.current) return
      const dx = e.screenX - dragStartRef.current.screenX
      const dy = e.screenY - dragStartRef.current.screenY

      if (!dragStartRef.current.moved) {
        if (Math.hypot(dx, dy) > 4) {
          dragStartRef.current.moved = true
          isDraggingRef.current = true
          setDragging(true)
        }
      }

      if (dragStartRef.current.moved) {
        dragStartRef.current.screenX = e.screenX
        dragStartRef.current.screenY = e.screenY
        void window.mascot?.mascotMove?.(dx, dy)
      }
    }

    const onPointerUp = (): void => {
      if (dragStartRef.current?.moved) {
        void window.mascot?.mascotSavePosition?.()
        setDragging(false)
        setTimeout(() => {
          isDraggingRef.current = false
        }, 80)
      } else {
        isDraggingRef.current = false
        setDragging(false)
      }
      dragStartRef.current = null
    }

    window.addEventListener('pointermove', onPointerMove)
    window.addEventListener('pointerup', onPointerUp)
    return () => {
      window.removeEventListener('pointermove', onPointerMove)
      window.removeEventListener('pointerup', onPointerUp)
    }
  }, [])

  const handleClick = (): void => {
    if (isDraggingRef.current) return
    click.trigger()
  }

  const catClass = [
    'sp-cat',
    click.pouncing ? 'is-pouncing' : '',
    hovering ? 'is-hover' : '',
    dragging ? 'is-dragging' : ''
  ]
    .filter(Boolean)
    .join(' ')

  return (
    <div className={`sp-cat-stage${armed ? ' is-armed' : ''}`} style={STAGE_VARS}>
      <div className="sp-cat-glow" />
      <div className={catClass} data-cat-hit="" onPointerDown={onPointerDown} onClick={handleClick}>
        <TailLayer whipping={click.whipping} />
        <BodyLayer />
        <EyesLayer direction={state.direction} blink={state.blinking} />
        {state.status === 'clicked' && <AngryFrame />}
      </div>
    </div>
  )
}
