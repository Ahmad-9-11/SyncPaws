/**
 * Icon artwork, authored as inline SVG so every asset — tray glyph and app
 * icon alike — derives from one vector source and stays crisp at any size.
 *
 * The tray glyph is a bold, eyeless cat-head silhouette: at a 16px tray size
 * eyes collapse into unreadable specks, so the pointed-ear head outline alone
 * carries the "cat" read. The app icon is the richer treatment — the same head
 * on a rounded-square accent gradient, with the eyes punched through to the
 * background so the mark still reads as a face at dock/launcher sizes.
 *
 * Colours mirror the running app (see renderer/shared/theme.css): the cat is
 * ink `#17171b`, the accent is Action Blue. Keeping them here means the icons
 * and the live UI never drift apart.
 */

/** Ink fill for the cat, matching the mascot's `--cat-fill`. */
export const CAT_INK = '#17171b'
/** Near-white cat, for dark backgrounds (tray dark theme, app icon). */
export const CAT_LIGHT = '#f5f5f7'
/** Accent blues, matching `--sp-accent` in the light and dark palettes. */
export const ACCENT_LIGHT = '#0066cc'
export const ACCENT_DARK = '#2997ff'

/** Everything is authored in this square box; consumers rasterise to any size. */
export const ICON_VIEW = 128

/**
 * The cat-head silhouette: two pointed ears and a rounded head/cheeks/chin, as
 * one continuous, closed path so there are no seams between ears and head. Laid
 * out symmetrically about x=64 on the 128×128 box.
 */
export const CAT_HEAD_PATH = [
  'M 38,22', // left ear tip
  'L 56,44', // down to inner-left ear base
  'Q 64,39 72,44', // forehead valley, up to inner-right ear base
  'L 90,22', // right ear tip
  'L 98,58', // right ear outer edge → head top-right
  'C 104,82 96,106 64,108', // right cheek sweeping to the chin
  'C 32,106 24,82 30,58', // left cheek back up to head top-left
  'Z' // close up the left ear's outer edge
].join(' ')

/** Eye centres/size on the 128 box (app icon only). Tilted outward like the
 *  mascot's almond eyes so the face has the same expression. */
const EYE = {
  left: { cx: 50, cy: 72, rx: 10, ry: 13, tilt: -10 },
  right: { cx: 78, cy: 72, rx: 10, ry: 13, tilt: 10 }
} as const

interface TrayGlyphOptions {
  /** Rendered pixel size (square). */
  size: number
  /** Silhouette colour. Use black for macOS template images (the OS tints it). */
  fill: string
  /** Draw the "armed" corner badge (image-on-clipboard cue). */
  armed?: boolean
  /** Badge colour; defaults to `fill` so it works in monochrome template icons. */
  badge?: string
}

/**
 * Tray glyph SVG — a flat silhouette on transparency. The armed badge is a
 * small disc tucked into the top-right corner with a clear gap from the ear, so
 * it stays legible (and distinct) even as a monochrome macOS template at 16px.
 */
export function trayGlyphSvg({ size, fill, armed = false, badge }: TrayGlyphOptions): string {
  const badgeFill = badge ?? fill
  const badgeMark = armed
    ? `<circle cx="107" cy="21" r="12" fill="${badgeFill}" />`
    : ''
  return svgDoc(
    size,
    `<path d="${CAT_HEAD_PATH}" fill="${fill}" />${badgeMark}`
  )
}

/**
 * App icon SVG — rounded-square accent gradient with a light cat head whose
 * eyes are masked through to the background, plus small catch-lights so the
 * gaze reads as alive. Near-full-bleed with a small transparent margin, which
 * sits well in both a Windows .ico and a macOS .icns.
 */
export function appIconSvg(size: number): string {
  const V = ICON_VIEW
  // Place the head bounding box (~x24..104, y22..108, centre ≈ 64,65) centred a
  // touch below the optical middle so the ears don't feel top-heavy.
  const k = 6.4
  const tx = V * 4 - 64 * k // canvas is 8× the head box (1024 vs 128) → V*4 centres x
  const ty = V * 4.06 - 65 * k
  const eyes = (['left', 'right'] as const)
    .map((side) => {
      const e = EYE[side]
      return `<ellipse cx="${e.cx}" cy="${e.cy}" rx="${e.rx}" ry="${e.ry}" transform="rotate(${e.tilt} ${e.cx} ${e.cy})" fill="black" />`
    })
    .join('')
  const catchlights = `
    <circle cx="46.5" cy="66" r="3" fill="${CAT_LIGHT}" opacity="0.9" />
    <circle cx="74.5" cy="66" r="3" fill="${CAT_LIGHT}" opacity="0.9" />`

  const S = V * 8 // full app-icon user space (1024 when size arg is anything)
  const inset = S * 0.047
  const radius = S * 0.205
  const body = `
    <defs>
      <linearGradient id="bg" x1="0" y1="0" x2="0" y2="${S}" gradientUnits="userSpaceOnUse">
        <stop offset="0" stop-color="#3b8bff" />
        <stop offset="0.55" stop-color="#1f6fe0" />
        <stop offset="1" stop-color="#0a54bd" />
      </linearGradient>
      <radialGradient id="sheen" cx="0.5" cy="0.16" r="0.9">
        <stop offset="0" stop-color="#ffffff" stop-opacity="0.28" />
        <stop offset="0.5" stop-color="#ffffff" stop-opacity="0" />
      </radialGradient>
      <mask id="eyeholes" maskUnits="userSpaceOnUse" x="0" y="0" width="${ICON_VIEW}" height="${ICON_VIEW}">
        <rect x="0" y="0" width="${ICON_VIEW}" height="${ICON_VIEW}" fill="white" />
        ${eyes}
      </mask>
    </defs>
    <rect x="${inset}" y="${inset}" width="${S - inset * 2}" height="${S - inset * 2}" rx="${radius}" ry="${radius}" fill="url(#bg)" />
    <rect x="${inset}" y="${inset}" width="${S - inset * 2}" height="${S - inset * 2}" rx="${radius}" ry="${radius}" fill="url(#sheen)" />
    <g transform="translate(${tx.toFixed(2)} ${ty.toFixed(2)}) scale(${k})">
      <path d="${CAT_HEAD_PATH}" fill="${CAT_LIGHT}" mask="url(#eyeholes)" />
      ${catchlights}
    </g>`
  return svgDoc(size, body, S)
}

/** Wrap inner markup in a sized SVG document with the given user-space box. */
function svgDoc(size: number, inner: string, viewBox = ICON_VIEW): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${viewBox} ${viewBox}">${inner}</svg>`
}
