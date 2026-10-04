// @vitest-environment jsdom
/**
 * The provider login probe, run against a real DOM.
 *
 * `probeLoginScript` builds source text that ships into ChatGPT's, Claude's and
 * Gemini's own pages, so it is executed here the way a page executes it — the
 * generated IIFE called with nothing, its prelude helpers doing the selecting.
 * That makes this a test of the shipping code rather than of a paraphrase: tsc
 * validates the *shape* of a template literal and never the JavaScript inside it.
 *
 * The behaviour under test is the one the app is most expensive to get wrong. A
 * probe that answers "signed out" for a page that is merely still hydrating costs
 * the user a password, so the assertions below are about what the probe refuses to
 * conclude — and about both markers being read before either is believed.
 */
import { beforeEach, describe, expect, it } from 'vitest'
import { probeLoginScript } from '@main/ai/providers/page-script'

const SIGNED_IN = ['[data-testid="profile-button"]', 'nav[aria-label="Chat history"]']
const SIGNED_OUT = ['[data-testid="login-button"]', 'a[href^="/auth/login"]']

/** Run the generated probe exactly as the provider's page would. */
const probe = (): string =>
  new Function(`return ${probeLoginScript(SIGNED_IN, SIGNED_OUT)}`)() as string

beforeEach(() => {
  document.body.innerHTML = ''
  // jsdom lays nothing out, so every rect is 0×0 and the prelude's `visible`
  // check would reject every node — including the ones this test deliberately
  // puts on the page. Give elements a box so visibility means what it does in a
  // real browser.
  Element.prototype.getBoundingClientRect = function (this: Element) {
    return { width: 100, height: 24, top: 0, left: 0, right: 100, bottom: 24, x: 0, y: 0 } as DOMRect
  }
})

describe('probeLoginScript', () => {
  it('reports signed in when only a signed-in marker is present', () => {
    document.body.innerHTML = '<button data-testid="profile-button"></button>'
    expect(probe()).toBe('in')
  })

  it('reports signed out when only a sign-out marker is present', () => {
    document.body.innerHTML = '<button data-testid="login-button"></button>'
    expect(probe()).toBe('out')
  })

  it('reports unknown on a page with neither marker', () => {
    document.body.innerHTML = '<div>Loading…</div>'
    expect(probe()).toBe('unknown')
  })

  /**
   * The regression this whole probe exists for. These front-ends render a
   * sign-in link and the account button together while they hydrate, and the
   * original implementation checked the signed-out list first and returned on the
   * first hit — so an authenticated user mid-load was told to sign in.
   */
  it('reports unknown, not signed out, when both markers are on screen', () => {
    document.body.innerHTML =
      '<button data-testid="profile-button"></button>' +
      '<a href="/auth/login">Log in</a>'
    expect(probe()).toBe('unknown')
  })

  it('ignores markers that are present but not rendered', () => {
    document.body.innerHTML =
      '<button data-testid="profile-button"></button>' +
      '<button data-testid="login-button" style="display: none"></button>'
    expect(probe()).toBe('in')
  })
})
