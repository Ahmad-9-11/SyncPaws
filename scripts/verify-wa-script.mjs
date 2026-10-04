/**
 * Verifies the WhatsApp in-page scrape script survives template-literal expansion:
 * that it parses as JS, and that its time regexes still contain real \d / \s classes
 * (a single backslash inside a template literal is silently dropped).
 *
 * The script itself lives in `scrapeMessagesScript` rather than inline in the
 * read, because the history scroll-back walk re-runs exactly the same parse. It
 * is located by that method name, not by "the first backtick after the read" —
 * which is how this found a doc comment the moment the parse moved.
 */
import { readFileSync } from 'node:fs'
import vm from 'node:vm'

const src = readFileSync('src/main/platforms/whatsapp.ts', 'utf8')

// Isolate the scrape script's template literal.
const methodStart = src.indexOf('private scrapeMessagesScript(')
if (methodStart < 0) throw new Error('scrapeMessagesScript not found')
const returnStart = src.indexOf('return `', methodStart)
if (returnStart < 0) throw new Error('scrapeMessagesScript does not return a template literal')
const tickStart = src.indexOf('`', returnStart)
let i = tickStart + 1
let depth = 0
for (; i < src.length; i++) {
  const c = src[i]
  if (c === '\\') { i++; continue }
  if (c === '$' && src[i + 1] === '{') { depth++; i++; continue }
  if (c === '}' && depth > 0) { depth--; continue }
  if (c === '`' && depth === 0) break
}
const raw = src.slice(tickStart, i + 1)

// Expand the template with stubbed interpolations, exactly as V8 would.
const expand = new Function('q', 'limit', `const this_ = {q}; return ${raw.replace(/\$\{[^{}]*\}/g, '"STUB"')};`)
const body = expand(() => '"STUB"', 35)

// 1. Must parse as the same async IIFE wrapper base-platform.ts builds.
new vm.Script(`(async () => {\n${body}\n})()`)

// 2. Time regexes must retain their character classes.
const failures = []
for (const [label, needle] of [
  ['pre time match', '\\d{1,2}:\\d{2}'],
  ['span time test', '^\\d{1,2}:\\d{2}'],
  ['sender name', '\\]\\s*([^\\]]+?):\\s*$']
]) {
  if (!body.includes(needle)) failures.push(`${label}: expected ${needle}`)
}

// 3. No mangled remnants (a stripped backslash leaves bare `d{1,2}`).
const mangled = [...body.matchAll(/[^\\]\bd\{1,2\}/g)]
if (mangled.length) failures.push(`${mangled.length} mangled d{1,2} (lost backslash)`)

// 4. Every regex literal in the script must itself compile. Strip comments first,
//    otherwise `/* ... */` and `// ...` scan as regex literals.
const codeOnly = body
  .replace(/\/\*[\s\S]*?\*\//g, ' ')
  .replace(/(^|[^:'"`])\/\/[^\n]*/g, '$1')
let compiled = 0
for (const m of codeOnly.matchAll(/\/((?:[^/\\\n[]|\\.|\[(?:[^\]\\]|\\.)*\])+)\/([gimsuy]*)/g)) {
  try {
    new RegExp(m[1], m[2])
    compiled++
  } catch (e) {
    failures.push(`bad regex /${m[1]}/${m[2]}: ${e.message}`)
  }
}

if (failures.length) {
  console.error('FAIL\n' + failures.map((f) => '  - ' + f).join('\n'))
  process.exit(1)
}
console.log(`OK: script parses (${body.length} chars), ${compiled} regexes compile, time classes intact`)
