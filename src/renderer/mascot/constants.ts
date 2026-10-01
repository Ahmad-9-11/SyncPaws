/**
 * Mascot tuning constants — every "magic number" the animation depends on, in
 * one place with the rationale, so the feel can be adjusted later without
 * spelunking through the hooks. Timings follow the animation spec.
 */

// --- Blink (idle loop) -----------------------------------------------------
/** Randomised gap between blinks. A fixed cadence reads as robotic, so we pick
 *  a fresh interval in this range after every blink. */
export const BLINK_MIN_MS = 3000
export const BLINK_MAX_MS = 6000
/** How long the eyes stay shut. */
export const BLINK_HOLD_MS = 130
/** Eyes-open/closed crossfade — fast, so a blink still feels like a blink. */
export const BLINK_FADE_MS = 60

// --- Tail sway (idle loop, independent of everything else) -----------------
/** Rotation amplitude in degrees; the tail rocks between −AMP and +AMP. */
export const TAIL_AMP_DEG = 8
/** One full there-and-back cycle. The spec asks for ~2.5–3.5s per half-cycle,
 *  so a full cycle is ~5–7s. We jitter within this band each cycle. */
export const TAIL_CYCLE_MIN_MS = 5000
export const TAIL_CYCLE_MAX_MS = 7000
/** During a click the tail "whips": briefly wider + faster, then back to idle. */
export const TAIL_WHIP_AMP_DEG = 20
export const TAIL_WHIP_CYCLE_MS = 260
export const TAIL_WHIP_DURATION_MS = 340

// --- Cursor tracking -------------------------------------------------------
/** Crossfade when the look-direction frame swaps. */
export const LOOK_FADE_MS = 40
/**
 * Dead zone: when the cursor is within this many *screen* px of the mascot
 * centre we show the neutral face. Small radius ensures eyes follow everywhere.
 */
export const DEADZONE_ENTER_PX = 10
export const DEADZONE_LEAVE_PX = 18
/**
 * Angular hysteresis: once a direction is chosen, the cursor must swing this
 * many degrees past the diagonal boundary before we flip to the neighbour.
 */
export const DIRECTION_HYSTERESIS_DEG = 15

// --- Click / pounce --------------------------------------------------------
/** Peak scale of the pounce squash-and-settle. */
export const POUNCE_SCALE = 1.12
/** Total pounce keyframe duration (up on the overshoot, then settle). */
export const POUNCE_MS = 200
/** Overshoot easing — snaps up past 1.0 then eases back. */
export const POUNCE_EASING = 'cubic-bezier(0.34, 1.56, 0.64, 1)'
/** How long the angry face holds before we ask main to open the popup. */
export const ANGRY_HOLD_MS = 180
/** Guard so spam-clicks can't queue multiple pounces (covers the whole
 *  snap→pounce→whip→hold sequence with a little slack). */
export const CLICK_DEBOUNCE_MS = ANGRY_HOLD_MS + TAIL_WHIP_DURATION_MS

// --- Hover (nice-to-have) --------------------------------------------------
/** Subtle "ear perk" scale on pointer-enter, signalling interactivity. */
export const HOVER_SCALE = 1.03
export const HOVER_MS = 150
