/**
 * The in-page half of a scroll-walk over a *virtualised* chat list, injected as
 * source text by the WhatsApp and Telegram adapters.
 *
 * Why a walk is needed at all: both clients render only the rows near the
 * viewport (~60 of them) and recycle the rest, so a plain scrape can only ever
 * see the top of an arbitrarily long list. That is the mechanical reason the
 * popup used to show a handful of contacts no matter how many the user had —
 * scanning harder cannot fix it, because the rows are not in the DOM.
 *
 * It lives here, as one definition, for the same reason `IN_PAGE_TIME` does: two
 * adapters deciding independently how to tell "the list moved" from "nothing
 * happened" is how they end up disagreeing, and a single tested implementation
 * is the only way to keep them agreeing.
 *
 * The *loop* deliberately stays host-side (see each adapter's `getAllContacts`),
 * even though running it entirely in one script would save a few round trips.
 * A walk takes a real user's chat list and scrolls it, and a send can arrive at
 * any moment during those seconds — the host has to be able to stop mid-walk and
 * hand the page over. Abortability is worth more here than the round trips.
 */

/**
 * Locate the element that actually scrolls, out of a list of candidate roots.
 *
 * Found by measuring rather than by selector, because which node carries the
 * overflow has changed across client versions and differs between the two
 * Telegram web clients. A root that is itself scrollable wins; failing that, its
 * descendants are scanned. Returns null for a list short enough not to scroll —
 * which is the honest answer "you have seen everything", not a failure.
 */
const SCROLLER_FINDER = /* js */ `
  const spScroller = (roots) => {
    for (const root of roots) {
      const host = $(root);
      if (!host) continue;
      if (host.scrollHeight > host.clientHeight + 8) return host;
      for (const el of $$('div, ul, ol, section', host)) {
        if (el.scrollHeight > el.clientHeight + 8) return el;
      }
    }
    return null;
  };`

/** Result of one step of the walk, as the adapter's host-side loop consumes it. */
export interface ScrollStep {
  /** Rows currently mounted — accumulated host-side across steps. */
  rows: unknown[]
  /** True when the list cannot scroll any further down. */
  atEnd: boolean
  /** True when this step actually moved the list. */
  scrolled: boolean
  /** The scroll offset before this step, so the walk can put the list back. */
  top: number
}

/**
 * One step: read what is mounted, then advance the list by a viewport and wait
 * for the client to render the next window of rows.
 *
 * `rowsScript` is a self-contained body ending in `return`, evaluated in its own
 * scope — so it may declare whatever it likes without clashing with the walk
 * around it.
 *
 * The wait is on the rows' *content* changing, not on `scrollTop`: the offset
 * updates synchronously the instant it is assigned (so it would tell us nothing),
 * while `scrollHeight` stays put for the whole list. Which rows are mounted is
 * the only signal that the client actually did the work.
 */
export const IN_PAGE_SCROLL_STEP = (
  roots: readonly string[],
  rowSelector: string,
  rowsScript: string,
  settleMs: number
): string => /* js */ `
  ${SCROLLER_FINDER}
  // A cheap fingerprint of which rows are mounted. Truncated because the point
  // is only "is this a different window of rows", and full row text would copy
  // every message preview in the list on every step.
  const spRowSignature = (sel) => $$(sel).map((el) => (el.textContent || '').slice(0, 24)).join('|');

  const found = (() => { ${rowsScript} })();
  const scroller = spScroller(${JSON.stringify(roots)});
  if (!scroller) return { rows: found, atEnd: true, scrolled: false, top: 0 };

  const before = spRowSignature(${JSON.stringify(rowSelector)});
  const top = scroller.scrollTop;
  // A viewport less a small overlap, so a row straddling the boundary is read on
  // both sides of it rather than on neither.
  scroller.scrollTop = Math.min(top + Math.max(1, scroller.clientHeight - 24), scroller.scrollHeight);
  const moved = scroller.scrollTop !== top;
  if (moved) {
    await waitUntil(() => spRowSignature(${JSON.stringify(rowSelector)}) !== before, ${settleMs}, 30);
    await sleep(40);
  }
  // Reached the bottom, or the list would not move at all. Both mean the walk is
  // done; the host's own "no new chats" counter is the backstop for a list that
  // reports movement but recycles the same rows forever.
  const atEnd = !moved || scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 4;
  return { rows: found, atEnd, scrolled: moved, top };`

