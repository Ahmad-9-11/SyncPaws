import { describe, expect, it } from 'vitest'
import { canonicalToken, tokensAlias } from '@shared/nicknames'

describe('canonicalToken', () => {
  it('folds unambiguous nicknames to their canonical given name', () => {
    expect(canonicalToken('mike')).toBe('michael')
    expect(canonicalToken('mikey')).toBe('michael')
    expect(canonicalToken('bob')).toBe('robert')
    expect(canonicalToken('robbie')).toBe('robert')
    expect(canonicalToken('bill')).toBe('william')
    expect(canonicalToken('jack')).toBe('john')
    expect(canonicalToken('dave')).toBe('david')
    expect(canonicalToken('liz')).toBe('elizabeth')
    expect(canonicalToken('chris')).toBe('christopher')
  })

  it('leaves an unknown token untouched', () => {
    expect(canonicalToken('cortez')).toBe('cortez')
    expect(canonicalToken('zephyr')).toBe('zephyr')
  })

  it('maps a canonical name to itself', () => {
    expect(canonicalToken('michael')).toBe('michael')
    expect(canonicalToken('elizabeth')).toBe('elizabeth')
  })

  it('is idempotent even for ambiguous nicknames', () => {
    // Some short forms (e.g. "sam", "alex", "sasha") belong to more than one
    // group; whichever canonical wins, folding it again must be a no-op.
    for (const token of ['mike', 'bob', 'sam', 'alex', 'sasha', 'sammy', 'ross']) {
      expect(canonicalToken(canonicalToken(token))).toBe(canonicalToken(token))
    }
  })
})

describe('tokensAlias', () => {
  it('is reflexive', () => {
    expect(tokensAlias('john', 'john')).toBe(true)
    expect(tokensAlias('zephyr', 'zephyr')).toBe(true)
  })

  it('relates two nicknames of the same canonical name', () => {
    expect(tokensAlias('mike', 'michael')).toBe(true)
    expect(tokensAlias('bob', 'robbie')).toBe(true) // both → robert
    expect(tokensAlias('bill', 'billy')).toBe(true)
    // Ambiguous pair that still co-folds regardless of which canonical wins.
    expect(tokensAlias('sam', 'sammy')).toBe(true)
  })

  it('is symmetric', () => {
    expect(tokensAlias('mike', 'michael')).toBe(tokensAlias('michael', 'mike'))
    expect(tokensAlias('bob', 'liam')).toBe(tokensAlias('liam', 'bob'))
  })

  it('does not relate unrelated names', () => {
    expect(tokensAlias('mike', 'robert')).toBe(false)
    expect(tokensAlias('john', 'william')).toBe(false)
    expect(tokensAlias('cortez', 'zephyr')).toBe(false)
  })
})
