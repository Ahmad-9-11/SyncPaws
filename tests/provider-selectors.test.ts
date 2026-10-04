// @vitest-environment jsdom
/**
 * What an `assistantMessage` selector list must actually do.
 *
 * These lists are consumed by `__sp.pickAll`, whose contract is "all visible
 * elements matching the **first selector that matches anything**" — so a list is
 * not a set of alternatives to be tried against a reply, it is a *priority
 * order*, and any entry that matches a stable piece of the page shadows every
 * entry below it forever.
 *
 * That is not a hypothetical. Claude's list used to carry ChatGPT's
 * `data-message-author-role` (which cannot match claude.ai at all) and an
 * undocumented `div.font-claude-message` ahead of the real assistant class. The
 * moment that third entry matched anything that did not change when a reply
 * arrived, the turn count stayed pinned at its baseline, `count > baseline` was
 * never true, and every Claude send ended in "Claude did not respond" after the
 * full 45-second budget — with zero turns ever recorded.
 *
 * The fixture below is claude.ai's documented markup: user turns carry
 * `[data-testid="user-message"]`, assistant turns carry `.font-claude-response`.
 * The point of the test is the *pair* of assertions — the count tracks assistant
 * turns, and it moves when one is added — because a shadowed selector satisfies
 * neither.
 */
import { describe, expect, it } from 'vitest'
import { CLAUDE_DEFINITION } from '@main/ai/providers/claude/definition'
import { CHATGPT_DEFINITION } from '@main/ai/providers/chatgpt/definition'

/**
 * `__sp.visible`, transcribed. jsdom performs no layout, so every element
 * measures 0×0 and would be filtered out; the fixture gives its nodes real
 * geometry instead, which is what a browser would compute.
 */
function visible(node: Element): boolean {
  const rect = node.getBoundingClientRect()
  if (rect.width <= 0 && rect.height <= 0) return false
  const style = getComputedStyle(node)
  return style.visibility !== 'hidden' && style.display !== 'none' && style.opacity !== '0'
}

/** `__sp.pickAll`, transcribed — first selector that matches anything wins. */
function pickAll(selectors: readonly string[]): Element[] {
  for (const selector of selectors) {
    let nodes: Element[] = []
    try {
      nodes = Array.from(document.querySelectorAll(selector))
    } catch {
      continue
    }
    const shown = nodes.filter(visible)
    if (shown.length) return shown
  }
  return []
}

/** Give everything real geometry, standing in for the browser's layout pass. */
function withGeometry(): void {
  for (const el of Array.from(document.querySelectorAll('*'))) {
    el.getBoundingClientRect = () =>
      ({ x: 0, y: 0, top: 0, left: 0, right: 100, bottom: 40, width: 100, height: 40 }) as DOMRect
  }
}

/** One assistant turn, as claude.ai renders it. */
const assistantTurn = (text: string): string =>
  `<div><div class="font-claude-response"><p>${text}</p></div></div>`

/**
 * A conversation. `#surface` carries `.font-claude-message` and is deliberately
 * present from the start: it stands for whichever stable element an ambiguous
 * entry in the list latches onto, which is the whole failure mode.
 */
function conversation(assistantTexts: readonly string[]): void {
  document.body.innerHTML = `
    <div class="font-claude-message" id="surface">
      <div data-testid="user-message"><span class="font-user-message">hello</span></div>
      ${assistantTexts.map(assistantTurn).join('')}
    </div>
  `
  withGeometry()
}

describe('claude assistantMessage', () => {
  it('counts assistant turns and nothing else', () => {
    conversation(['one'])
    const turns = pickAll(CLAUDE_DEFINITION.selectors.assistantMessage)
    expect(turns).toHaveLength(1)
    expect(turns[0].querySelector('p')?.textContent).toBe('one')
  })

  it('grows when a reply arrives — the property a shadowed selector cannot have', () => {
    conversation(['one'])
    const before = pickAll(CLAUDE_DEFINITION.selectors.assistantMessage).length

    conversation(['one', 'two'])
    const after = pickAll(CLAUDE_DEFINITION.selectors.assistantMessage)

    expect(after.length).toBeGreaterThan(before)
    // The new turn is what a baseline-indexed read must land on.
    expect(after[before].querySelector('p')?.textContent).toBe('two')
  })

  it('never resolves to the user’s own message, which would read the prompt back as a reply', () => {
    conversation(['one'])
    for (const turn of pickAll(CLAUDE_DEFINITION.selectors.assistantMessage)) {
      expect(turn.matches('[data-testid="user-message"]')).toBe(false)
      expect(turn.querySelector('[data-testid="user-message"]')).toBeNull()
    }
  })

  it('survives an empty conversation without latching onto page chrome', () => {
    // A fresh /new page: no turns yet. Anything matched here becomes the
    // baseline, and a baseline that never grows is the failure being guarded.
    conversation([])
    expect(pickAll(CLAUDE_DEFINITION.selectors.assistantMessage)).toHaveLength(0)
  })
})

describe('assistantMessage lists generally', () => {
  const definitions = [
    ['claude', CLAUDE_DEFINITION],
    ['chatgpt', CHATGPT_DEFINITION]
  ] as const

  it('leads with the selector that names the provider’s own assistant turn', () => {
    // ChatGPT's own turn class, checked against its definition's head.
    expect(CHATGPT_DEFINITION.selectors.assistantMessage[0]).toContain('conversation-turn')
    // Claude's, likewise. This is the assertion that would have caught the
    // regression: the list previously opened with two entries that cannot match
    // claude.ai, putting the real answer third behind an ambiguous one.
    expect(CLAUDE_DEFINITION.selectors.assistantMessage[0]).toBe('.font-claude-response')
  })

  it('carries no selector belonging to a different provider', () => {
    for (const [id, definition] of definitions) {
      const list = definition.selectors.assistantMessage.join(' ')
      const foreign = id === 'claude' ? 'data-message-author-role' : 'font-claude'
      // A cross-provider entry is dead weight at best and, when it does match,
      // it shadows the entry below it — which is how this broke in the first place.
      expect(list).not.toContain(foreign)
    }
  })
})
