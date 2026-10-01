/**
 * The in-page probe library for web-session providers.
 *
 * Every adapter drives its provider's site by evaluating small, self-contained
 * snippets built here. Keeping them in one place is what makes a provider's
 * `definition.ts` pure data: an adapter contributes *selectors*, this file
 * contributes the *behaviour* that uses them.
 *
 * Rules these snippets follow, without exception:
 *
 *  - They only read the DOM and dispatch input the user could have produced
 *    themselves. Nothing here touches cookies, `localStorage`, auth headers or
 *    any other credential material, and nothing is exfiltrated — return values
 *    are plain text and geometry.
 *  - They never attempt to defeat a provider's protections. A CAPTCHA, a
 *    login wall or a usage limit is *detected* and reported upwards as a
 *    normalised error so the user can act on it.
 *  - They are defensive: a missing selector returns a falsy result rather than
 *    throwing, so a provider redesign degrades to "integration outdated"
 *    instead of an unhandled rejection.
 */

/** Shared helpers injected ahead of every snippet. */
const PRELUDE = `
const __sp = {
  /** First visible element matching any candidate selector, else null. */
  pick(selectors) {
    for (const selector of selectors) {
      let nodes = [];
      try { nodes = Array.from(document.querySelectorAll(selector)); } catch { continue; }
      for (const node of nodes) if (__sp.visible(node)) return node;
    }
    return null;
  },
  /** All visible elements matching the first selector that matches anything. */
  pickAll(selectors) {
    for (const selector of selectors) {
      let nodes = [];
      try { nodes = Array.from(document.querySelectorAll(selector)); } catch { continue; }
      const shown = nodes.filter((node) => __sp.visible(node));
      if (shown.length) return shown;
    }
    return [];
  },
  visible(node) {
    if (!node || !(node instanceof Element)) return false;
    const rect = node.getBoundingClientRect();
    if (rect.width <= 0 && rect.height <= 0) return false;
    const style = getComputedStyle(node);
    return style.visibility !== 'hidden' && style.display !== 'none' && style.opacity !== '0';
  },
  /** Readable text of a message node, with UI chrome (buttons, icons) removed. */
  readable(node) {
    if (!node) return '';
    let clone;
    try { clone = node.cloneNode(true); } catch { return (node.innerText || '').trim(); }
    for (const junk of clone.querySelectorAll('button, svg, [role="button"], [aria-hidden="true"]')) {
      junk.remove();
    }
    const text = clone.innerText != null ? clone.innerText : clone.textContent;
    return (text || '').replace(/\\u00a0/g, ' ').trim();
  },
  center(node) {
    const rect = node.getBoundingClientRect();
    return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
  },
  isEditable(node) {
    return node.isContentEditable || node.tagName === 'TEXTAREA' || node.tagName === 'INPUT';
  }
};
`

/** Wrap a snippet body so it evaluates to a JSON-serialisable value, never throws. */
function snippet(body: string): string {
  return `(() => { try { ${PRELUDE}\n${body} } catch (err) { return { __spError: String(err && err.message || err) }; } })()`
}

/** A page result that failed inside the snippet rather than in Electron. */
export interface PageFailure {
  __spError: string
}

export function isPageFailure(value: unknown): value is PageFailure {
  return Boolean(value) && typeof value === 'object' && '__spError' in (value as object)
}

const json = (value: unknown): string => JSON.stringify(value)

// ---------------------------------------------------------------------------
// Session probes
// ---------------------------------------------------------------------------

/** What a login probe can conclude. `unknown` covers "still loading". */
export type PageLoginState = 'in' | 'out' | 'unknown'

/**
 * Read login state from both directions.
 *
 * Checking for logged-*out* markers as well as logged-in ones is what stops a
 * slow-loading page being reported as signed out — the mistake that makes an app
 * nag a perfectly authenticated user to reconnect.
 */
export function probeLoginScript(loggedIn: string[], loggedOut: string[]): string {
  return snippet(`
    if (__sp.pick(${json(loggedOut)})) return 'out';
    if (__sp.pick(${json(loggedIn)})) return 'in';
    return 'unknown';
  `)
}