/**
 * Put the list back where the walk found it. The user's own chat window is the
 * one being scrolled while they may be looking at it, so a walk that ends at the
 * bottom of their history is a visible bug, not a tidy-up detail.
 */
export const IN_PAGE_SCROLL_RESTORE = (roots: readonly string[], top: number): string => /* js */ `
  ${SCROLLER_FINDER}
  const scroller = spScroller(${JSON.stringify(roots)});
  if (scroller) scroller.scrollTop = ${Math.max(0, Math.floor(top))};
  return true;`

/** Result of one backward step through a message thread. */
export interface ScrollBackStep {
  /** Everything currently mounted, read by `rowsScript`. */
  rows: unknown[]
  /** True when the client had nothing older left to prepend. */
  atTop: boolean
  /** True when this step produced a different window of rows. */
  changed: boolean
  /** The offset before this step, so a walk can report where it started. */
  top: number
}

/**
 * One step *backwards* through a thread, for reading history rather than
 * contacts.
 *
 * The same measurement finds the scroller as {@link IN_PAGE_SCROLL_STEP} uses —
 * which node carries the overflow has changed across client versions, so it is
 * found by measuring rather than by selector — but the direction, and the way
 * "there is more" is decided, are both different enough to need their own
 * definition.
 *
 * Three things about scrolling *up* through a chat, all of which this encodes:
 *
 *  - The client prepends the next batch of older messages in response to a
 *    scroll *event*, and then restores the reader's place by pushing `scrollTop`
 *    back down. So the offset is not the cursor — a thread parked at 0 still has
 *    history behind it — and a step that only looks at `scrollTop` concludes the
 *    thread is finished when it has barely started. Progress is therefore
 *    measured by which rows are mounted, the same signal the chat-list walk uses
 *    and for the same reason.
 *  - For the same reason the offset is re-assigned *and* a scroll event
 *    dispatched even when it cannot move. Assigning a value the element already
 *    holds emits nothing, so a thread sitting at 0 would never ask for more.
 *  - `atTop` is only reported once the offset is at 0 *and* the client had
 *    nothing to prepend. Either alone is a lie: at 0 with more coming is the
 *    normal state midway through a walk.
 */
export const IN_PAGE_SCROLL_BACK_STEP = (
  roots: readonly string[],
  rowSelector: string,
  rowsScript: string,
  settleMs: number
): string => /* js */ `
  ${SCROLLER_FINDER}
  const sel = ${JSON.stringify(rowSelector)};
  const spRowSignature = () => $$(sel).map((el) => (el.textContent || '').slice(0, 24)).join('|');

  const found = (() => { ${rowsScript} })();
  const scroller = spScroller(${JSON.stringify(roots)});
  if (!scroller) return { rows: found, atTop: true, changed: false, top: 0 };

  const before = spRowSignature();
  const top = scroller.scrollTop;
  // A viewport less a small overlap, so a row straddling the boundary is read on
  // both sides of it rather than on neither.
  if (top > 1) scroller.scrollTop = Math.max(0, top - Math.max(1, scroller.clientHeight - 24));
  scroller.dispatchEvent(new Event('scroll', { bubbles: true }));

  const changed = Boolean(await waitUntil(() => spRowSignature() !== before, ${settleMs}, 30));
  await sleep(40);
  return {
    rows: found,
    atTop: top <= 1 && !changed,
    changed,
    top
  };`

/**
 * Put the thread back at the newest message.
 *
 * A history walk leaves the user's own conversation scrolled up into last
 * month, in the window they may be looking at. Restoring the bottom is part of
 * the walk, not a courtesy after it.
 */
export const IN_PAGE_SCROLL_BOTTOM = (roots: readonly string[]): string => /* js */ `
  ${SCROLLER_FINDER}
  const scroller = spScroller(${JSON.stringify(roots)});
  if (scroller) scroller.scrollTop = scroller.scrollHeight;
  return true;`
