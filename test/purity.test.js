// Core purity is an architectural promise, not a style preference: it is what
// makes phases and shuffles testable and what would let this module move to a
// cloud server untouched. Worth enforcing mechanically rather than by habit.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { Session } from '../src/core/session.js';
import { makeSession, seededRandom } from './helpers.js';

const CORE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../src/core');

// Comments describe the rules in prose ("this window is projected to the
// room"), so they are stripped before the checks run — otherwise the test
// punishes explaining itself.
const stripComments = (source) => source
  .replace(/\/\*[\s\S]*?\*\//g, ' ')
  .replace(/(^|[^:])\/\/.*$/gm, '$1');

const coreFiles = fs.readdirSync(CORE)
  .filter((name) => name.endsWith('.js'))
  .map((name) => ({
    name,
    source: stripComments(fs.readFileSync(path.join(CORE, name), 'utf8')),
  }));

describe('core stays pure', () => {
  it('has files to check', () => {
    assert.ok(coreFiles.length >= 6, 'expected the core modules to be present');
  });

  it('never reads the clock directly', () => {
    for (const { name, source } of coreFiles) {
      assert.ok(!/Date\.now|new Date\(\)/.test(source), `${name} reads the clock`);
    }
  });

  it('never rolls its own randomness', () => {
    for (const { name, source } of coreFiles) {
      assert.ok(!/Math\.random/.test(source), `${name} uses Math.random`);
    }
  });

  it('imports nothing outside core', () => {
    for (const { name, source } of coreFiles) {
      for (const [, specifier] of source.matchAll(/from\s+'([^']+)'/g)) {
        assert.ok(specifier.startsWith('./'), `${name} imports ${specifier}`);
      }
      assert.ok(!/require\(/.test(source), `${name} uses require()`);
    }
  });

  it('touches no browser or Node globals', () => {
    for (const { name, source } of coreFiles) {
      for (const global of ['document', 'window', 'localStorage', 'process.', '__dirname']) {
        assert.ok(!source.includes(global), `${name} references ${global}`);
      }
    }
  });
});

describe('injection is mandatory', () => {
  it('refuses to build without a clock', () => {
    assert.throws(() => new Session({ random: seededRandom(1) }), /now\(\)/);
  });

  it('refuses to build without an RNG', () => {
    assert.throws(() => new Session({ now: () => 0 }), /random\(\)/);
  });

  it('uses only the injected clock and RNG', () => {
    let clockCalls = 0;
    let randomCalls = 0;

    const session = makeSession({
      now: () => { clockCalls += 1; return 1_700_000_000_000; },
      random: (() => {
        const rng = seededRandom(5);
        return () => { randomCalls += 1; return rng(); };
      })(),
    });

    session.join('a');
    session.advance();
    session.addCard('a', session.columns[0].id, 'hello');
    session.startTimer(60_000);
    session.advance();

    assert.ok(clockCalls > 0, 'the injected clock was used');
    assert.ok(randomCalls > 0, 'the injected RNG was used');
  });

  it('produces identical sessions from identical seeds', () => {
    const build = () => {
      const session = makeSession({ now: () => 1_700_000_000_000, random: seededRandom(1234) });
      session.join('a');
      session.advance();
      for (let i = 0; i < 6; i += 1) session.addCard('a', session.columns[0].id, `card ${i}`);
      session.advance();
      return {
        code: session.code,
        id: session.id,
        order: session.revealOrder.get(session.columns[0].id),
      };
    };

    assert.deepEqual(build(), build());
  });
});
