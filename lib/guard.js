// Who may change a paper book. The server answers the whole local network, so that a
// phone can show the dashboard, and any website can make a browser send requests to
// localhost. Reading is harmless. A reset is not: it ends a record of months.
//
// So a change must come from this computer, must be addressed to it by a local name,
// and must not come from another site's page.

const THIS_COMPUTER = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);
const LOCAL_NAME = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i;

function isFromSamePage(origin, host) {
  if (!origin) return true; // a command-line tool, not a browser page
  try {
    return new URL(origin).host === host;
  } catch {
    return false; // "null", which browsers send for pages without an address
  }
}

export function localWritesOnly(req, res, next) {
  const { host = "", origin } = req.headers;
  const type = req.headers["content-type"];
  if (!THIS_COMPUTER.has(req.socket.remoteAddress) || !LOCAL_NAME.test(host) || !isFromSamePage(origin, host)) {
    return res.status(403).json({ error: "The paper books can only be changed on the computer that runs PaperTrail. Open the dashboard there, at its localhost address." });
  }
  if (type && !/^application\/json\b/i.test(type)) {
    return res.status(415).json({ error: "Send this request as JSON, with the header Content-Type: application/json." });
  }
  next();
}