/** Detect an in-page usage/rate limit notice and return its text. */
export function probeRateLimitScript(selectors: string[]): string {
  return snippet(`
    const node = __sp.pick(${json(selectors)});
    return node ? __sp.readable(node).slice(0, 300) : null;
  `)
}

// ---------------------------------------------------------------------------
// Composer
// ---------------------------------------------------------------------------

/** What the composer probe reports back. */
export interface ComposerInfo {
  found: boolean
  x: number
  y: number
  editable: boolean
  /** True when the composer already holds text (so it must be cleared first). */
  hasContent: boolean
}

/** Locate the composer and report where to click to focus it. */
export function probeComposerScript(selectors: string[]): string {
  return snippet(`
    const node = __sp.pick(${json(selectors)});
    if (!node) return { found: false, x: 0, y: 0, editable: false, hasContent: false };
    const at = __sp.center(node);
    const value = node.value != null ? node.value : (node.innerText || '');
    return {
      found: true,
      x: at.x,
      y: at.y,
      editable: __sp.isEditable(node),
      hasContent: value.trim().length > 0
    };
  `)
}

/**
 * Focus the composer and select everything in it.
 *
 * Selecting existing content means the subsequent `Input.insertText` replaces a
 * half-typed draft rather than appending to it.
 */
export function focusComposerScript(selectors: string[]): string {
  return snippet(`
    const node = __sp.pick(${json(selectors)});
    if (!node) return false;
    node.focus();
    if (node.value != null) {
      node.setSelectionRange(0, node.value.length);
    } else {
      const range = document.createRange();
      range.selectNodeContents(node);
      const selection = getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
    }
    return true;
  `)
}

/** Read back what the composer currently contains, to verify text landed. */
export function readComposerScript(selectors: string[]): string {
  return snippet(`
    const node = __sp.pick(${json(selectors)});
    if (!node) return null;
    return (node.value != null ? node.value : (node.innerText || '')).trim();
  `)
}

/** Locate an enabled send button and report where to click it. */
export function probeSendButtonScript(selectors: string[]): string {
  return snippet(`
    for (const selector of ${json(selectors)}) {
      let nodes = [];
      try { nodes = Array.from(document.querySelectorAll(selector)); } catch { continue; }
      for (const node of nodes) {
        if (!__sp.visible(node)) continue;
        if (node.disabled || node.getAttribute('aria-disabled') === 'true') continue;
        const at = __sp.center(node);
        return { found: true, x: at.x, y: at.y };
      }
    }
    return { found: false, x: 0, y: 0 };
  `)
}

// ---------------------------------------------------------------------------
// Reply reading
// ---------------------------------------------------------------------------

/** A snapshot of the conversation's assistant turns. */
export interface ReplySnapshot {
  /** How many assistant turns are currently in the DOM. */
  count: number
  /** Readable text of the turn at the requested index, or null if absent. */
  text: string | null
  /** True while the provider is still producing the reply. */
  generating: boolean
}

/**
 * Read the assistant turn at `index` along with the generating state, in one
 * round trip.
 *
 * Streaming is implemented by calling this repeatedly and diffing `text`: the
 * provider's own UI is the source of truth, so SyncPaws never needs to reverse
 * engineer a private streaming endpoint.
 */
export function readReplyScript(
  assistantSelectors: string[],
  generatingSelectors: string[],
  stopSelectors: string[],
  index: number
): string {
  return snippet(`
    const turns = __sp.pickAll(${json(assistantSelectors)});
    const target = turns[${index}] || null;
    const generating =
      Boolean(__sp.pick(${json(generatingSelectors)})) ||
      Boolean(__sp.pick(${json(stopSelectors)}));
    return {
      count: turns.length,
      text: target ? __sp.readable(target) : null,
      generating
    };
  `)
}

/** Count the assistant turns currently rendered. */
export function countRepliesScript(assistantSelectors: string[]): string {
  return snippet(`return __sp.pickAll(${json(assistantSelectors)}).length;`)
}

/** Click the provider's own stop-generation control, if it is showing. */
export function clickStopScript(stopSelectors: string[]): string {
  return snippet(`
    const node = __sp.pick(${json(stopSelectors)});
    if (!node) return false;
    node.click();
    return true;
  `)
}
