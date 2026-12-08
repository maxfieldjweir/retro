// The host's notes on the card being discussed.
//
// Host-authored and shown to the whole room, so they get the same scrutiny as
// anything else that crosses the wire: they must carry what the host typed and
// nothing about who wrote the card underneath.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { toCsv } from '../src/core/csv.js';
import { projectForHost, projectForParticipant } from '../src/core/project.js';
import { fakeClock, sessionAt } from './helpers.js';

/** A board in Discuss with one card that survived the vote. */
function discussing() {
  const now = fakeClock(Date.UTC(2026, 8, 22, 9, 0, 0));
  const { session, tokens } = sessionAt('collect', { now, participants: 3 });

  const card = session.addCard(tokens[0], session.columns[0].id, 'Pairing worked').card;
  now.advance(1000);
  const quiet = session.addCard(tokens[1], session.columns[1].id, 'Standups dragged').card;

  session.advance(); // vote
  session.setVote(tokens[1], card.id, 1);
  session.advance(); // discuss

  return { session, tokens, card, quiet };
}

describe('writing a note', () => {
  it('records what the host typed', () => {
    const { session, card } = discussing();

    const result = session.setNote(card.id, 'Agreed to pair on the next migration too.');

    assert.equal(result.ok, true);
    assert.equal(session.cardById(card.id).note, 'Agreed to pair on the next migration too.');
  });

  it('starts empty on every card', () => {
    const { session, card, quiet } = discussing();
    assert.equal(session.cardById(card.id).note, '');
    assert.equal(session.cardById(quiet.id).note, '');
  });

  it('replaces rather than appends, so typing is not doubled', () => {
    const { session, card } = discussing();

    session.setNote(card.id, 'first');
    session.setNote(card.id, 'first and second');

    assert.equal(session.cardById(card.id).note, 'first and second');
  });

  it('keeps whitespace, because the host may be mid-sentence', () => {
    const { session, card } = discussing();

    session.setNote(card.id, 'we agreed to ');
    assert.equal(session.cardById(card.id).note, 'we agreed to ');
  });

  it('can be cleared', () => {
    const { session, card } = discussing();

    session.setNote(card.id, 'never mind');
    session.setNote(card.id, '');

    assert.equal(session.cardById(card.id).note, '');
  });

  it('refuses a note longer than the limit', () => {
    const { session, card } = discussing();

    assert.equal(session.setNote(card.id, 'x'.repeat(1000)).ok, true);
    assert.deepEqual(session.setNote(card.id, 'x'.repeat(1001)), { ok: false, error: 'too_long' });
    assert.equal(session.cardById(card.id).note.length, 1000, 'the over-long one was not stored');
  });

  it('refuses an unknown card', () => {
    const { session } = discussing();
    assert.deepEqual(session.setNote('ghost', 'hello'), { ok: false, error: 'unknown_card' });
  });

  it('is only possible while discussing', () => {
    for (const phase of ['setup', 'collect', 'vote']) {
      const { session, tokens } = sessionAt(phase, { participants: 2 });
      const id = session.cards[0]?.id ?? 'anything';

      assert.deepEqual(session.setNote(id, 'too early'), { ok: false, error: 'wrong_phase' }, phase);
    }
  });

  it('can be written on a card that is not the current one', () => {
    // The host may jump back to tidy up an earlier note.
    const { session, card, quiet } = discussing();

    assert.equal(session.discussIndex, 0);
    assert.equal(session.setNote(quiet.id, 'mentioned in passing').ok, true);
    assert.equal(session.cardById(quiet.id).note, 'mentioned in passing');
  });
});

describe('what the room sees', () => {
  it('shows the note to every participant', () => {
    const { session, tokens, card } = discussing();
    session.setNote(card.id, 'Agreed: pair on the next one.');

    for (const token of tokens) {
      const view = projectForParticipant(session, token);
      const seen = view.cards.find((entry) => entry.id === card.id);

      assert.equal(seen.note, 'Agreed: pair on the next one.');
    }
  });

  it('leaves the field off a card with no note', () => {
    const { session, tokens, card, quiet } = discussing();
    session.setNote(card.id, 'something');

    const view = projectForParticipant(session, tokens[0]);
    assert.equal('note' in view.cards.find((entry) => entry.id === quiet.id), false);
  });

  it('does not leak a note before discussion starts', () => {
    const now = fakeClock();
    const { session, tokens } = sessionAt('collect', { now, participants: 2 });
    const card = session.addCard(tokens[0], session.columns[0].id, 'a card').card;

    session.advance(); // vote
    // Nothing can write a note yet, but prove the projection would not carry
    // one even if the field were set some other way.
    session.cardById(card.id).note = 'smuggled';

    const raw = JSON.stringify(projectForParticipant(session, tokens[1]));
    assert.ok(!raw.includes('smuggled'), 'notes belong to Discuss only');
  });

  it('still says nothing about who wrote the card', () => {
    const { session, tokens, card } = discussing();
    session.setNote(card.id, 'a note');

    const raw = JSON.stringify(projectForParticipant(session, tokens[0]));
    assert.ok(!raw.includes('authorToken'));
    for (const token of tokens) assert.ok(!raw.includes(token));
  });

  it('reaches the host list too', () => {
    const { session, card } = discussing();
    session.setNote(card.id, 'what we decided');

    const view = projectForHost(session);
    assert.equal(view.ranked.find((entry) => entry.id === card.id).note, 'what we decided');
  });

  it('gives the host an empty string rather than undefined', () => {
    const { session } = discussing();
    const view = projectForHost(session);

    // The note box reads this straight into a textarea.
    for (const entry of view.ranked) assert.equal(typeof entry.note, 'string');
  });
});

describe('notes in the export', () => {
  it('has a Notes column, last', () => {
    assert.equal(toCsv([]).trimEnd(), 'Column,Feedback,Votes,Created At,Notes');
  });

  it('carries the note out with the card', () => {
    const { session, card } = discussing();
    session.setNote(card.id, 'Agreed to pair on the next migration.');

    const csv = toCsv(session.csvRows());
    assert.ok(csv.includes('Agreed to pair on the next migration.'));
  });

  it('quotes a note containing commas and newlines', () => {
    const { session, card } = discussing();
    session.setNote(card.id, 'Two things:\nfirst, pair more');

    assert.ok(toCsv(session.csvRows()).includes('"Two things:\nfirst, pair more"'));
  });

  it('defuses a note that would be read as a formula', () => {
    const { session, card } = discussing();
    session.setNote(card.id, '=cmd|calc');

    assert.ok(toCsv(session.csvRows()).includes(`'=cmd|calc`));
  });

  it('exports a card with no note as an empty cell', () => {
    const { session } = discussing();
    const lines = toCsv(session.csvRows()).trimEnd().split('\r\n');

    for (const line of lines.slice(1)) assert.ok(line.endsWith(','), 'trailing empty Notes cell');
  });

  it('keeps notes on a card nobody voted for', () => {
    const { session, quiet } = discussing();
    assert.equal(session.tally(quiet.id), 0);

    session.setNote(quiet.id, 'worth revisiting');

    // Every card is walked through now, so this one is reachable and its note
    // goes out with the rest.
    assert.ok(session.discussable().some((entry) => entry.card.id === quiet.id));
    assert.ok(toCsv(session.csvRows()).includes('worth revisiting'));
  });

  it('loses them with everything else when the session ends', () => {
    const { session, card } = discussing();
    session.setNote(card.id, 'gone forever');

    session.end();

    assert.equal(toCsv(session.csvRows()), 'Column,Feedback,Votes,Created At,Notes\r\n');
  });
});
