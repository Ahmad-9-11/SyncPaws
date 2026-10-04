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
  /**
   * Readable text of a message node, with UI chrome (buttons, icons) removed.
   *
   * Code is re-fenced. Every provider renders a code block as pre > code, which
   * carries no textual fence: read as plain text, a fenced block and a paragraph
   * are indistinguishable, so a reply arrived with its code merged into its
   * prose and the renderer — which looks for fences — had no block to box. Each
   * pre is lifted out into a placeholder, the rest of the turn is read, and the
   * code is spliced back in wrapped in real fences. Inline code gets its single
   * backticks back for the same reason.
   *
   * The surrounding structure comes from block-level boundaries rather than from
   * innerText. This runs on a detached clone, and innerText on a node that is
   * not being rendered is specified to fall back to textContent — which silently
   * drops the line break between a paragraph and the list that follows it.
   */
  readable(node) {
    if (!node) return '';
    let clone;
    try { clone = node.cloneNode(true); } catch { return (node.textContent || '').trim(); }
    for (const junk of clone.querySelectorAll('button, svg, [role="button"], [aria-hidden="true"]')) {
      junk.remove();
    }

    const fence = String.fromCharCode(96).repeat(3);
    const blocks = [];
    for (const pre of Array.from(clone.querySelectorAll('pre'))) {
      const codeEl = pre.querySelector('code') || pre;
      const cls = String(codeEl.className || '') + ' ' + String(pre.className || '');
      const lang = (cls.match(/language-([a-z0-9+#._-]+)/i) || [])[1] || '';
      blocks.push(lang + '\\n' + (codeEl.textContent || '').replace(/\\s+$/, ''));
      const holder = document.createTextNode('\\u0000B' + (blocks.length - 1) + '\\u0000');
      if (pre.parentNode) pre.parentNode.replaceChild(holder, pre);
    }

    const tick = String.fromCharCode(96);
    for (const code of Array.from(clone.querySelectorAll('code'))) {
      const holder = document.createTextNode(tick + (code.textContent || '') + tick);
      if (code.parentNode) code.parentNode.replaceChild(holder, code);
    }

    // A paragraph, a list item, a heading and a row each end the line they were
    // on; a br is the boundary itself.
    for (const el of Array.from(clone.querySelectorAll('p, li, h1, h2, h3, h4, h5, h6, br, tr'))) {
      const brk = document.createTextNode('\\n');
      if (!el.parentNode) continue;
      if (el.tagName === 'BR') el.parentNode.replaceChild(brk, el);
      else el.parentNode.insertBefore(brk, el.nextSibling);
    }

    let text = (clone.textContent || '').replace(/\\u00a0/g, ' ');
    for (let i = 0; i < blocks.length; i++) {
      text = text.split('\\u0000B' + i + '\\u0000').join(fence + blocks[i] + '\\n' + fence);
    }
    return text.replace(/\\n{3,}/g, '\\n\\n').trim();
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

/**
 * As {@link snippet}, for bodies that need to await inside the page.
 *
 * The IIFE itself is async, and Electron awaits a promise returned from
 * `executeJavaScript`, so the value still arrives resolved — with the same
 * never-throws containment around it.
 */
function asyncSnippet(body: string): string {
  return `(async () => { try { ${PRELUDE}\n${body} } catch (err) { return { __spError: String(err && err.message || err) }; } })()`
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
    const signedIn = __sp.pick(${json(loggedIn)});
    const signedOut = __sp.pick(${json(loggedOut)});
    // Both markers are read before either is believed. These front-ends render an
    // account button and a sign-in link at the same time while they hydrate, and
    // the previous order — logged-out checked first, returning on the first hit —
    // turned that into a confident "signed out" for a user who was signed in. The
    // cost of the mistake is a sign-in prompt, so the asymmetry is the wrong way
    // round: an ambiguous page is reported as ambiguous and the caller decides.
    if (signedIn && !signedOut) return 'in';
    if (signedOut && !signedIn) return 'out';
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

/**
 * A file a turn offers for download.
 *
 * `url` is either a page URL the provider's own page can still fetch, or
 * `sp:control:<n>` — a download control that is not a link, addressed by its
 * position in the turn and clicked on demand.
 */
export interface PageAttachment {
  name: string
  /** Lowercase extension without the dot, when the name or URL yields one. */
  ext: string | null
  url: string
}

/** A snapshot of the conversation's assistant turns. */
export interface ReplySnapshot {
  /** How many assistant turns are currently in the DOM. */
  count: number
  /** Readable text of the turn at the requested index, or null if absent. */
  text: string | null
  /** True while the provider is still producing the reply. */
  generating: boolean
  /**
   * True when the turn carries the provider's finished-answer affordance.
   *
   * `null` when the definition configures no such selector, which is a different
   * fact from `false`: the caller cannot distinguish "not finished" from "this
   * provider has nothing to say about it", and must not conclude either way.
   */
  complete: boolean | null
  /** Files this turn offers for download. */
  files: PageAttachment[]
}

/**
 * Read the newest assistant turn along with the generating state, in one round
 * trip.
 *
 * Streaming is implemented by calling this repeatedly and diffing `text`: the
 * provider's own UI is the source of truth, so SyncPaws never needs to reverse
 * engineer a private streaming endpoint.
 *
 * `count` is reported so the caller can tell "the thread grew" from "the newest
 * turn changed", but it is deliberately *not* how the turn is addressed — see
 * the note on `targetIndex` below, which is the fix for a reply that timed out
 * as missing on one run and was replayed from an earlier answer on the next.
 */
export function readReplyScript(
  assistantSelectors: string[],
  generatingSelectors: string[],
  stopSelectors: string[],
  turnCompleteSelectors: string[] = []
): string {
  return snippet(`
    const turns = __sp.pickAll(${json(assistantSelectors)});

    /**
     * The turn being read is the NEWEST one, never an index into the list.
     *
     * Counting used to address it — the caller captured how many turns existed
     * before sending and read that slot afterwards — and on a front-end that
     * virtualises its thread that is wrong in both directions at once. A turn
     * scrolled out of the render window is not in \`turns\` at all, so the list
     * can come back *shorter* than the baseline (the count never exceeds it, and
     * a reply that is sitting on screen times out as "did not respond"), or the
     * baseline can be captured *long* (and the slot lands on an older answer,
     * which is then replayed as though it were the new one).
     *
     * The newest turn is the one thing a virtualised list always keeps rendered,
     * so it is the only slot that means the same thing before and after a send.
     * Who counts as "new" is then decided by the caller, from the content it
     * recorded before sending rather than from a position.
     */
    const targetIndex = turns.length ? turns.length - 1 : 0;
    const target = turns.length ? turns[targetIndex] : null;
    const generating =
      Boolean(__sp.pick(${json(generatingSelectors)})) ||
      Boolean(__sp.pick(${json(stopSelectors)}));

    // Scoped to *this* turn, not to the document. The action row of an earlier
    // answer says nothing about the one still streaming, and every thread has a
    // row of them — a document-wide lookup would find the previous answer's
    // and call the new turn finished the moment it started.
    const completeSelectors = ${json(turnCompleteSelectors)};
    const complete = completeSelectors.length === 0 ? null : Boolean(target && completeSelectors.some((sel) => {
      try { return Array.from(target.querySelectorAll(sel)).some((node) => __sp.visible(node)); } catch (e) { return false; }
    }));

    /**
     * Files the turn offers.
     *
     * Two shapes have to be covered. A generated file is usually an anchor —
     * either with a download attribute and a blob: href, or a plain link to a
     * file extension. But some providers render the download as a button that
     * runs their own export, with no href at all; those are kept as positional
     * handles and clicked on demand, since clicking is the only way to make the
     * provider produce the bytes. Nothing is clicked here — reading a turn must
     * stay free of side effects.
     *
     * Citation and source links are deliberately not files. What separates the
     * two is not the URL — a citation to a PDF and a generated CSV are spelled
     * identically — but whether the page marks the link as a download. See
     * {@link isDownload} below.
     */
    const filesOf = (root) => {
      if (!root) return [];
      const base = (u) => {
        try { return decodeURIComponent(String(u || '').split(/[?#]/)[0].split('/').pop() || ''); } catch (e) { return ''; }
      };
      const out = [];
      const keyed = new Set();
      const add = (name, url) => {
        const clean = String(name || '').replace(/\\s+/g, ' ').trim().slice(0, 160);
        const fromName = (clean.match(/\\.([a-z0-9]{1,8})$/i) || [])[1];
        const ext = String(fromName || (base(url).match(/\\.([a-z0-9]{1,8})$/i) || [])[1] || '').toLowerCase();
        const key = (clean || base(url)).toLowerCase() + '|' + url;
        if (keyed.has(key)) return;
        keyed.add(key);
        out.push({ name: clean || base(url) || 'file', ext: ext || null, url });
      };

      for (const el of Array.from(root.querySelectorAll('a[href], button, [role="button"]'))) {
        const href = el.getAttribute('href') || '';
        const label = (el.getAttribute('aria-label') || el.getAttribute('title') || el.textContent || '').trim();
        const isLink = el.tagName === 'A' && !!href;

        /**
         * Marked as a download by the page itself, or served from memory.
         *
         * This used to accept any link whose basename ended in a file-ish
         * extension, and that arm is deleted on purpose. It is what a reply
         * arriving as "a box with no text or anything" was made of: a citation
         * to a PDF, a paper or a dataset looks exactly like a generated file
         * from the URL alone, so ordinary source links became download chips —
         * and a bubble whose turn "offers files" renders those chips beside a
         * body that was never the answer.
         *
         * A real attachment says so itself: a download attribute on the anchor,
         * or a blob:/data: href, which is what a file generated in the page
         * looks like. A citation does neither.
         *
         * (No backticks in this block: it is inside a template literal, where a
         * backtick ends the string. Comments are not exempt.)
         */
        const isDownload = isLink && (el.hasAttribute('download') || /^(blob:|data:)/.test(href));

        if (isDownload) {
          // A bare "Download" label names the button, not the file — better to
          // fall back to the URL's own basename than to offer to save "Download".
          const named = el.getAttribute('download') || label;
          add(/^download$/i.test(named) ? '' : named, href);
        } else if (!isLink && /^(download|save|export|get file|descargar|telecharger)\\b/i.test(label)) {
          add(label, 'sp:control');
        }
      }

      // Positional handles are assigned after de-duplication so the index the
      // click script re-derives matches the one the user's chip carries, and are
      // stamped with the turn they belong to so the click can find them again
      // after the thread has grown.
      let next = 0;
      for (const file of out) {
        if (file.url === 'sp:control') file.url = 'sp:control:' + targetIndex + ':' + (next++);
      }
      return out.slice(0, 6);
    };

    return {
      count: turns.length,
      text: target ? __sp.readable(target) : null,
      generating,
      complete,
      files: target ? filesOf(target) : []
    };
  `)
}

/** Count the assistant turns currently rendered. */
export function countRepliesScript(assistantSelectors: string[]): string {
  return snippet(`return __sp.pickAll(${json(assistantSelectors)}).length;`)
}

/** What the provider's page looked like at the moment a turn produced nothing. */
export interface NoReplyDiagnosis {
  /** The page we were actually on — a login detour or a redirect shows up here. */
  url: string
  /** What is still sitting in the composer. Non-empty means the prompt never left. */
  composerText: string
  /** Whether the page says it is still working. */
  generating: boolean
  /** Whether the stop control is showing — the same fact from the other direction. */
  stopShowing: boolean
  /** Every assistant-turn selector, and how many nodes it matches, visible and total. */
  turns: Array<{ selector: string; matched: number; visible: number }>
  /** Tail of the page's own text, which catches an error banner we do not parse. */
  excerpt: string
}

/**
 * Explain a turn that produced no reply, from the page itself.
 *
 * "Did not respond" is the honest thing to tell a user but a useless thing to
 * tell an engineer: it is what this driver reports for half a dozen unrelated
 * situations, and the difference between them is the whole fix. A prompt still
 * sitting in the composer means the submit never landed; a stop button showing
 * means the provider is answering and our reader cannot see it; a login URL means
 * a navigation took the page away mid-turn. Rather than send someone back to the
 * page to find out, the page is asked once, here.
 *
 * Reports *every* candidate selector separately rather than the one that won,
 * because when a reply has arrived and nothing matched, the useful fact is which
 * of the provider's shapes is still there and which has gone — that is the whole
 * content of an integration update.
 *
 * The excerpt is the tail rather than the head: in a chat the newest content is
 * at the bottom, and an error the provider renders in place is exactly that.
 */
export function diagnoseNoReplyScript(
  composerSelectors: string[],
  assistantSelectors: string[],
  generatingSelectors: string[],
  stopSelectors: string[]
): string {
  return snippet(`
    const composer = __sp.pick(${json(composerSelectors)});
    const composerText = composer
      ? String(composer.value != null ? composer.value : (composer.innerText || '')).trim()
      : '';

    const turns = ${json(assistantSelectors)}.map((selector) => {
      let nodes = [];
      try { nodes = Array.from(document.querySelectorAll(selector)); }
      catch (e) { return { selector, matched: -1, visible: -1 }; }
      return {
        selector,
        matched: nodes.length,
        visible: nodes.filter((node) => __sp.visible(node)).length
      };
    });

    const main = document.querySelector('main') || document.querySelector('#main') || document.body;
    const excerpt = main ? String(main.innerText || '').replace(/\\s+/g, ' ').trim() : '';

    return {
      url: location.href,
      composerText: composerText.slice(0, 120),
      generating: Boolean(__sp.pick(${json(generatingSelectors)})),
      stopShowing: Boolean(__sp.pick(${json(stopSelectors)})),
      turns,
      excerpt: excerpt.slice(-400)
    };
  `)
}

/** The outcome of resolving one attachment against the provider's page. */
export interface PageFileResult {
  ok: boolean
  /** The file's bytes, when the page could reach them itself. */
  dataUrl?: string
  /** The type the page reported for those bytes. */
  type?: string
  /**
   * True when the provider's own download control was pressed instead, so the
   * provider's save flow produces the file and Electron's download machinery
   * takes over from there.
   */
  clicked?: boolean
  /**
   * `gone` — the attachment is no longer in the page, so the bytes cannot be
   * reached again. `failed` — it is there but neither path produced anything.
   */
  reason?: 'gone' | 'failed'
}

/**
 * Turn one attachment handle back into a file.
 *
 * Two paths, in order of how much we can guarantee. A link the page can still
 * fetch is read here and handed back as a data URL, so the save is silent and
 * lands exactly where SyncPaws says it did. A control that is a button — some
 * providers only produce a file when their own export is pressed — is clicked
 * instead, and the provider decides what happens next.
 */
export function downloadFileScript(
  assistantSelectors: string[],
  handle: string
): string {
  return asyncSnippet(`
    const handle = ${json(handle)};
    const isDownloadLabel = (el) => {
      const label = (el.getAttribute('aria-label') || el.getAttribute('title') || el.textContent || '').trim();
      return /^(download|save|export|get file|descargar|telecharger)\\b/i.test(label);
    };

    const turns = __sp.pickAll(${json(assistantSelectors)});
    const parts = String(handle).split(':');
    let el = null;

    if (parts[0] === 'sp' && parts[1] === 'control') {
      const turn = turns[parseInt(parts[2], 10)];
      if (turn) {
        // The same query the reader used, in the same document order, so the
        // index means here exactly what it meant then.
        const controls = Array.from(turn.querySelectorAll('a[href], button, [role="button"]'))
          .filter((node) => node.tagName !== 'A' && isDownloadLabel(node));
        el = controls[parseInt(parts[3], 10)] || null;
      }
    } else {
      const inTurns = [];
      for (const turn of turns) inTurns.push(...Array.from(turn.querySelectorAll('a[href]')));
      el =
        inTurns.find((a) => a.getAttribute('href') === handle) ||
        Array.from(document.querySelectorAll('a[href]')).find((a) => a.getAttribute('href') === handle) ||
        null;
    }

    if (!el) return { ok: false, reason: 'gone' };

    const href = el.getAttribute('href') || '';
    if (href) {
      try {
        const resp = await fetch(href);
        const blob = await resp.blob();
        const dataUrl = await new Promise((resolve) => {
          const reader = new FileReader();
          reader.onloadend = () => resolve(reader.result);
          reader.onerror = () => resolve(null);
          reader.readAsDataURL(blob);
        });
        if (typeof dataUrl === 'string' && dataUrl.length > 0) {
          return { ok: true, dataUrl, type: blob.type || '' };
        }
      } catch (e) {
        // Fall through: the provider's own control may still manage it.
      }
    }

    try {
      el.click();
      return { ok: true, clicked: true };
    } catch (e) {
      return { ok: false, reason: 'failed' };
    }
  `)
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
