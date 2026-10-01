import { describe, expect, it } from 'vitest'
import { nextDirection } from '../src/renderer/mascot/direction'
import {
  DEADZONE_ENTER_PX,
  DEADZONE_LEAVE_PX,
  DIRECTION_HYSTERESIS_DEG
} from '../src/renderer/mascot/constants'

/** Build a (dx, dy) offset at a given screen angle + distance. Screen y grows
 *  downward, so +90° is *below* the mascot and −90° is above. */
function at(angleDeg: number, dist: number): [number, number] {
  const r = (angleDeg * Math.PI) / 180
  return [Math.cos(r) * dist, Math.sin(r) * dist]
}

// Comfortably past the outer radius so distance never forces a recentre.
const FAR = DEADZONE_LEAVE_PX + 50

describe('nextDirection — dead zone from a centred gaze', () => {
  it('stays centred at the origin', () => {
    expect(nextDirection('center', 0, 0)).toBe('center')
  })

  it('stays centred anywhere inside the leave radius', () => {
    expect(nextDirection('center', DEADZONE_LEAVE_PX - 5, 0)).toBe('center')
    expect(nextDirection('center', 0, DEADZONE_LEAVE_PX - 5)).toBe('center')
  })

  it('starts tracking once the cursor is clearly outside the leave radius', () => {
    expect(nextDirection('center', DEADZONE_LEAVE_PX + 10, 0)).toBe('right')
  })
})

describe('nextDirection — raw buckets (screen y grows downward)', () => {
  const d = DEADZONE_LEAVE_PX + 30
  it('maps the four cardinal directions', () => {
    expect(nextDirection('center', d, 0)).toBe('right')
    expect(nextDirection('center', -d, 0)).toBe('left')
    expect(nextDirection('center', 0, d)).toBe('down') // +y is below ⇒ look down
    expect(nextDirection('center', 0, -d)).toBe('up') // −y is above ⇒ look up
  })

  it('resolves the diagonals deterministically just off the boundary', () => {
    expect(nextDirection('center', ...at(44, d))).toBe('right')
    expect(nextDirection('center', ...at(46, d))).toBe('down')
    expect(nextDirection('center', ...at(-44, d))).toBe('right')
    expect(nextDirection('center', ...at(-46, d))).toBe('up')
  })
})

describe('nextDirection — angular hysteresis while tracking', () => {
  it('keeps the current direction until the angle clearly leaves its widened cone', () => {
    // "right" spans [−45,45]; widened by DIRECTION_HYSTERESIS_DEG (15) ⇒ [−60,60].
    const insideWidened = 45 + DIRECTION_HYSTERESIS_DEG - 5 // 55°, still sticky
    expect(nextDirection('right', ...at(insideWidened, FAR))).toBe('right')

    const pastWidened = 45 + DIRECTION_HYSTERESIS_DEG + 5 // 65°, hands off
    expect(nextDirection('right', ...at(pastWidened, FAR))).toBe('down')
  })

  it('applies no angular stickiness to a fresh (centred) gaze', () => {
    // From centre the same 55° reads immediately as its raw bucket, "down".
    expect(nextDirection('center', ...at(55, FAR))).toBe('down')
  })
})

describe('nextDirection — left cone straddles the ±180 wrap', () => {
  it('treats angles near both +180 and −180 as left', () => {
    expect(nextDirection('center', ...at(175, FAR))).toBe('left')
    expect(nextDirection('center', ...at(-175, FAR))).toBe('left')
  })

  it('stays left across the wrap under hysteresis, then hands off past the margin', () => {
    // "left" is |a| ≥ 135; widened ⇒ |a| ≥ 120.
    expect(nextDirection('left', ...at(125, FAR))).toBe('left') // still sticky
    expect(nextDirection('left', ...at(110, FAR))).toBe('down') // clearly out ⇒ raw bucket
  })
})

describe('nextDirection — radial hysteresis (sticky tracking)', () => {
  const between = (DEADZONE_ENTER_PX + DEADZONE_LEAVE_PX) / 2

  it('recentres only once the cursor is well inside the enter radius', () => {
    expect(nextDirection('right', DEADZONE_ENTER_PX - 5, 0)).toBe('center')
  })

  it('keeps tracking between the enter and leave radii', () => {
    expect(nextDirection('right', between, 0)).toBe('right')
  })

  it('is asymmetric: the same mid-band point is centre-from-centre but tracked-from-a-direction', () => {
    expect(nextDirection('center', between, 0)).toBe('center')
    expect(nextDirection('right', between, 0)).toBe('right')
  })
})

describe('nextDirection — stability', () => {
  it('is a fixed point: re-applying the result to the same cursor is a no-op', () => {
    for (const angle of [10, 100, 190, -80]) {
      const offset = at(angle, FAR)
      const first = nextDirection('center', ...offset)
      expect(nextDirection(first, ...offset)).toBe(first)
    }
  })
})
