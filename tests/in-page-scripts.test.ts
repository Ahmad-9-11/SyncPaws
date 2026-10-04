/**
 * Every in-page script in the main process must actually be JavaScript.
 *
 * The adapters work by building source text as template literals and handing it
 * to `executeJavaScript` to run inside WhatsApp's, Instagram's or Telegram's own
 * page. TypeScript validates the *shape* of a template literal — that it is a
 * string — and never the JavaScript inside it. So a typo in one of these bodies
 * is invisible to `tsc`, invisible to lint, and invisible at runtime in the worst
 * possible way: `executeJavaScript` throws, and `BasePlatformAdapter.run` catches
 * everything and returns its `fallback`. A mangled scrape script therefore does
 * not crash the app. It silently becomes "this chat has no messages", and the
 * user sees an empty thread that never fills in.
 *
 * That is not hypothetical. Both bugs this file was written for were live in the
 * tree: an eaten `]);` in WhatsApp's `getChatMessages` and a missing brace in
 * Telegram's, each turning a whole platform's message reading into a permanent
 * `[]` — surfacing as "incoming messages don't show up and my voice note says it
 * wasn't sent".
 *
 * The second check is subtler and is why this file walks template literals with
 * a parser instead of just type-checking. A template literal processes escapes,
 * and the escapes a regex needs — `\s`, `\d`, `\.`, `\b`, `\[` — are *not* valid
 * template escapes. JavaScript resolves an unrecognised escape to the bare
 * character, so `/^[\s\S]$/` written plainly inside a backtick string silently
 * ships as `/^[sS]$/`. The regex still compiles; it just matches the wrong
 * thing. WhatsApp's message cleanup chain had thirteen of these, so the
 * timestamp- and play-badge-stripping it documents was quietly matching the
 * letter "s" instead.
 *
 * Both checks are structural rather than behavioural. They read source as text,
 * walk it with TypeScript's own parser, and assert two things about every
 * template literal that looks like an injected script: that it parses, and that
 * nothing in it was escaped into something else. Neither needs a DOM, a page, or
 * any knowledge of what the script does.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import ts from 'typescript'
import { describe, expect, it } from 'vitest'

const SRC_MAIN = join(__dirname, '..', 'src', 'main')

const BACKSLASH = String.fromCharCode(92)

/**
 * Escapes a template literal resolves to something other than the literal
 * sequence written — that is, everything except the ones it actually defines.
 * `\0` is excluded because a leading zero is a real escape; `\1`–`\9` are not
 * listed because they already behave as the digit.
 */
const VALID_ESCAPES = new Set([
  'n',
  'r',
  't',
  'b',
  'f',
  'v',
  '0',
  "'",
  '"',
  '`',
  BACKSLASH,
  '$',
  'u',
  'x'
])

/** One injected script, as both the page sees it and the author wrote it. */
interface Script {
  /** 1-based line of the template literal's opening backtick. */
  line: number
  /** The string the page actually receives, interpolations elided. */
  cooked: string
  /** The literal's own text portions, verbatim, interpolations elided. */
  raw: string
}

/** Every `.ts` file under `src/main`, excluding tests and declarations. */
function sourceFiles(dir: string): string[] {
  const out: string[] = []
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry)
    if (statSync(full).isDirectory()) {
      out.push(...sourceFiles(full))
    } else if (entry.endsWith('.ts') && !entry.endsWith('.d.ts')) {
      out.push(full)
    }
  }
  return out
}

/** The backtick-delimited text of a template portion, delimiters removed. */
function rawPortion(source: string, sf: ts.SourceFile, node: ts.Node): string {
  return source
    .slice(node.getStart(sf), node.getEnd())
    .replace(/^[`}]/, '')
    .replace(/(\$\{|`)$/, '')
}

/**
 * The text of every template literal in a file, with each `${…}` interpolation
 * elided.
 *
 * The parser gives this to us cooked and already split — `head.text`, then one
 * `.text` per span — which is exactly the interpolation-removed form we want,
 * and it does so without a hand-rolled tokenizer that would trip over the regex
 * literals and quotes these files are full of.
 *
 * The cooked placeholder is `(0)` rather than a bare `0` because an interpolation
 * lands in whatever grammatical position its value needs — as a method receiver
 * (`${x}.trim()`), as the operand of a unary minus (`slice(-${x})`), inside a
 * call, inside a template. Parentheses make it valid in all of them; a bare `0`
 * turns `x.trim()` into `0.trim()`, where the `0.` reads as a complete numeric
 * literal and the parser fails on a script that is perfectly fine.
 */
