/**
 * Pure mascot geometry — every SVG coordinate and path that defines the cat,
 * with no React or DOM dependency. Shared by the live renderer ({@link
 * ./frames}) and the offline preview generator
 * (`scripts/generate-mascot-preview.ts`) so the two can never drift: change the
 * cat's shape here and both the running widget and the docs preview update.
 *
 * Fills are deliberately NOT baked in. The renderer paints these shapes with
 * theme CSS custom properties (`--cat-fill`, `--eye-white`); the preview script
 * passes concrete colours. Geometry is the shared contract, colour is not.
 *
 * The type-only import uses a relative path (not the `@shared` alias) so the
 * standalone `tsx` preview script — which does not resolve tsconfig path
 * aliases — can import this module unchanged.
 */
import type { MascotDirection } from '../../shared/types'

/** Shared view box; every layer aligns to this so frames stack pixel-perfect. */
export const VIEW_BOX = '0 0 200 250'

/** The one true silhouette: forehead → right ear → down the body → left ear. */
export const BODY_PATH = `
  M 100,74
  Q 106,75 112,82
  L 143,50
  L 150,104
  C 150,110 150,113 150,116
  C 150,132 139,140 139,150
  C 139,164 158,188 160,212
  C 161,228 150,242 128,245
  C 118,247 82,247 72,245
  C 50,242 39,228 40,212
  C 42,188 61,164 61,150
  C 61,140 50,132 50,116
  C 50,113 50,110 50,104
  L 57,50
  L 88,82
  Q 94,75 100,74 Z`

/** Eye-white centres and the neutral pupil position; look-directions nudge the
 *  pupils from here. The whites themselves never move. */
export const EYE = {
  left: { cx: 73, cy: 120, rx: 17, ry: 25, tilt: -13 },
  right: { cx: 127, cy: 120, rx: 17, ry: 25, tilt: 13 }
} as const

/** Neutral (open-eye) pupil radii. */
export const PUPIL = { rx: 3.6, ry: 16 } as const

/** Closed-eye (blink) line radii, drawn centred on each {@link EYE}. */
export const CLOSED_EYE = { rx: 14, ry: 2.4 } as const

/** How far the pupils slide (px in view-box units) for each look direction. */
export const PUPIL_OFFSET: Record<MascotDirection, { dx: number; dy: number }> = {
  center: { dx: 0, dy: 0 },
  left: { dx: -7, dy: 0 },
  right: { dx: 7, dy: 0 },
  up: { dx: 0, dy: -7 },
  down: { dx: 0, dy: 6 }
}

/** Independent tail layer: the fur path plus its rounded tip. */
export const TAIL_PATH = `M 146,202 C 164,195 184,196 192,210 C 198,221 194,236 182,242
             C 178,244 174,242 176,237 C 182,229 186,219 182,211
             C 178,204 162,206 148,213 Z`
export const TAIL_TIP = { cx: 180, cy: 240, r: 4 } as const

/** The tail rotates about its base, where it meets the body. */
export const TAIL_PIVOT = { x: 147, y: 206 } as const

// Spiky-fur additions for the angry frame. Each string is a triangle poking out
// of the calm silhouette (tufts up top, bristles down the sides).
export const ANGRY_SPIKES: readonly string[] = [
  // top tufts, left → right
  '55,86 75,80 60,50',
  '72,82 92,78 80,44',
  '90,78 110,78 100,40',
  '108,78 128,82 120,44',
  '125,80 145,86 140,50',
  // ears turned to spikes
  '50,104 64,88 46,52',
  '150,104 136,88 154,52',
  // left cheek/shoulder bristles
  '50,104 50,116 34,108',
  '52,120 56,132 36,126',
  '58,140 62,152 44,148',
  '61,156 66,170 47,164',
  // right cheek/shoulder bristles
  '150,104 150,116 166,108',
  '148,120 144,132 164,126',
  '142,140 138,152 156,148',
  '139,156 134,170 153,164'
]

/** Narrowed glare for the angry frame — inner eye corners drop toward the nose. */
export const ANGRY_GLARE_WHITES: readonly string[] = [
  '60,108 94,124 92,134 62,124',
  '140,108 106,124 108,134 138,124'
]
export const ANGRY_GLARE_PUPILS: ReadonlyArray<{ cx: number; cy: number; rx: number; ry: number }> =
  [
    { cx: 80, cy: 123, rx: 3, ry: 4 },
    { cx: 120, cy: 123, rx: 3, ry: 4 }
  ]
