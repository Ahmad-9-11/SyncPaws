/**
 * The in-page timestamp reader, injected as *source text* ahead of a chat-list
 * scrape by both the WhatsApp and Telegram adapters.
 *
 * It lives here, as one definition, for the same reason `CLEAN_NAME` and
 * `NAME_MATCHES` do in `whatsapp.ts`: two adapters deciding independently what a
 * timestamp label looks like is how they end up disagreeing about it, and the
 * only way to keep a single tested implementation is to *have* a single
 * implementation.
 *
 * Division of labour, deliberately strict:
 *   - this snippet decides which strings are worth offering as a candidate;
 *   - `@shared/recency` is the sole authority on what a candidate *means*.
 *
 * That split is what makes a wrong answer impossible. This code may pick a
 * string that isn't really a time (nothing here is omniscient about a page's
 * markup), and the cost of that is a *missed* timestamp — the row falls back to
 * being anchored to a readable neighbour. It can never produce a wrong one,
 * which matters because a wrong `lastActivityAt` silently reorders the user's
 * contact list rather than failing visibly.
 *
 * Exported as a string because it runs in the platform's page, not here.
 */
export const IN_PAGE_TIME = /* js */ `
  // Whole-label shapes only. A last-message preview that merely *mentions* a time
  // ("see you at 12:30") must never be read as the row's timestamp, so every
  // pattern here has to match the entire label rather than merely occur in it.
  const SP_TIME_SHAPES = [
    /^\\d{1,2}:\\d{2}(?:\\s*[AP]M)?$/i,                   // 3:36 PM / 15:36
    /^\\d{4}-\\d{1,2}-\\d{1,2}$/,                        // 2026-09-26
    /^\\d{1,4}[\\/.-]\\d{1,2}(?:[\\/.-]\\d{2,4})?(?:,\\s*\\d{1,2}:\\d{2}(?:\\s*[AP]M)?)?$/i,
    /^[\\p{L}]{2,12}$/u,                                 // Yesterday / Monday / lundi
    /^[\\p{L}]{2,12}\\s+\\d{1,2}$/u,                     // Sep 26
    /^\\d{1,2}\\s+[\\p{L}]{2,12}$/u                      // 26 September
  ];
  const spLooksLikeTime = (value) =>
    !!value && value.length <= 24 && SP_TIME_SHAPES.some((re) => re.test(value));

  // WhatsApp carries the absolute datetime on a title attribute
  // ("9/26/2026, 3:36 PM"), which is the most precise label the page offers.
  // Requiring a digit is what keeps "Delivered" and "Read" — also titles on a
  // chat row — out of the running without having to name their containers, which
  // is what makes this survive WhatsApp's hashed class churn.
  const spTimeFromTitle = (row, isSkip) => {
    for (const el of $$('[title]', row)) {
      if (isSkip(el)) continue;
      const title = (el.getAttribute('title') || '').trim();
      if (title && title.length <= 48 && /\\d{1,4}[\\/.-]\\d{1,2}|\\d{1,2}:\\d{2}/.test(title)) {
        return title;
      }
    }
    return '';
  };

  // Leaves only, so a container's whole subtree text can never be read as a
  // label. Selected with '*' rather than by tag name because the tag a timestamp
  // sits in has changed across client versions (span, div, b, time): the shape
  // gate below is what filters, and naming tags here would only mean losing the
  // label the next time one of them changes. 'exclude' drops the row's own name,
  // which is a leaf as well whenever the title selector misses — "Alice" must not
  // be offered up as a timestamp.
  const spTimeFromLeaves = (row, isSkip, exclude) => {
    for (const el of $$('*', row)) {
      if (el.children.length || isSkip(el)) continue;
      const value = text(el);
      if (!value || value === exclude) continue;
      if (spLooksLikeTime(value)) return value;
    }
    return '';
  };
`
