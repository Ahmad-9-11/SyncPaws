/**
 * `npm run assets:mascot` — renders a static preview of every mascot face state
 * to `assets/mascot-preview.png`, for the README and for eyeballing art tweaks
 * without launching Electron.
 *
 * The cat's geometry is imported from the SAME source the live widget renders
 * from (`src/renderer/mascot/art.ts`), so this preview can never silently drift
 * from what actually ships. The only thing this script supplies that the runtime
 * gets from CSS is concrete colours — the runtime paints the shapes with
 * theme custom properties; here we substitute the light-theme hex values.
 */
import { mkdir } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import sharp from 'sharp'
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
} from '../src/renderer/mascot/art'
import type { MascotDirection } from '../src/shared/types'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const OUT = join(ROOT, 'assets', 'mascot-preview.png')

// Light-theme palette, mirroring `--cat-fill` / `--eye-white` in mascot.css.
const CAT = '#17171b'
const WHITE = '#f5f5f3'

const SIDES = ['left', 'right'] as const

/** Tail layer — drawn first so it sits behind the body, at its neutral (0°) rest. */
function tail(): string {
  return (
    `<path d="${TAIL_PATH}" fill="${CAT}" />` +
    `<circle cx="${TAIL_TIP.cx}" cy="${TAIL_TIP.cy}" r="${TAIL_TIP.r}" fill="${CAT}" />`
  )
}

function body(): string {
  return `<path d="${BODY_PATH}" fill="${CAT}" />`
}

/** Open eyes with the pupils slid to a look direction. */
function openEyes(direction: MascotDirection): string {
  const { dx, dy } = PUPIL_OFFSET[direction]
  const whites = SIDES.map((s) => {
    const e = EYE[s]
    return `<ellipse cx="${e.cx}" cy="${e.cy}" rx="${e.rx}" ry="${e.ry}" transform="rotate(${e.tilt} ${e.cx} ${e.cy})" />`
  }).join('')
  const pupils = SIDES.map((s) => {
    const e = EYE[s]
    return `<ellipse cx="${e.cx}" cy="${e.cy}" rx="${PUPIL.rx}" ry="${PUPIL.ry}" />`
  }).join('')
  return `<g fill="${WHITE}">${whites}</g><g fill="${CAT}" transform="translate(${dx} ${dy})">${pupils}</g>`
}

/** Eyes-shut (blink) — two soft lines where the eyes were. */
function closedEyes(): string {
  const lines = SIDES.map((s) => {
    const e = EYE[s]
    return `<ellipse cx="${e.cx}" cy="${e.cy}" rx="${CLOSED_EYE.rx}" ry="${CLOSED_EYE.ry}" transform="rotate(${e.tilt / 2} ${e.cx} ${e.cy})" />`
  }).join('')
  return `<g fill="${WHITE}">${lines}</g>`
}

/** The full angry alt-cat (body + spikes + narrowed glare), snapped in on click. */
function angry(): string {
  const spikes = ANGRY_SPIKES.map((p) => `<polygon points="${p}" />`).join('')
  const whites = ANGRY_GLARE_WHITES.map((p) => `<polygon points="${p}" />`).join('')
  const pupils = ANGRY_GLARE_PUPILS.map(
    (p) => `<ellipse cx="${p.cx}" cy="${p.cy}" rx="${p.rx}" ry="${p.ry}" />`
  ).join('')
  return `<g fill="${CAT}"><path d="${BODY_PATH}" />${spikes}</g><g fill="${WHITE}">${whites}</g><g fill="${CAT}">${pupils}</g>`
}

/** The states shown in the grid, in reading order. */
const STATES: Array<{ name: string; art: string }> = [
  { name: 'normal', art: tail() + body() + openEyes('center') },
  { name: 'blink', art: tail() + body() + closedEyes() },
  { name: 'look-left', art: tail() + body() + openEyes('left') },
  { name: 'look-right', art: tail() + body() + openEyes('right') },
  { name: 'look-up', art: tail() + body() + openEyes('up') },
  { name: 'look-down', art: tail() + body() + openEyes('down') },
  { name: 'angry (on click)', art: tail() + angry() }
]

// --- Grid layout -----------------------------------------------------------
const COLS = 4
const ROWS = Math.ceil(STATES.length / COLS)
const CELL_W = 210
const CELL_H = 250
const LABEL_BAND = 40 // vertical space reserved for the caption under each cat
// The art's own coordinate space, read straight from the shared VIEW_BOX
// ("0 0 W H") so a change to it can't silently misalign this grid.
const [, , VB_W, VB_H] = VIEW_BOX.split(' ').map(Number)
const ART_SCALE = 0.62
const CARD_INSET = 10

/** Place one state's art (in its own VIEW_BOX space) into a grid cell, on a card. */
function cell(state: { name: string; art: string }, index: number): string {
  const col = index % COLS
  const row = Math.floor(index / COLS)
  const x = col * CELL_W
  const y = row * CELL_H
  const artW = VB_W * ART_SCALE
  const artH = VB_H * ART_SCALE
  const artX = x + (CELL_W - artW) / 2
  const artY = y + (CELL_H - LABEL_BAND - artH) / 2
  const centerX = x + CELL_W / 2
  return `
    <rect x="${x + CARD_INSET}" y="${y + CARD_INSET}" width="${CELL_W - CARD_INSET * 2}" height="${CELL_H - CARD_INSET * 2}" rx="16" fill="#ffffff" stroke="#e2e2e6" stroke-width="1.5" />
    <g transform="translate(${artX} ${artY}) scale(${ART_SCALE})">${state.art}</g>
    <text x="${centerX}" y="${y + CELL_H - 24}" text-anchor="middle" font-family="Segoe UI, Arial, sans-serif" font-size="15" fill="#57575c">${state.name}</text>`
}

async function main(): Promise<void> {
  const width = COLS * CELL_W
  const height = ROWS * CELL_H
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
    <rect width="${width}" height="${height}" fill="#f4f4f6" />
    ${STATES.map(cell).join('')}
  </svg>`

  await mkdir(dirname(OUT), { recursive: true })
  await sharp(Buffer.from(svg)).png().toFile(OUT)
  console.log(`Mascot preview → ${OUT} (${width}×${height}, ${STATES.length} states)`)
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
