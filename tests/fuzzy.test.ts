import { describe, expect, it } from 'vitest'
import { fuzzyScore, normalize, tokenize } from '@shared/fuzzy'

describe('normalize', () => {
  it('lowercases and trims', () => {
    expect(normalize('  John SMITH  ')).toBe('john smith')
  })

  it('collapses internal whitespace runs to single spaces', () => {
    expect(normalize('a\t\n  b   c')).toBe('a b c')
  })

  it('strips diacritics via NFD decomposition', () => {
    expect(normalize('José')).toBe('jose')
    expect(normalize('Café')).toBe('cafe')
    expect(normalize('Ramón')).toBe('ramon')
    expect(normalize('Zoë')).toBe('zoe')
  })

  it('is idempotent', () => {
    const once = normalize('  Éric  Ámbērsön ')
    expect(normalize(once)).toBe(once)
  })
})

describe('tokenize', () => {
  it('splits on whitespace and name punctuation', () => {
    expect(tokenize('John_Doe-Smith.Jr/x')).toEqual(['john', 'doe', 'smith', 'jr', 'x'])
  })

  it('splits on commas so "Ross, Michael" tokenises like "Michael Ross"', () => {
    expect(tokenize('Ross, Michael')).toEqual(['ross', 'michael'])
  })

  it('drops empty tokens from leading/trailing/duplicate separators', () => {
    expect(tokenize('  Mary   Jane ')).toEqual(['mary', 'jane'])
  })

  it('returns an empty array for blank input', () => {
    expect(tokenize('')).toEqual([])
    expect(tokenize('   ')).toEqual([])
  })
})

describe('fuzzyScore — boundaries', () => {
  it('scores an empty query as 0', () => {
    expect(fuzzyScore('', 'anything')).toBe(0)
  })

  it('scores exact equality (after normalisation) as 1', () => {
    expect(fuzzyScore('john', 'John')).toBe(1)
    expect(fuzzyScore('JOSE', 'José')).toBe(1)
  })

  it('scores a total non-match as 0', () => {
    expect(fuzzyScore('xyz', 'Jonas')).toBe(0)
  })
})

describe('fuzzyScore — tiers', () => {
  it('whole-string prefix lands in [0.9, 1)', () => {
    const s = fuzzyScore('jo', 'Jonas')
    expect(s).toBeGreaterThanOrEqual(0.9)
    expect(s).toBeLessThan(1)
    expect(s).toBeCloseTo(0.94, 5) // 0.9 + 0.1 * (2/5)
  })

  it('word-start prefix lands in [0.85, 0.95]', () => {
    expect(fuzzyScore('dav', 'John David')).toBeCloseTo(0.91, 5) // 0.85 + 0.1*(3/5)
    expect(fuzzyScore('david', 'John David')).toBeCloseTo(0.95, 5) // 0.85 + 0.1*(5/5)
  })

  it('initials match exactly at 0.85', () => {
    expect(fuzzyScore('jd', 'John Doe')).toBeCloseTo(0.85, 5)
  })

  it('initials prefix matches at 0.8', () => {
    expect(fuzzyScore('jr', 'John Ronald Doe')).toBeCloseTo(0.8, 5)
  })

  it('substring anywhere lands in [0.6, 0.75)', () => {
    const s = fuzzyScore('nas', 'Jonas') // "jo[nas]"
    expect(s).toBeGreaterThan(0.6)
    expect(s).toBeLessThan(0.75)
    expect(s).toBeCloseTo(0.65, 5) // 0.6 + 0.15*(3/5) - 0.1*(2/5)
  })

  it('loose subsequence lands in [0.3, 0.55]', () => {
    const s = fuzzyScore('jns', 'Jonas') // j..n..s, non-contiguous
    expect(s).toBeGreaterThan(0.3)
    expect(s).toBeLessThan(0.55)
    expect(s).toBeCloseTo(0.45, 5) // 0.3 + 0.2*(3/5) + 0.05*(3/5)
  })
})

describe('fuzzyScore — ordering guarantee', () => {
  it('ranks prefix > substring > subsequence for the same target', () => {
    const prefix = fuzzyScore('jo', 'Jonas')
    const substring = fuzzyScore('nas', 'Jonas')
    const subseq = fuzzyScore('jns', 'Jonas')
    expect(prefix).toBeGreaterThan(substring)
    expect(substring).toBeGreaterThan(subseq)
  })

  it('never lets a loose subsequence outrank a real prefix', () => {
    // The documented raison d'être: "jn" → "Jonathan" must not beat a prefix.
    expect(fuzzyScore('jon', 'Jonathan')).toBeGreaterThan(fuzzyScore('jn', 'Jonathan'))
  })

  it('is case- and diacritic-insensitive', () => {
    expect(fuzzyScore('JON', 'jonas')).toBe(fuzzyScore('jon', 'Jonas'))
    expect(fuzzyScore('jose', 'José Ramón')).toBe(fuzzyScore('jose', 'Jose Ramon'))
  })
})

