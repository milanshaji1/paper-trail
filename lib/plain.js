// Text from outside: headlines, company and coin names, typed notes. The dashboard
// builds its page from strings, so a name with a tag or a double quote in it would
// become part of the page. These look-alikes read the same and do nothing.
export const plain = (text) =>
  String(text ?? "").replace(/</g, "‹").replace(/>/g, "›").replace(/(^|[\s(])"/g, "$1“").replace(/"/g, "”");

// A link or picture address from outside, with its quotes encoded. Empty unless it is
// on the web, because a "javascript:" address would run code.
export function httpUrl(address) {
  try {
    const url = new URL(String(address));
    return ["http:", "https:"].includes(url.protocol) ? url.href : "";
  } catch {
    return "";
  }
}
