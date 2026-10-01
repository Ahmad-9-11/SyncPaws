/**
 * A small, dependency-free fuzzy matcher used for contact-name ranking.
 *
 * It intentionally favours *precision at the top* — exact/prefix/word-start
 * matches score far above scattered subsequence matches — because in a
 * contact picker the right person is almost always a prefix or initials of
 * what you typed, and a loose subsequence match ("jn" → "Jonathan") should
 * never outrank a real prefix.
 *
 * All scores are normalised to 0..1 so they can be blended with other signals
 * (recency, presence) by the ranking layer.
 */
import { foldLookalikes } from './glyphs'

/** Apostrophes as they appear in real saved names: straight, typographic, and
 *  the two loose accents phones substitute for them. */
const APOSTROPHES = /['’‘`´]/g

/**
 * Lowercase, fold decorative lookalike letters and diacritics to plain ASCII,
 * drop apostrophes, collapse whitespace.
 *
 * Folding (see `glyphs.ts`) is what lets a contact whose display name is styled
 * — "José", "Ｊｏｓé", "几ㄖ卂爪卂几" — be found by typing plain letters. It is used
 * for matching only; the UI always shows the platform's original string.
 *
 * Apostrophes go because nobody types them when searching: dropping them makes
 * "obrien" an exact match for "O'Brien", and keeps a possessive ("Basit's Bro")
 * from costing an extra edit in the typo tier below.
 */
export function normalize(input: string): string {
  return foldLookalikes(input)
    .toLowerCase()
    .replace(APOSTROPHES, '')
    .trim()
    .replace(/\s+/g, ' ')
}

/** Split a display name into word tokens for initials/word-start matching.
 *  Breaks on whitespace and the common name punctuation (`. , _ - /`) so that
 *  "Ross, Michael" tokenises the same as "Michael Ross". */
export function tokenize(input: string): string[] {
  return normalize(input)
    .split(/[\s.,_\-/]+/)
    .filter(Boolean)
}

/**
 * Score how well `query` matches `target`, 0 (no match) .. 1 (perfect).
 *
 * Tiers, highest first:
 *   1.00  exact equality
 *   0.90+ target starts with query
 *   0.85+ a word in target starts with query
 *   0.80+ query matches the initials of target's words ("jd" → "John Doe")
 *   0.50..0.75 target contains query mid-word, weighted by position + coverage
 *   0.60/0.72 query is within two / one typos of target or one of its words
 *   0.30..0.55 query is a subsequence of target, scaled by compactness
 *   0     otherwise
 *
 * The mid-word and typo bands deliberately interleave: a query buried late in a
 * long name is a weaker signal than a one-letter slip on a whole short name.
 */
export function fuzzyScore(query: string, target: string): number {
  const q = normalize(query)
  const t = normalize(target)
  if (!q) return 0
  if (q === t) return 1

  // Prefix of the whole string — the strongest partial signal.
  if (t.startsWith(q)) return 0.9 + 0.1 * (q.length / t.length)

  const tokens = tokenize(target)

  // Word-start prefix ("dav" → "... David ...").
  for (const token of tokens) {
    if (token.startsWith(q)) return 0.85 + 0.1 * (q.length / token.length)
  }

  // Initials ("jd" → "John Doe").
  if (tokens.length > 1) {
    const initials = tokens.map((tok) => tok[0]).join('')
    if (initials === q) return 0.85
    if (initials.startsWith(q)) return 0.8
  }

  // Substring anywhere.
  const idx = t.indexOf(q)
  if (idx >= 0) {
    // Earlier + longer relative matches score higher.
    const positionPenalty = idx / t.length // 0 (start) .. ~1 (end)
    const coverage = q.length / t.length
    return 0.6 + 0.15 * coverage - 0.1 * positionPenalty
  }

  // Typo tolerance — the reason "Basitt" has to find "Basit".
  const typo = typoScore(q, t, tokens)
  if (typo > 0) return typo

  // Ordered subsequence with compactness weighting.
  return subsequenceScore(q, t)
}

/**
 * How many single-character edits a query of this length is allowed to be wrong
 * by. Short queries get none: at three characters or fewer, one edit reaches
 * too many unrelated names to be a useful signal.
 */
function editBudget(length: number): number {
  if (length <= 3) return 0
  if (length <= 5) return 1
  return 2
}

/**
 * Score a near-miss: the query is a small number of typos away from the target
 * or from one of its words. This is the tier that saves a real search — people
 * misremember spellings ("Basitt" for "Basit") and a strict matcher answers
 * "no such contact", which reads as the app being broken.
 *
 * Scored below every tier that saw the query *spelled correctly* — exact,
 * prefix, word-start, initials — and comfortably above any subsequence match.
 */
function typoScore(q: string, t: string, tokens: string[]): number {
  const budget = editBudget(q.length)
  if (budget === 0) return 0

  let best = Infinity
  // The whole target, plus each of its words — "Basitt" should match the "Basit"
  // in "Basit Whatsapp" just as well as a target that is only "Basit".
  for (const candidate of [t, ...tokens]) {
    if (candidate.length < 3) continue
    if (Math.abs(candidate.length - q.length) > budget) continue
    const dist = editDistance(q, candidate, budget)
    if (dist < best) best = dist
    if (best === 1) break
  }
  if (best > budget) return 0
  return best === 1 ? 0.72 : 0.6
}

/**
 * Levenshtein distance, abandoned as soon as it provably exceeds `budget`.
 * Two rolling rows keep it O(min(len)) in memory; the early exit keeps a long
 * pair of unrelated names cheap, which matters when this runs per keystroke
 * across every contact of every platform.
 */
function editDistance(a: string, b: string, budget: number): number {
  let prev = new Array<number>(b.length + 1)
  let curr = new Array<number>(b.length + 1)
  for (let j = 0; j <= b.length; j++) prev[j] = j

  for (let i = 1; i <= a.length; i++) {
    curr[0] = i
    let rowMin = curr[0]
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost)
      if (curr[j] < rowMin) rowMin = curr[j]
    }
    // Every remaining path can only add cost, so this row's minimum is a lower
    // bound on the final distance.
    if (rowMin > budget) return budget + 1
    const swap = prev
    prev = curr
    curr = swap
  }
  return prev[b.length]
}

/**
 * Greedy subsequence match: every char of `q` must appear in `t` in order.
 * The tighter the matched span (fewer gaps), the higher the score.
 */
function subsequenceScore(q: string, t: string): number {
  let ti = 0
  let firstMatch = -1
  let lastMatch = -1
  let matched = 0

  for (let qi = 0; qi < q.length; qi++) {
    const ch = q[qi]
    let found = false
    while (ti < t.length) {
      if (t[ti] === ch) {
        if (firstMatch === -1) firstMatch = ti
        lastMatch = ti
        matched++
        ti++
        found = true
        break
      }
      ti++
    }
    if (!found) return 0 // not a subsequence at all
  }

  if (matched < q.length) return 0

  const span = lastMatch - firstMatch + 1
  const density = q.length / span // 1 = contiguous, →0 = very spread out
  const coverage = q.length / t.length
  // Base 0.3, rewarded up to ~0.55 for dense, well-covering matches.
  return 0.3 + 0.2 * density + 0.05 * coverage
}
