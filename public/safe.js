/* Making values safe to write as HTML.

   Headlines, coin names, company summaries, links: most of what this page shows
   was written by strangers, and the panels are written with innerHTML. So every
   value that comes from the server goes through one of these, or through a
   formatter in format.js, before it is written. That includes the ones that
   "should be a number". */

// Text, between tags or inside a quoted attribute.
export const escHtml = (s) =>
  String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&#39;");

// A number as it stands. Anything else becomes a dash.
export const num = (v, fallback = "—") =>
  v !== null && v !== "" && Number.isFinite(Number(v)) ? String(Number(v)) : fallback;

// A class name: one plain word.
export const cssToken = (v) => (/^[a-z0-9_-]+$/i.test(String(v ?? "")) ? String(v) : "unknown");

// An address for href or src. Escaping does not stop `javascript:`, so only
// whole http and https addresses pass. Anything else comes out empty.
export function safeUrl(url) {
  try {
    const { protocol, href } = new URL(String(url));
    return ["http:", "https:"].includes(protocol) ? escHtml(href) : "";
  } catch {
    return "";
  }
}

// A headline that links out. Without a usable address it is still shown.
export function outLink(url, text) {
  const href = safeUrl(url);
  return `<a${href ? ` href="${href}" target="_blank" rel="noopener"` : ""}>${escHtml(text)}</a>`;
}
