/**
 * Homoglyph folding: turn decorative lookalike letters into the plain ASCII
 * letters they imitate.
 *
 * Why this exists: people style their display names on Instagram, Telegram and
 * WhatsApp with characters that *read* as Latin letters but aren't — so a real
 * contact called NOAMAN AYUB appears as "几ㄖ卂爪卂几 卂ㄚㄩ乃", and typing "noaman"
 * matches nothing at all. Since SyncPaws' whole job is finding a person from a
 * few typed characters, a search that can't see through this is broken for
 * exactly the users who style their names.
 *
 * Two mechanisms, in order:
 *   1. **NFKD** — Unicode's own compatibility mapping already covers the
 *      *algorithmic* families: fullwidth (Ａ), mathematical bold/italic/script/
 *      fraktur/double-struck/monospace (𝐀 𝒜 𝔄 𝔸 𝙰), circled (Ⓐ), squared (🄰),
 *      and the letterlike symbols (ℕ ℓ ℬ). One call replaces hundreds of rows
 *      of table.
 *   2. **An explicit table** for the lookalikes Unicode does *not* relate to
 *      Latin at all — the CJK/Bopomofo "aesthetic" alphabet (卂 乃 几 ㄖ …) and
 *      Cyrillic/Greek homoglyphs (А О е ρ …) — plus the negative-squared
 *      letters, which carry no decomposition.
 *
 * This is deliberately lossy and used for *matching only* — scoring, tokenising
 * and identity keys. Display always uses the platform's original string, so a
 * name is never rewritten in the UI. Folding Greek and Cyrillic to Latin does
 * mean a genuinely Greek name is matched as if transliterated; for a contact
 * picker that is a feature (typing "nikos" finds "Νίκος"), and it can never
 * hide a contact, only surface one.
 */

/** Combining diacritical marks, dropped after decomposition (é → e). */
const COMBINING_MARK_MIN = 0x300
const COMBINING_MARK_MAX = 0x36f

/**
 * Lookalikes with no Unicode relationship to Latin, so NFKD leaves them alone.
 * Written as parallel strings rather than a literal map: one glyph per ASCII
 * letter, index-aligned, which keeps the table dense and easy to extend.
 */
const HOMOGLYPHS: ReadonlyArray<readonly [string, string]> = [
  // CJK / Bopomofo "aesthetic" alphabet, ubiquitous in styled social handles.
  ['卂乃匚刀巳下厶卄工丁长乚爪几ㄖ卩㔿尺丂丅ㄩㄪ山乂ㄚ乙', 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'],
  // Cyrillic capitals that are visually identical to Latin ones.
  ['АВЕЅІЈКМНОРСТҮХ', 'ABESIJKMHOPCTYX'],
  // Cyrillic lowercase.
  ['аеіјорсухѕԁ', 'aeijopcyxsd'],
  // Greek capitals.
  ['ΑΒΕΖΗΙΚΜΝΟΡΤΥΧ', 'ABEZHIKMNOPTYX'],
  // Greek lowercase (only the unambiguous ones).
  ['αβεικνορτυχγ', 'abeikvoptuxy']
]

/** glyph → ASCII letter, built once from the aligned tables above. */
const FOLD_MAP: Map<string, string> = (() => {
  const map = new Map<string, string>()
  for (const [glyphs, ascii] of HOMOGLYPHS) {
    const from = Array.from(glyphs)
    const to = Array.from(ascii)
    for (let i = 0; i < from.length && i < to.length; i++) map.set(from[i], to[i])
  }
  return map
})()

/**
 * The enclosed-alphanumeric-supplement letters, which are pictographic and
 * therefore carry no compatibility decomposition. Both runs are 26 code points
 * of A–Z, so they fold arithmetically.
 */
const SQUARED_RUNS: ReadonlyArray<number> = [
  0x1f130, // squared latin capital A  (🄰)
  0x1f150, // negative circled latin capital A (🅐)
  0x1f170 // negative squared latin capital A (🅰)
]

const CODE_A = 'A'.codePointAt(0) as number

/** Fold one code point, or return null to keep the character as-is. */
function foldCodePoint(ch: string): string | null {
  const mapped = FOLD_MAP.get(ch)
  if (mapped) return mapped
  const code = ch.codePointAt(0)
  if (code === undefined) return null
  for (const start of SQUARED_RUNS) {
    if (code >= start && code < start + 26) return String.fromCharCode(CODE_A + (code - start))
  }
  return null
}

/**
 * Replace every decorative lookalike in `input` with the ASCII letter it
 * imitates, leaving everything else untouched.
 *
 * NFKD runs first so the algorithmic families are already ASCII by the time the
 * table is consulted, then combining marks are dropped so "José" and "Jose"
 * fold together. Iteration is by code *point*, so the astral-plane characters
 * (mathematical alphabets, squared letters) are handled whole rather than split
 * into surrogate halves.
 */
export function foldLookalikes(input: string): string {
  let out = ''
  for (const ch of input.normalize('NFKD')) {
    const code = ch.codePointAt(0) ?? 0
    if (code >= COMBINING_MARK_MIN && code <= COMBINING_MARK_MAX) continue
    out += foldCodePoint(ch) ?? ch
  }
  return out
}
