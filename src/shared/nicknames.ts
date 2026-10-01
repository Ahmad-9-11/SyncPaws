/**
 * Common English given-name nickname folding, used for two things:
 *  1. matching — typing "mike" should find "Michael";
 *  2. cross-platform de-duplication — "Mike Ross" on WhatsApp and "Michael
 *     Ross" on Telegram should merge into one recent contact.
 *
 * This is deliberately a curated, conservative table rather than an
 * exhaustive dataset — it covers the high-frequency cases without pulling in a
 * dependency, and false merges are worse than misses for a contact picker.
 */

/** Canonical form → list of nicknames/short forms. */
const NICKNAME_GROUPS: readonly string[][] = [
  ['michael', 'mike', 'mikey', 'mick'],
  ['robert', 'rob', 'bob', 'bobby', 'robbie'],
  ['william', 'will', 'bill', 'billy', 'liam'],
  ['richard', 'rich', 'rick', 'dick', 'richie'],
  ['james', 'jim', 'jimmy', 'jamie'],
  ['john', 'johnny', 'jack'],
  ['joseph', 'joe', 'joey'],
  ['charles', 'charlie', 'chuck', 'chas'],
  ['thomas', 'tom', 'tommy'],
  ['christopher', 'chris', 'topher'],
  ['daniel', 'dan', 'danny'],
  ['matthew', 'matt', 'matty'],
  ['anthony', 'tony', 'ant'],
  ['david', 'dave', 'davey'],
  ['edward', 'ed', 'eddie', 'ted', 'teddy'],
  ['benjamin', 'ben', 'benny', 'benji'],
  ['alexander', 'alex', 'xander', 'sasha'],
  ['nicholas', 'nick', 'nicky'],
  ['samuel', 'sam', 'sammy'],
  ['nathaniel', 'nathan', 'nate'],
  ['jonathan', 'jon', 'jonny'],
  ['andrew', 'andy', 'drew'],
  ['joshua', 'josh'],
  ['zachary', 'zach', 'zack'],
  ['katherine', 'kate', 'katie', 'kathy', 'kat', 'catherine'],
  ['elizabeth', 'liz', 'beth', 'betty', 'eliza', 'lizzie'],
  ['margaret', 'maggie', 'meg', 'peggy', 'marge'],
  ['jennifer', 'jen', 'jenny'],
  ['jessica', 'jess', 'jessie'],
  ['patricia', 'pat', 'patty', 'trish'],
  ['deborah', 'deb', 'debbie'],
  ['rebecca', 'becca', 'becky'],
  ['stephanie', 'steph'],
  ['samantha', 'sam', 'sammy'],
  ['victoria', 'vic', 'vicky', 'tori'],
  ['alexandra', 'alex', 'lexi', 'sasha'],
  ['gabriel', 'gabe'],
  ['abigail', 'abby', 'gail']
]

/** nickname/canonical token → canonical token, for folding. */
const CANONICAL_OF = new Map<string, string>()
for (const group of NICKNAME_GROUPS) {
  const canonical = group[0]
  for (const alias of group) CANONICAL_OF.set(alias, canonical)
}

/** Fold a single name token to its canonical form (or itself if unknown). */
export function canonicalToken(token: string): string {
  return CANONICAL_OF.get(token) ?? token
}

/** True when two lowercase tokens are nickname-equivalent (mike ≈ michael). */
export function tokensAlias(a: string, b: string): boolean {
  if (a === b) return true
  return canonicalToken(a) === canonicalToken(b)
}
