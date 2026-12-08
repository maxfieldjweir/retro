// The anonymous per-browser identity.
//
// This token is how the server knows which cards are yours and how many votes
// you have left. It is never shown to anyone, never sent to another client, and
// never leaves this browser except to the retro server.
//
// crypto.randomUUID is deliberately NOT used: it is secure-context only, and
// participants arrive over plain http:// on a LAN, where it is undefined.

const KEY = 'retro:identity';

function randomToken() {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

function read() {
  try {
    const raw = localStorage.getItem(KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    // Private browsing, blocked storage, or corrupt JSON: start fresh.
    return null;
  }
}

function write(identity) {
  try {
    localStorage.setItem(KEY, JSON.stringify(identity));
  } catch {
    // Storage is a convenience. Without it, a reload looks like a new person,
    // which costs a reconnecting participant their cards — but never breaks.
  }
}

/**
 * Returns the token to use for `code`. The same browser rejoining the same
 * session keeps its cards and votes; a different session starts clean.
 */
export function identityFor(code) {
  const stored = read();
  if (stored?.code === code && typeof stored.token === 'string') return stored.token;

  const token = randomToken();
  write({ code, token, confirmed: false });
  return token;
}

/** The server accepted this code, so a reload may reuse it. */
export function confirmIdentity(code) {
  const stored = read();
  if (stored?.code === code) write({ ...stored, confirmed: true });
}

/** Called when the server reports a different session on the same code. */
export function resetIdentity(code) {
  const token = randomToken();
  write({ code, token, confirmed: true });
  return token;
}

/**
 * Last code the server actually accepted, so a reload skips the keypad.
 * Deliberately not "the last code typed" — otherwise a typo would be retried
 * on every reload, burning attempts against the rate limiter.
 */
export function lastCode() {
  const stored = read();
  return stored?.confirmed ? stored.code : null;
}
