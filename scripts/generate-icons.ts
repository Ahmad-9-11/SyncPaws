/**
 * `npm run assets:icons` — regenerates every binary icon the app ships, from
 * the single SVG source in `lib/cat-art.ts`. Two families:
 *
 *   resources/tray/  — runtime tray glyphs, loaded by `main/tray.ts`:
 *       macOS template pair (trayTemplate / trayArmedTemplate, OS-tinted) plus
 *       light/dark theme variants for Windows & Linux, each with an armed
 *       variant and an `@2x` HiDPI representation (Electron auto-selects it).
 *   assets/icons/    — packaging icons referenced by electron-builder.yml:
 *       app.png (source / Linux), app.ico (Windows), app.icns (macOS).
 *
 * Everything is rasterised straight from vector, so each size is crisp rather
 * than resampled from one bitmap.
 */
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import sharp from 'sharp'
import pngToIco from 'png-to-ico'
import {
  appIconSvg,
  trayGlyphSvg,
  CAT_INK,
  CAT_LIGHT,
  ACCENT_LIGHT,
  ACCENT_DARK
} from './lib/cat-art'
import { buildIcns, ICNS_SLOTS, type IcnsEntry } from './lib/icns'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const TRAY_DIR = join(ROOT, 'resources', 'tray')
const APP_DIR = join(ROOT, 'assets', 'icons')

/** Rasterise an SVG string to a PNG buffer at its declared pixel size. */
function png(svg: string): Promise<Buffer> {
  return sharp(Buffer.from(svg)).png().toBuffer()
}

/** The six tray glyphs. macOS templates are pure black (the OS tints them); the
 *  themed variants carry an accent-coloured armed badge. */
interface TrayVariant {
  name: string
  fill: string
  armed: boolean
  badge?: string
}
const TRAY_VARIANTS: TrayVariant[] = [
  { name: 'trayTemplate', fill: '#000000', armed: false },
  { name: 'trayArmedTemplate', fill: '#000000', armed: true },
  { name: 'tray-light', fill: CAT_INK, armed: false },
  { name: 'tray-light-armed', fill: CAT_INK, armed: true, badge: ACCENT_LIGHT },
  { name: 'tray-dark', fill: CAT_LIGHT, armed: false },
  { name: 'tray-dark-armed', fill: CAT_LIGHT, armed: true, badge: ACCENT_DARK }
]

/** Tray base size (px) and its retina companion. */
const TRAY_BASE = 16
const TRAY_2X = 32

async function generateTray(): Promise<void> {
  await mkdir(TRAY_DIR, { recursive: true })
  for (const v of TRAY_VARIANTS) {
    const opts = { fill: v.fill, armed: v.armed, badge: v.badge }
    await png(trayGlyphSvg({ size: TRAY_BASE, ...opts })).then((b) =>
      writeFile(join(TRAY_DIR, `${v.name}.png`), b)
    )
    await png(trayGlyphSvg({ size: TRAY_2X, ...opts })).then((b) =>
      writeFile(join(TRAY_DIR, `${v.name}@2x.png`), b)
    )
  }
  console.log(`  tray:  ${TRAY_VARIANTS.length * 2} files → resources/tray/`)
}

/** Sizes packed into the Windows .ico (the OS picks the best per context). */
const ICO_SIZES = [16, 24, 32, 48, 64, 128, 256]

async function generateAppIcons(): Promise<void> {
  await mkdir(APP_DIR, { recursive: true })

  // Render each distinct size once and cache it — both .ico and .icns draw
  // from the same pool.
  const sizes = new Set<number>([...ICO_SIZES, ...ICNS_SLOTS.map((s) => s.size), 1024])
  const bySize = new Map<number, Buffer>()
  for (const size of sizes) bySize.set(size, await png(appIconSvg(size)))

  // Source / Linux PNG.
  await writeFile(join(APP_DIR, 'app.png'), bySize.get(1024)!)

  // Windows .ico.
  const ico = await pngToIco(ICO_SIZES.map((s) => bySize.get(s)!))
  await writeFile(join(APP_DIR, 'app.ico'), ico)

  // macOS .icns.
  const entries: IcnsEntry[] = ICNS_SLOTS.map((slot) => ({
    type: slot.type,
    png: bySize.get(slot.size)!
  }))
  await writeFile(join(APP_DIR, 'app.icns'), buildIcns(entries))

  console.log('  app:   app.png, app.ico, app.icns → assets/icons/')
}

async function main(): Promise<void> {
  console.log('Generating SyncPaws icons…')
  await generateTray()
  await generateAppIcons()
  console.log('Done.')
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
