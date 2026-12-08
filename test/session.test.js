import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { PHASE_ORDER } from '../src/core/session.js';
import { fakeClock, joinAll, makeSession, seededRandom, sessionAt } from './helpers.js';

describe('phases', () => {
  it('starts in setup with the default columns', () => {
    const session = makeSession();
    assert.equal(session.phase, 'setup');
    assert.equal(session.columns.length, 4);
    assert.equal(session.columns[0].title, 'What went well');
  });

  it('walks forward setup -> collect -> vote -> discuss', () => {
    const session = makeSession();
    const seen = [session.phase];

    while (session.advance().ok) seen.push(session.phase);

    assert.deepEqual(seen, ['setup', 'collect', 'vote', 'discuss']);
  });

  it('refuses to advance past discuss', () => {
    const { session } = sessionAt('discuss');
    assert.deepEqual(session.advance(), { ok: false, error: 'cannot_advance' });
    assert.equal(session.phase, 'discuss');
  });

  it('never goes backwards — there is no command for it', () => {
    const session = makeSession();
    assert.equal(typeof session.goTo, 'undefined');
    assert.equal(typeof session.previousPhase, 'undefined');
  });

  it('reveals totals only on reaching discuss', () => {
    const { session } = sessionAt('vote');
    assert.equal(session.revealTotals, false);
    session.advance();
    assert.equal(session.revealTotals, true);
  });

  it('warns the host when voting opens on an empty board', () => {
    const { session } = sessionAt('collect');
    const result = session.advance();

    assert.equal(result.ok, true);
    assert.equal(result.warning, 'no_cards');
    // The warning does not block the transition.
    assert.equal(session.phase, 'vote');
  });

  it('does not warn when there are cards to vote on', () => {
    const { session, tokens } = sessionAt('collect');
    session.addCard(tokens[0], session.columns[0].id, 'something');

    const result = session.advance();
    assert.equal(result.warning, undefined);
  });

  it('drops the timer when the phase changes', () => {
    const { session } = sessionAt('collect');
    session.startTimer(60_000);
    assert.ok(session.timer);

    session.advance();
    assert.equal(session.timer, null);
  });

  it('ending wipes every trace of what was said', () => {
    const { session, tokens } = sessionAt('vote', { participants: 3 });
    const card = session.cards[0] ?? session.addCard(tokens[0], session.columns[0].id, 'x').card;
    session.setVote(tokens[1], card.id, 1);

    session.end();

    assert.equal(session.phase, 'ended');
    assert.deepEqual(session.cards, []);
    assert.equal(session.votes.size, 0);
    assert.equal(session.participants.size, 0);
    assert.equal(session.connectedCount(), 0);
  });

  it('exposes the phase order it walks', () => {
    assert.deepEqual(PHASE_ORDER, ['setup', 'collect', 'vote', 'discuss', 'ended']);
  });
});

describe('columns', () => {
  it('can be renamed, added, removed and reordered during setup', () => {
    const session = makeSession();
    const [first, second] = session.columns;

    assert.equal(session.renameColumn(first.id, 'Liked').ok, true);
    assert.equal(session.columns[0].title, 'Liked');

    assert.equal(session.addColumn('Puzzles').ok, true);
    assert.equal(session.columns.length, 5);

    assert.equal(session.removeColumn(second.id).ok, true);
    assert.equal(session.columns.length, 4);

    assert.equal(session.moveColumn(first.id, 2).ok, true);
    assert.equal(session.columns[2].id, first.id);
  });

  it('locks every column command once collecting starts', () => {
    const { session } = sessionAt('collect');
    const id = session.columns[0].id;

    for (const result of [
      session.addColumn('Late'),
      session.renameColumn(id, 'Nope'),
      session.removeColumn(id),
      session.moveColumn(id, 0),
    ]) {
      assert.deepEqual(result, { ok: false, error: 'columns_locked' });
    }
  });

  it('rejects blank titles and keeps the old one on a failed rename', () => {
    const session = makeSession();
    const id = session.columns[0].id;

    assert.deepEqual(session.addColumn('   '), { ok: false, error: 'empty_title' });
    assert.deepEqual(session.renameColumn(id, ''), { ok: false, error: 'empty_title' });
    assert.equal(session.columns[0].title, 'What went well');
  });

  it('refuses to remove the last column', () => {
    const session = makeSession({ columns: ['Only one'] });
    assert.deepEqual(session.removeColumn(session.columns[0].id), { ok: false, error: 'last_column' });
  });

  it('caps the number of columns', () => {
    const session = makeSession();
    while (session.columns.length < session.limits.maxColumns) session.addColumn('More');

    assert.deepEqual(session.addColumn('One too many'), { ok: false, error: 'too_many_columns' });
  });

  it('clamps an out-of-range move instead of failing', () => {
    const session = makeSession();
    const id = session.columns[0].id;

    assert.equal(session.moveColumn(id, 99).index, session.columns.length - 1);
    assert.equal(session.moveColumn(id, -5).index, 0);
  });
});