function templateLiterals(source: string, fileName: string): Script[] {
  const sf = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true)
  const found: Script[] = []

  const record = (node: ts.Node, cooked: string, raw: string): void => {
    const { line } = sf.getLineAndCharacterOfPosition(node.getStart(sf))
    found.push({ line: line + 1, cooked, raw })
  }

  const visit = (node: ts.Node): void => {
    if (ts.isNoSubstitutionTemplateLiteral(node)) {
      record(node, node.text, rawPortion(source, sf, node))
    } else if (ts.isTemplateExpression(node)) {
      let cooked = node.head.text
      let raw = rawPortion(source, sf, node.head)
      for (const span of node.templateSpans) {
        cooked += `(0)${span.literal.text}`
        raw += rawPortion(source, sf, span.literal)
      }
      record(node, cooked, raw)
    }
    ts.forEachChild(node, visit)
  }

  visit(sf)
  return found
}

/**
 * Is this template literal an injected page script, rather than a log line, a
 * CSS rule or an HTML document?
 *
 * The tell is DOM access: nothing but a script that runs inside a page has any
 * business calling `document.querySelector` or using the prelude's helpers.
 * HTML documents are excluded because they *contain* inline script as text —
 * checking the outer HTML string as JavaScript would report a false failure on
 * every one of them.
 */
function looksLikePageScript(text: string): boolean {
  if (/<html|<!doctype|<style|<body/i.test(text)) return false
  return /\bdocument\.|__sp\.|\$\(|\$\$\(|querySelector/.test(text)
}

/**
 * Parse `text` the way a page would: as the body of an async function, which is
 * what `run()` wraps every one of these in.
 *
 * `new Function` is the whole point — it compiles without executing, so a script
 * that would drive a real page is validated without one.
 */
function parseError(text: string): string | null {
  try {
    // eslint-disable-next-line no-new-func
    new Function(`return (async () => {\n${text}\n})()`)
    return null
  } catch (err) {
    return err instanceof Error ? err.message : String(err)
  }
}

/**
 * Escape sequences in `raw` that a template literal will not reproduce.
 *
 * A backslash immediately before a line break is a valid line continuation and
 * is skipped; `BACKSLASH + 's'` is not, and ships as a plain `s`.
 */
function eatenEscapes(raw: string): string[] {
  const out: string[] = []
  const pattern = new RegExp(BACKSLASH + BACKSLASH + '([\\s\\S])', 'g')
  let match: RegExpExecArray | null
  while ((match = pattern.exec(raw)) !== null) {
    const char = match[1]
    if (char === '\n' || char === '\r') continue
    if (VALID_ESCAPES.has(char)) continue
    out.push(BACKSLASH + char)
  }
  return out
}

/** Scripts in one file, labelled by 1-based line for the failure message. */
function scriptsIn(file: string): Array<Script & { file: string }> {
  return templateLiterals(readFileSync(file, 'utf8'), file)
    .filter((s) => looksLikePageScript(s.cooked))
    .map((s) => ({ ...s, file }))
}

describe('injected page scripts', () => {
  const files = sourceFiles(SRC_MAIN)
  const all = files.flatMap(scriptsIn)

  it('finds the scripts it is supposed to be guarding', () => {
    // Guards the guard. If the extraction or the filter silently stopped matching
    // — a new helper name, a refactor that moved the scripts — the suites below
    // would pass vacuously and this file would be worse than useless: it would
    // report "all scripts parse" having checked none of them.
    expect(all.length).toBeGreaterThan(20)
  })

  it('has no script that fails to parse', () => {
    const broken = all
      .map((s) => ({ ...s, error: parseError(s.cooked) }))
      .filter((s): s is typeof s & { error: string } => s.error !== null)

    const report = broken
      .map((b) => `\n${loc(b)}  ${b.error}\n${indent(b.cooked.slice(0, 300))}`)
      .join('\n')

    expect(broken.map(loc).join('\n'), `these scripts do not parse:${report}`).toBe('')
  })

  /**
   * The escape check. A regex written plain inside a template literal keeps its
   * backslashes only if they are doubled, and there is no error when they are
   * not — the pattern compiles and quietly matches the wrong characters.
   */
  it('has no escape sequence that a template literal would eat', () => {
    const broken = all
      .map((s) => ({ ...s, eaten: eatenEscapes(s.raw) }))
      .filter((s) => s.eaten.length > 0)

    const report = broken
      .map((b) => `\n${loc(b)}  ${b.eaten.join(' ')}  (write these as \\\\${b.eaten[0]})`)
      .join('\n')

    expect(
      broken.map(loc).join('\n'),
      `these scripts contain escapes the template literal will swallow:${report}`
    ).toBe('')
  })
})

function loc(s: { file: string; line: number }): string {
  return `${relative(SRC_MAIN, s.file).split(sep).join('/')}:${s.line}`
}

function indent(text: string): string {
  return text
    .split('\n')
    .map((line) => `    | ${line}`)
    .join('\n')
}
