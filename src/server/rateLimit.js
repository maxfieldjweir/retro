// Slows down code guessing.
//
// A four-digit code is only 10,000 possibilities, so without this someone on
// the network could walk the whole space in seconds. Three tries are free, then
// each further failure doubles the wait.
//
// Keyed twice by the caller: once per connection (what the brief asks for) and
// once per address, so that reconnecting does not hand out a fresh allowance.

const DEFAULTS = {
  freeAttempts: 3,
  baseDelayMs: 2000,
  maxDelayMs: 30_000,
  // Forget an address that has behaved for a while, so memory cannot grow.
  forgetAfterMs: 10 * 60_000,
};

export function createRateLimiter({ now, ...options } = {}) {
  if (typeof now !== 'function') throw new Error('rate limiter requires now() to be injected');

  const config = { ...DEFAULTS, ...options };
  const entries = new Map();

  const entryFor = (key) => {
    const existing = entries.get(key);
    if (existing) return existing;

    const fresh = { failures: 0, blockedUntil: 0, touchedAt: now() };
    entries.set(key, fresh);
    return fresh;
  };

  function sweep() {
    const cutoff = now() - config.forgetAfterMs;
    for (const [key, entry] of entries) {
      if (entry.touchedAt < cutoff && entry.blockedUntil < now()) entries.delete(key);
    }
  }

  return {
    /** May this key attempt right now? */
    check(key) {
      sweep();
      const entry = entries.get(key);
      if (!entry) return { allowed: true, retryAfterMs: 0 };

      const wait = entry.blockedUntil - now();
      return wait > 0 ? { allowed: false, retryAfterMs: wait } : { allowed: true, retryAfterMs: 0 };
    },

    /** Record a wrong code. Returns how long this key must now wait. */
    fail(key) {
      const entry = entryFor(key);
      entry.failures += 1;
      entry.touchedAt = now();

      if (entry.failures < config.freeAttempts) return { retryAfterMs: 0, failures: entry.failures };

      const steps = entry.failures - config.freeAttempts;
      const delay = Math.min(config.baseDelayMs * 2 ** steps, config.maxDelayMs);
      entry.blockedUntil = now() + delay;

      return { retryAfterMs: delay, failures: entry.failures };
    },

    /** A correct code wipes the slate. */
    succeed(key) {
      entries.delete(key);
    },

    forget(key) {
      entries.delete(key);
    },

    get size() {
      return entries.size;
    },
  };
}
