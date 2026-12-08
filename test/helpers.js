// Deterministic doubles for the two things core has injected into it.

import { Session } from '../src/core/session.js';

/** mulberry32 — small, fast, and repeatable for a given seed. */
export function seededRandom(seed = 1) {
  let state = seed >>> 0;

  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A clock the test drives by hand. */
export function fakeClock(start = 1_700_000_000_000) {
  let t = start;
  const now = () => t;
  now.advance = (ms) => { t += ms; return t; };
  now.set = (ms) => { t = ms; return t; };
  return now;
}

export function makeSession(options = {}) {
  return new Session({
    now: options.now ?? fakeClock(),
    random: options.random ?? seededRandom(options.seed ?? 42),
    ...options,
  });
}

/** Joins n participants and returns their tokens. */
export function joinAll(session, n) {
  const tokens = [];
  for (let i = 0; i < n; i += 1) {
    const token = `token-${i}`;
    const result = session.join(token);
    if (!result.ok) throw new Error(`join ${i} failed: ${result.error}`);
    tokens.push(token);
  }
  return tokens;
}

/** Moves a fresh session to a phase, joining `participants` along the way. */
export function sessionAt(phase, { participants = 2, ...options } = {}) {
  const session = makeSession(options);
  const tokens = joinAll(session, participants);

  const path = ['collect', 'vote', 'discuss'];
  for (const step of path) {
    if (session.phase === phase) break;
    session.advance();
    if (step === phase) break;
  }

  return { session, tokens };
}
