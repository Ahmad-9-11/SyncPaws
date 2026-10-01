/**
 * Minimal ICNS encoder. `png-to-ico` gives us Windows `.ico`, but there's no
 * dev-time dependency that emits macOS `.icns`, and `iconutil` only exists on
 * macOS — so we assemble the container ourselves. It's a trivial format and
 * modern macOS accepts PNG payloads directly, which keeps this pipeline pure
 * JS and runnable from any OS.
 *
 * Layout: a `icns` magic + total-length header, then a flat sequence of
 * entries, each an OSType tag + big-endian length (inclusive of the 8-byte
 * entry header) + the raw PNG bytes.
 */

export interface IcnsEntry {
  /** 4-char OSType selecting the icon slot (e.g. `ic10` = 1024×1024). */
  type: string
  /** PNG payload for that slot. */
  png: Buffer
}

/**
 * OSTypes that take PNG data on modern macOS, paired with the pixel size each
 * slot expects. `ic08`/`ic13` (256) and `ic09`/`ic14` (512) intentionally
 * repeat sizes — the retina slots reuse the same rendered PNG.
 */
export const ICNS_SLOTS: ReadonlyArray<{ type: string; size: number }> = [
  { type: 'ic07', size: 128 },
  { type: 'ic08', size: 256 },
  { type: 'ic09', size: 512 },
  { type: 'ic10', size: 1024 },
  { type: 'ic11', size: 32 },
  { type: 'ic12', size: 64 },
  { type: 'ic13', size: 256 },
  { type: 'ic14', size: 512 }
]

/** Assemble an `.icns` buffer from PNG-per-slot entries. */
export function buildIcns(entries: IcnsEntry[]): Buffer {
  const chunks: Buffer[] = []
  let total = 8 // the file header itself
  for (const { type, png } of entries) {
    const header = Buffer.alloc(8)
    header.write(type, 0, 'ascii')
    header.writeUInt32BE(png.length + 8, 4)
    chunks.push(header, png)
    total += png.length + 8
  }
  const fileHeader = Buffer.alloc(8)
  fileHeader.write('icns', 0, 'ascii')
  fileHeader.writeUInt32BE(total, 4)
  return Buffer.concat([fileHeader, ...chunks])
}
