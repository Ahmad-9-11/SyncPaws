/**
 * Cursor → face-direction bucketing, kept pure (no React, no Electron) so the
 * hysteresis rules can be reasoned about and unit-tested in isolation.
 *
 * `dx`/`dy` are the cursor position *minus* the mascot centre, in screen pixels.
 * Screen y grows downward, so a negative `dy` means the cursor is above the cat.
 *
 * Two forms of stickiness stop the face flickering when the pointer lingers near
 * a boundary:
 *   - a dead-zone radius with separate enter/leave thresholds (recentre only
 *     when clearly close, start tracking only when clearly far), and
 *   - an angular margin: once a direction is picked, the cursor must swing well
 *     past the 45°/135° diagonal before we hand off to the neighbouring bucket.
 */
import type { MascotDirection } from '@shared/types'
import { DEADZONE_ENTER_PX, DEADZONE_LEAVE_PX, DIRECTION_HYSTERESIS_DEG } from './constants'

type Cardinal = Exclude<MascotDirection, 'center'>

const RAD_TO_DEG = 180 / Math.PI

/** Angle of (dx, dy) in degrees, in [-180, 180], measured with y pointing down. */
function angleDeg(dx: number, dy: number): number {
  return Math.atan2(dy, dx) * RAD_TO_DEG
}

/** The direction the raw angle points at, ignoring any hysteresis. */
function rawBucket(dx: number, dy: number): Cardinal {
  const a = angleDeg(dx, dy)
  if (a >= -45 && a < 45) return 'right'
  if (a >= 45 && a < 135) return 'down'
  if (a >= -135 && a < -45) return 'up'
  return 'left'
}

/** Is the angle still inside `dir`'s cone once that cone is widened by `margin`? */
function withinWidenedCone(dir: Cardinal, dx: number, dy: number, margin: number): boolean {
  const a = angleDeg(dx, dy)
  switch (dir) {
    case 'right':
      return a >= -45 - margin && a <= 45 + margin
    case 'down':
      return a >= 45 - margin && a <= 135 + margin
    case 'up':
      return a >= -135 - margin && a <= -45 + margin
    case 'left':
      // Left straddles the ±180 wrap.
      return a >= 135 - margin || a <= -135 + margin
  }
}

/**
 * The direction to show next, given the direction currently showing. Pure and
 * deterministic: same inputs ⇒ same output, which is what makes it testable.
 */
export function nextDirection(current: MascotDirection, dx: number, dy: number): MascotDirection {
  const distance = Math.hypot(dx, dy)

  if (current === 'center') {
    // Only start tracking once the cursor is clearly outside the dead zone.
    return distance < DEADZONE_LEAVE_PX ? 'center' : rawBucket(dx, dy)
  }

  // Already tracking: recentre only when the cursor comes well back in.
  if (distance < DEADZONE_ENTER_PX) return 'center'
  // Otherwise stay on the current direction until the angle clearly leaves it.
  if (withinWidenedCone(current, dx, dy, DIRECTION_HYSTERESIS_DEG)) return current
  return rawBucket(dx, dy)
}
