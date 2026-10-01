/**
 * The cat, drawn from scratch as inline SVG so it stays crisp at any DPI, tints
 * with the theme, and needs no binary assets. Everything shares one 200×250
 * view box and one origin, so the layers stack pixel-aligned and frames can
 * crossfade without the silhouette shifting.
 *
 * Layering (back → front), matching the spec's "two stacked images":
 *   TailLayer      — behind the body, rotates independently around its base.
 *   BodyLayer      — the constant head+ears+body silhouette; never crossfades,
 *                    so the outline never shimmers when only the eyes change.
 *   EyesLayer      — just the eyes, swapped per look-direction / blink.
 *   AngryFrame     — the full spiky-fur alt cat, snapped in on click over the top.
 *
 * Colours come from CSS custom properties (`--cat-fill`, `--eye-white`) so the
 * theme layer can retint without touching this file.
 */
import { useCallback, useEffect, useRef, type AnimationEvent, type CSSProperties } from 'react'
import type { MascotDirection } from '@shared/types'
import {
  TAIL_AMP_DEG,
  TAIL_CYCLE_MAX_MS,
  TAIL_CYCLE_MIN_MS,
  TAIL_WHIP_AMP_DEG,
  TAIL_WHIP_CYCLE_MS
} from './constants'
import {
  ANGRY_GLARE_PUPILS,
  ANGRY_GLARE_WHITES,
  ANGRY_SPIKES,
  BODY_PATH,
  CLOSED_EYE,
  EYE,
  PUPIL,
  PUPIL_OFFSET,
  TAIL_PATH,
  TAIL_TIP,
  VIEW_BOX
} from './art'

function Svg({
  children,
  className
}: {
  children: React.ReactNode
  className?: string
}): JSX.Element {
  return (
    <svg
      className={className}
      viewBox={VIEW_BOX}
      xmlns="http://www.w3.org/2000/svg"
      preserveAspectRatio="xMidYMax meet"
    >
      {children}
    </svg>
  )
}

/** Constant body/head/ears silhouette. Carries the hit-test marker used by the
 *  click-through logic (`data-cat-hit`). */
export function BodyLayer(): JSX.Element {
  return (
    <Svg className="sp-cat-layer">
      <path d={BODY_PATH} fill="var(--cat-fill)" data-cat-hit="" />
    </Svg>
  )
}

/** Whites + pupils. Pupils sit at their neutral spot and are slid to the look
 *  direction via a CSS-transitioned transform, so the gaze *glides* rather than
 *  jumps between direction frames. */
function OpenEyes({ direction }: { direction: MascotDirection }): JSX.Element {
  const { dx, dy } = PUPIL_OFFSET[direction]
  return (
    <>
      <g fill="var(--eye-white)">
        {(['left', 'right'] as const).map((side) => {
          const e = EYE[side]
          return (
            <ellipse
              key={side}
              cx={e.cx}
              cy={e.cy}
              rx={e.rx}
              ry={e.ry}
              transform={`rotate(${e.tilt} ${e.cx} ${e.cy})`}
            />
          )
        })}
      </g>
      <g
        className="sp-pupils"
        fill="var(--cat-fill)"
        style={{ transform: `translate(${dx}px, ${dy}px)` }}
      >
        <ellipse cx={EYE.left.cx} cy={EYE.left.cy} rx={PUPIL.rx} ry={PUPIL.ry} />
        <ellipse cx={EYE.right.cx} cy={EYE.right.cy} rx={PUPIL.rx} ry={PUPIL.ry} />
      </g>
    </>
  )
}

/** Two soft horizontal lines where the eyes were. */
function ClosedEyes(): JSX.Element {
  return (
    <g fill="var(--eye-white)">
      <ellipse
        cx={EYE.left.cx}
        cy={EYE.left.cy}
        rx={CLOSED_EYE.rx}
        ry={CLOSED_EYE.ry}
        transform={`rotate(${EYE.left.tilt / 2} ${EYE.left.cx} ${EYE.left.cy})`}
      />
      <ellipse
        cx={EYE.right.cx}
        cy={EYE.right.cy}
        rx={CLOSED_EYE.rx}
        ry={CLOSED_EYE.ry}
        transform={`rotate(${EYE.right.tilt / 2} ${EYE.right.cx} ${EYE.right.cy})`}
      />
    </g>
  )
}

