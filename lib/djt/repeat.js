// Has this already been said?
//
// He reposts his own posts, and the Federal Register prints the White House's
// documents a few days after they are signed. Both are the same news twice. The
// opposite mistake is worse, though: "25% on steel" and "50% on steel" share
// nearly every word, and only one of them has already reached the phone. So any
// name or number that was not there before makes it new.

// A repost starts "RT @handle" or "RT: link", welded to the first word he wrote.
const REPOST = /^RT\b:?\s*(?:@realDonaldTrump|https?:\/\/\S*\/\d+|@\w+)/;

const words = (text) =>
  text.replace(REPOST, " ").replace(/https?:\/\/\S+/g, " ").match(/[A-Za-z]+|\d(?:[\d,.]*\d)?/g) || [];

/** True when `earlier` already has every name and number in `text`, and nearly every other word. */
export function repeats(text, earlier) {
  const before = new Set(words(earlier).map((w) => w.toLowerCase()));
  const now = new Set(words(text));
  const distinct = new Set([...now].map((w) => w.toLowerCase())).size;
  const added = [...now].filter((w) => !before.has(w.toLowerCase()));

  // A few common words turn up in any long post by chance, so a short text has
  // to be the same text.
  if (distinct < 10) return distinct > 0 && !added.length && before.size === distinct;
  return !added.some((w) => /^[A-Z\d]/.test(w)) && added.length <= distinct * 0.05;
}

/** How much of each post the alert log keeps, and so how much can be compared. */
export const LOGGED_CHARS = 600;
const WEEK_MS = 7 * 864e5;

/**
 * Compares each post with the alerts of the week before it. Offer posts oldest
 * first: one that is not a repeat counts as an alert from then on, so a post and
 * its repost can arrive in the same run.
 * @param {Array<{ts:number, text:string}>} alerts  the alert log
 */
export function repeatCheck(alerts = []) {
  const told = alerts.map(({ ts, text }) => ({ ts, text }));
  return (post) => {
    let text = post.text;
    // Drop the word the cut goes through: half a name would read as a new one.
    if (text.length > LOGGED_CHARS) text = text.slice(0, LOGGED_CHARS).replace(/\S+$/, "");
    if (told.some((a) => post.ts - a.ts <= WEEK_MS && repeats(text, a.text))) return true;
    told.push({ ts: post.ts, text });
    return false;
  };
}
