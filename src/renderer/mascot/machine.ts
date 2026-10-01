/**
 * The mascot's explicit state machine.
 *
 * Top-level {@link MascotStatus} is `idle | tracking | clicked`; `blinking` is a
 * short-lived sub-state that layers on top of idle/tracking (never over the
 * angry click frame). Keeping this as a reducer — rather than a scatter of
 * boolean refs — means the render is a pure function of one state object, and
 * leaves an obvious seam for future states (e.g. a "clipboard armed" glow).
 *
 * The three driver hooks (blink timer, cursor tracker, click sequence) are the
 * only things that dispatch, so all the transition rules live here in one place.
 */
import type { MascotDirection, MascotStatus } from '@shared/types'

export interface MascotState {
  status: MascotStatus
  /** Where the eyes are looking (also decides idle vs tracking). */
  direction: MascotDirection
  /** Eyes-shut sub-state, driven by the blink timer. */
  blinking: boolean
}

export type MascotAction =
  | { type: 'look'; direction: MascotDirection }
  | { type: 'blink'; on: boolean }
  | { type: 'click'; on: boolean }

export const initialMascotState: MascotState = {
  status: 'idle',
  direction: 'center',
  blinking: false
}

/** Neutral gaze ⇒ idle; any look direction ⇒ tracking. */
function statusForDirection(direction: MascotDirection): MascotStatus {
  return direction === 'center' ? 'idle' : 'tracking'
}

export function mascotReducer(state: MascotState, action: MascotAction): MascotState {
  switch (action.type) {
    case 'click':
      // Snap into the angry frame (and cancel any in-flight blink); on release,
      // fall back to whatever the gaze implies.
      return action.on
        ? { ...state, status: 'clicked', blinking: false }
        : { ...state, status: statusForDirection(state.direction) }

    case 'look':
      // While clicked the angry frame owns the face, but we still remember the
      // latest gaze so the correct direction resumes the instant we return.
      return state.status === 'clicked'
        ? { ...state, direction: action.direction }
        : { ...state, direction: action.direction, status: statusForDirection(action.direction) }

    case 'blink':
      // The angry frame never blinks.
      if (state.status === 'clicked') return state.blinking ? { ...state, blinking: false } : state
      return { ...state, blinking: action.on }
  }
}