/**
 * The eyes layer. Both open and closed eyes are always in the DOM; blinking just
 * crossfades their opacity (fast) while the pupils glide to the look direction
 * (slower). Doing it this way keeps everything on the compositor — no per-frame
 * React work, no remounting that could jitter the whites.
 */
export function EyesLayer({
  direction,
  blink
}: {
  direction: MascotDirection
  blink: boolean
}): JSX.Element {
  return (
    <Svg className="sp-cat-layer sp-cat-eyes">
      <g className="sp-eyes-open" style={{ opacity: blink ? 0 : 1 }}>
        <OpenEyes direction={direction} />
      </g>
      <g className="sp-eyes-closed" style={{ opacity: blink ? 1 : 0 }}>
        <ClosedEyes />
      </g>
    </Svg>
  )
}

/**
 * Independent tail. The rotating group pivots about its base (≈147,206); the
 * sway/whip motion is CSS (see mascot.css). To keep the sway from reading as a
 * metronome we re-roll its period and amplitude at every animation cycle, at the
 * iteration boundary where the tail is momentarily still — so the change is
 * seamless. The whip (on click) swaps to a wider, faster keyframe.
 */
export function TailLayer({ whipping }: { whipping: boolean }): JSX.Element {
  const pivot = useRef<SVGGElement>(null)

  // Fresh, gently-randomised sway period + amplitude. Called on mount and again
  // at each cycle boundary.
  const rerollSway = useCallback((): void => {
    const el = pivot.current
    if (!el) return
    const dur = TAIL_CYCLE_MIN_MS + Math.random() * (TAIL_CYCLE_MAX_MS - TAIL_CYCLE_MIN_MS)
    const amp = TAIL_AMP_DEG - 2 + Math.random() * 2 // ±1° around the nominal
    el.style.setProperty('--sway-dur', `${Math.round(dur)}ms`)
    el.style.setProperty('--tail-amp', `${amp.toFixed(1)}deg`)
  }, [])

  useEffect(() => {
    rerollSway()
  }, [rerollSway])

  // Only re-roll for the sway animation; whip cycles are short and constant.
  const onIteration = (e: AnimationEvent<SVGGElement>): void => {
    if (e.animationName === 'sp-tail-sway') rerollSway()
  }

  const style: CSSProperties = {
    // Whip constants are fixed; sway vars are set imperatively above.
    ['--whip-dur' as string]: `${TAIL_WHIP_CYCLE_MS}ms`,
    ['--whip-amp' as string]: `${TAIL_WHIP_AMP_DEG}deg`
  }

  return (
    <Svg className="sp-cat-layer sp-cat-tail">
      <g
        ref={pivot}
        className={`sp-tail-pivot${whipping ? ' is-whipping' : ''}`}
        style={style}
        onAnimationIteration={onIteration}
        data-cat-hit=""
      >
        <path fill="var(--cat-fill)" d={TAIL_PATH} data-cat-hit="" />
        <circle cx={TAIL_TIP.cx} cy={TAIL_TIP.cy} r={TAIL_TIP.r} fill="var(--cat-fill)" data-cat-hit="" />
      </g>
    </Svg>
  )
}

// Spiky-fur additions for the angry frame live in ./art (ANGRY_SPIKES) so the
// preview generator draws the identical alt-cat.

/** The full angry cat: calm body + spikes + narrowed, slanted eyes. Rendered as
 *  a complete alternate frame that snaps in over the idle layers on click. */
export function AngryFrame(): JSX.Element {
  return (
    <Svg className="sp-cat-layer">
      <g fill="var(--cat-fill)" data-cat-hit="">
        <path d={BODY_PATH} data-cat-hit="" />
        {ANGRY_SPIKES.map((points) => (
          <polygon key={points} points={points} data-cat-hit="" />
        ))}
      </g>
      {/* narrowed glare — inner corners drop toward the nose */}
      <g fill="var(--eye-white)" data-cat-hit="">
        {ANGRY_GLARE_WHITES.map((points) => (
          <polygon key={points} points={points} />
        ))}
      </g>
      <g fill="var(--cat-fill)" data-cat-hit="">
        {ANGRY_GLARE_PUPILS.map((p) => (
          <ellipse key={`${p.cx},${p.cy}`} cx={p.cx} cy={p.cy} rx={p.rx} ry={p.ry} />
        ))}
      </g>
    </Svg>
  )
}