describe('participants', () => {
  it('admits people during setup, collect and vote but not discuss', () => {
    for (const phase of ['setup', 'collect', 'vote']) {
      const { session } = sessionAt(phase, { participants: 0 });
      assert.equal(session.join('newcomer').ok, true, phase);
    }

    const { session } = sessionAt('discuss', { participants: 0 });
    assert.deepEqual(session.join('latecomer'), { ok: false, error: 'closed' });
  });

  it('refuses joins once the session has ended', () => {
    const session = makeSession();
    session.end();
    assert.deepEqual(session.join('anyone'), { ok: false, error: 'closed' });
  });

  it('lets someone already in the room come back during discuss', () => {
    // A slept laptop or a reloaded tab must not eject a participant from a
    // retro they are part of, even though newcomers are turned away by then.
    const { session, tokens } = sessionAt('vote', { participants: 2 });
    session.addCard(tokens[0], session.columns[0].id, 'mine');
    session.advance(); // discuss

    session.disconnect(tokens[0]);
    assert.equal(session.connectedCount(), 1);

    const back = session.join(tokens[0]);
    assert.equal(back.ok, true);
    assert.equal(back.rejoined, true);
    assert.equal(session.connectedCount(), 2);

    // Their card is still theirs.
    assert.equal(session.cards[0].authorToken, tokens[0]);
  });

  it('still refuses a stranger during discuss', () => {
    const { session } = sessionAt('discuss', { participants: 2 });
    assert.deepEqual(session.join('never-seen-before'), { ok: false, error: 'closed' });
  });

  it('refuses even a known token once the session has ended', () => {
    const session = makeSession();
    session.join('known');
    session.end(); // wipes the participants with everything else

    assert.deepEqual(session.join('known'), { ok: false, error: 'closed' });
  });

  it('gives a late joiner the full vote budget', () => {
    const { session } = sessionAt('vote', { participants: 2 });
    session.join('latecomer');

    assert.equal(session.votesRemaining('latecomer'), session.limits.votesPerParticipant);
  });

  it('caps the session at 50 and says so', () => {
    const session = makeSession();
    joinAll(session, 50);

    assert.equal(session.participants.size, 50);
    assert.deepEqual(session.join('the-51st'), { ok: false, error: 'full' });
  });

  it('lets a known token reconnect even when the session is full', () => {
    const session = makeSession();
    const tokens = joinAll(session, 50);

    session.disconnect(tokens[0]);
    assert.deepEqual(session.join('the-51st'), { ok: false, error: 'full' });

    const back = session.join(tokens[0]);
    assert.equal(back.ok, true);
    assert.equal(back.rejoined, true);
    assert.equal(session.participants.size, 50);
  });

  it('counts people connected now, not everyone who ever joined', () => {
    const session = makeSession();
    const tokens = joinAll(session, 3);
    assert.equal(session.connectedCount(), 3);

    session.disconnect(tokens[0]);
    assert.equal(session.connectedCount(), 2);
    assert.equal(session.participants.size, 3);

    session.join(tokens[0]);
    assert.equal(session.connectedCount(), 3);
  });

  it('does not double-count a token that reconnects twice', () => {
    const session = makeSession();
    session.join('t');
    session.join('t');

    assert.equal(session.connectedCount(), 1);
    assert.equal(session.participants.size, 1);
  });

  it('rejects a missing or malformed token', () => {
    const session = makeSession();
    assert.deepEqual(session.join(''), { ok: false, error: 'bad_token' });
    assert.deepEqual(session.join(null), { ok: false, error: 'bad_token' });
  });
});

describe('timer', () => {
  it('runs in collect and vote only', () => {
    for (const phase of ['collect', 'vote']) {
      const { session } = sessionAt(phase);
      assert.equal(session.startTimer(60_000).ok, true, phase);
    }

    for (const phase of ['setup', 'discuss']) {
      const { session } = sessionAt(phase);
      assert.deepEqual(session.startTimer(60_000), { ok: false, error: 'wrong_phase' });
    }
  });

  it('counts down against the injected clock', () => {
    const now = fakeClock();
    const { session } = sessionAt('collect', { now });

    session.startTimer(60_000);
    assert.equal(session.timerRemaining(), 60_000);

    now.advance(25_000);
    assert.equal(session.timerRemaining(), 35_000);

    now.advance(60_000);
    assert.equal(session.timerRemaining(), 0, 'never reports negative time');
  });

  it('expiring notifies but does not advance the phase', () => {
    const { session } = sessionAt('collect');
    session.startTimer(1000);

    assert.equal(session.expireTimer().ok, true);
    assert.equal(session.timer.expired, true);
    assert.equal(session.phase, 'collect', 'the host decides when to move on');
  });

  it('will not expire twice or without a timer', () => {
    const { session } = sessionAt('collect');
    assert.deepEqual(session.expireTimer(), { ok: false, error: 'no_timer' });

    session.startTimer(1000);
    session.expireTimer();
    assert.deepEqual(session.expireTimer(), { ok: false, error: 'no_timer' });
  });

  it('rejects a nonsense duration', () => {
    const { session } = sessionAt('collect');
    for (const bad of [0, -1, NaN, Infinity]) {
      assert.deepEqual(session.startTimer(bad), { ok: false, error: 'bad_duration' });
    }
  });
});

describe('identifiers', () => {
  it('does not leak creation order through card ids', () => {
    const { session, tokens } = sessionAt('collect');
    const column = session.columns[0].id;

    const ids = ['one', 'two', 'three', 'four', 'five']
      .map((text) => session.addCard(tokens[0], column, text).card.id);

    // Sequential ids would undo the shuffle at reveal.
    const sorted = [...ids].sort();
    assert.notDeepEqual(ids, sorted, 'ids should not be monotonically ordered');
    assert.equal(new Set(ids).size, ids.length, 'ids are unique');
    for (const id of ids) assert.match(id, /^[0-9a-f]{10}$/);
  });

  it('gives each session its own id and code', () => {
    const a = makeSession({ random: seededRandom(1) });
    const b = makeSession({ random: seededRandom(2) });

    assert.notEqual(a.id, b.id);
    assert.match(a.code, /^\d{4}$/);
  });
});
