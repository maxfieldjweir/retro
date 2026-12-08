import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { createRateLimiter } from '../src/server/rateLimit.js';
import { fakeClock } from './helpers.js';

const limiterAt = (now) => createRateLimiter({ now });

describe('rate limiter', () => {
  it('needs an injected clock', () => {
    assert.throws(() => createRateLimiter(), /now\(\)/);
  });

  it('allows the first three attempts without delay', () => {
    const now = fakeClock();
    const limiter = limiterAt(now);

    for (let i = 0; i < 2; i += 1) {
      assert.equal(limiter.check('a').allowed, true, `attempt ${i + 1}`);
      assert.equal(limiter.fail('a').retryAfterMs, 0);
    }

    // The third failure is the one that starts the waiting.
    assert.equal(limiter.check('a').allowed, true);
    assert.equal(limiter.fail('a').retryAfterMs, 2000);
  });

  it('blocks until the delay has passed', () => {
    const now = fakeClock();
    const limiter = limiterAt(now);

    for (let i = 0; i < 3; i += 1) limiter.fail('a');

    const blocked = limiter.check('a');
    assert.equal(blocked.allowed, false);
    assert.equal(blocked.retryAfterMs, 2000);

    now.advance(1999);
    assert.equal(limiter.check('a').allowed, false);

    now.advance(1);
    assert.equal(limiter.check('a').allowed, true);
  });

  it('doubles the wait with each further failure, up to a cap', () => {
    const now = fakeClock();
    const limiter = limiterAt(now);

    const waits = [];
    for (let i = 0; i < 9; i += 1) {
      waits.push(limiter.fail('a').retryAfterMs);
      now.advance(60_000); // wait it out each time
    }

    assert.deepEqual(waits, [0, 0, 2000, 4000, 8000, 16_000, 30_000, 30_000, 30_000]);
  });

  it('keeps keys independent', () => {
    const now = fakeClock();
    const limiter = limiterAt(now);

    for (let i = 0; i < 4; i += 1) limiter.fail('a');

    assert.equal(limiter.check('a').allowed, false);
    assert.equal(limiter.check('b').allowed, true);
  });

  it('wipes the record on success', () => {
    const now = fakeClock();
    const limiter = limiterAt(now);

    for (let i = 0; i < 4; i += 1) limiter.fail('a');
    assert.equal(limiter.check('a').allowed, false);

    limiter.succeed('a');
    assert.equal(limiter.check('a').allowed, true);
    assert.equal(limiter.fail('a').retryAfterMs, 0, 'counting starts over');
  });

  it('forgets quiet keys so memory cannot grow without bound', () => {
    const now = fakeClock();
    const limiter = limiterAt(now);

    limiter.fail('a');
    limiter.fail('b');
    assert.equal(limiter.size, 2);

    now.advance(11 * 60_000);
    limiter.check('c'); // any check sweeps

    assert.equal(limiter.size, 0);
  });

  it('does not forget a key that is still serving its block', () => {
    const now = fakeClock();
    const limiter = createRateLimiter({ now, forgetAfterMs: 1000, maxDelayMs: 30_000 });

    for (let i = 0; i < 5; i += 1) limiter.fail('a');

    now.advance(2000);
    limiter.check('a');

    assert.equal(limiter.check('a').allowed, false, 'still blocked, so still remembered');
  });

  it('is configurable', () => {
    const now = fakeClock();
    const limiter = createRateLimiter({ now, freeAttempts: 1, baseDelayMs: 500, maxDelayMs: 1000 });

    assert.equal(limiter.fail('a').retryAfterMs, 500);
    assert.equal(limiter.fail('a').retryAfterMs, 1000);
    assert.equal(limiter.fail('a').retryAfterMs, 1000, 'capped');
  });
});