describe('normalize — decorative lookalikes (real styled display names)', () => {
  it('folds the CJK "aesthetic" alphabet used in social display names', () => {
    // A real contact's Instagram name: NOAMAN AYUB written in lookalikes.
    expect(normalize('几ㄖ卂爪卂几 卂ㄚㄩ乃')).toBe('noaman ayub')
  })

  it('folds fullwidth, mathematical and circled letter variants', () => {
    expect(normalize('Ｂａｓｉｔ')).toBe('basit')
    expect(normalize('𝐁𝐚𝐬𝐢𝐭')).toBe('basit') // mathematical bold
    expect(normalize('𝓑𝓪𝓼𝓲𝓽')).toBe('basit') // mathematical bold script
    expect(normalize('𝔹𝕒𝕤𝕚𝕥')).toBe('basit') // double-struck
    expect(normalize('Ⓑⓐⓢⓘⓣ')).toBe('basit') // circled
  })

  it('folds Cyrillic and Greek homoglyphs to the Latin letters they imitate', () => {
    expect(normalize('Аlice')).toBe('alice') // Cyrillic А
    expect(normalize('Νikos')).toBe('nikos') // Greek Ν
  })

  it('still strips diacritics and stays idempotent after folding', () => {
    expect(normalize('José')).toBe('jose')
    const once = normalize('几ㄖ卂爪卂几  Ｊｏｓé')
    expect(normalize(once)).toBe(once)
  })

  it('leaves scripts with no Latin lookalike alone rather than mangling them', () => {
    expect(normalize('日本語')).toBe('日本語')
  })
})

describe('fuzzyScore — decorative names are findable by plain typing', () => {
  it('matches a styled display name from its plain-letter prefix', () => {
    expect(fuzzyScore('noaman', '几ㄖ卂爪卂几 卂ㄚㄩ乃')).toBeGreaterThan(0.85)
  })

  it('matches a styled name from a later word too', () => {
    expect(fuzzyScore('ayub', '几ㄖ卂爪卂几 卂ㄚㄩ乃')).toBeGreaterThan(0.85)
  })
})

describe('fuzzyScore — typo tolerance', () => {
  it('finds a contact when the query has one extra letter', () => {
    // The reported case: searching "Basitt" must find the contact "Basit".
    expect(fuzzyScore('Basitt', 'Basit')).toBeCloseTo(0.72, 5)
  })

  it('finds the right word inside a longer name despite the typo', () => {
    expect(fuzzyScore('Basitt', 'Basit Whatsapp')).toBeCloseTo(0.72, 5)
    expect(fuzzyScore('Basitt', "Basit's Bro")).toBeCloseTo(0.72, 5)
  })

  it('tolerates a transposition and a wrong letter', () => {
    expect(fuzzyScore('Baistt', 'Basit')).toBeGreaterThan(0.5)
    expect(fuzzyScore('Basut', 'Basit')).toBeCloseTo(0.72, 5)
  })

  it('gives no typo credit to short queries, where one edit means nothing', () => {
    expect(fuzzyScore('abc', 'abd')).toBe(0)
  })

  it('refuses genuinely different names', () => {
    expect(fuzzyScore('Basitt', 'Katherine')).toBe(0)
    expect(fuzzyScore('Basitt', 'Ahmad')).toBe(0)
  })

  it('never lets a typo match outrank a correctly-spelled match', () => {
    const typo = fuzzyScore('Basitt', 'Basit')
    expect(fuzzyScore('Basi', 'Basit')).toBeGreaterThan(typo) // whole-string prefix
    expect(fuzzyScore('Basit', 'Basit Whatsapp')).toBeGreaterThan(typo) // word start
    expect(fuzzyScore('ab', 'Ahmad Basit')).toBeGreaterThan(typo) // initials
  })

  it('outranks a loose subsequence match, which is a weaker signal', () => {
    expect(fuzzyScore('Basitt', 'Basit')).toBeGreaterThan(fuzzyScore('bst', 'Basit'))
  })
})

describe('normalize — apostrophes nobody types when searching', () => {
  it('drops apostrophes so a name written with one is still an exact match', () => {
    expect(normalize("O'Brien")).toBe('obrien')
    expect(fuzzyScore('obrien', "O'Brien")).toBe(1)
  })

  it('treats the typographic apostrophe the same as the straight one', () => {
    expect(normalize('O’Brien')).toBe(normalize("O'Brien"))
  })

  it('keeps a possessive from costing an extra edit', () => {
    // "Basit's Bro" tokenises to ["basits", "bro"], one edit from "basitt".
    expect(tokenize("Basit's Bro")).toEqual(['basits', 'bro'])
  })
})
