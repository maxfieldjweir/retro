// The four-digit join code the host reads out.

export function generateCode(random) {
  const value = Math.min(9999, Math.floor(random() * 10000));
  return String(value).padStart(4, '0');
}

export const isCodeShaped = (value) => typeof value === 'string' && /^\d{4}$/.test(value);

/**
 * Constant-time-ish comparison. Not a security boundary — the rate limiter is —
 * but there is no reason to leak a prefix match through timing either.
 */
export function codeMatches(expected, given) {
  if (!isCodeShaped(given) || !isCodeShaped(expected)) return false;

  let diff = 0;
  for (let i = 0; i < 4; i += 1) diff |= expected.charCodeAt(i) ^ given.charCodeAt(i);
  return diff === 0;
}
