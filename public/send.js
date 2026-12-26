/* Ask the server to change something. Resolves with its reply, or throws an
   error whose message is the server's own reason for saying no. */
export async function send(url, body = {}) {
  let res;
  try {
    res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  } catch {
    throw new Error("Could not reach the server.");
  }
  const reply = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(reply.error || `The server answered with status ${res.status}.`);
  return reply;
}
