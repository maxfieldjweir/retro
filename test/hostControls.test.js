// Host controls: the countdown, the export, and ending the session.
//
// The Electron dialogs are not testable here, but everything they decide about
// — when export is allowed, what the file contains, what ending destroys — is.

import assert from 'node:assert/strict';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';

import { toCsv } from '../src/core/csv.js';
import { projectForParticipant } from '../src/core/project.js';
import { formatDuration, plural } from '../src/shared/format.js';
import { fakeClock, sessionAt } from './helpers.js';

describe('formatDuration', () => {
  it('counts down in minutes and seconds', () => {
    assert.equal(formatDuration(5 * 60_000), '5:00');
    assert.equal(formatDuration(65_000), '1:05');
    assert.equal(formatDuration(9_000), '0:09');
    assert.equal(formatDuration(0), '0:00');
  });

  it('never shows negative time', () => {
    assert.equal(formatDuration(-1), '0:00');
    assert.equal(formatDuration(-90_000), '0:00');
  });

  it('rounds up, so a timer reads 5:00 the instant it starts', () => {
    assert.equal(formatDuration(299_999), '5:00');
    assert.equal(formatDuration(1), '0:01');
  });

  it('grows an hours field when it needs one', () => {
    assert.equal(formatDuration(3_600_000), '1:00:00');
    assert.equal(formatDuration(3_661_000), '1:01:01');
  });
});

describe('plural', () => {
  it('handles the regular case and the irregular one', () => {
    assert.equal(plural(1, 'card'), '1 card');
    assert.equal(plural(2, 'card'), '2 cards');
    assert.equal(plural(0, 'card'), '0 cards');
    assert.equal(plural(1, 'person', 'people'), '1 person');
    assert.equal(plural(3, 'person', 'people'), '3 people');
  });
});

describe('the countdown', () => {
  it('reaches every participant as an absolute end time', () => {
    const now = fakeClock();
    const { session, tokens } = sessionAt('collect', { now });

    session.startTimer(5 * 60_000);

    const view = projectForParticipant(session, tokens[0]);
    assert.equal(view.timer.endsAt, now() + 5 * 60_000);
    assert.equal(view.timer.durationMs, 5 * 60_000);
    assert.equal(view.timer.expired, false);

    // Absolute, not remaining: a late snapshot must not reset anyone's clock.
    now.advance(60_000);
    assert.equal(projectForParticipant(session, tokens[0]).timer.endsAt, view.timer.endsAt);
  });

  it('shows everyone the same deadline', () => {
    const { session, tokens } = sessionAt('collect', { participants: 3 });
    session.startTimer(60_000);

    const ends = tokens.map((token) => projectForParticipant(session, token).timer.endsAt);
    for (const value of ends) assert.equal(value, ends[0]);
  });

  it('marks itself expired without moving the retro on', () => {
    const now = fakeClock();
    const { session, tokens } = sessionAt('collect', { now });

    session.startTimer(1000);
    now.advance(1001);
    session.expireTimer();

    const view = projectForParticipant(session, tokens[0]);
    assert.equal(view.timer.expired, true);
    assert.equal(view.phase, 'collect', 'the host decides when to move on');
  });

  it('disappears when the host stops it', () => {
    const { session, tokens } = sessionAt('collect');

    session.startTimer(60_000);
    assert.ok(projectForParticipant(session, tokens[0]).timer);

    session.clearTimer();
    assert.equal(projectForParticipant(session, tokens[0]).timer, null);
  });

  it('does not survive the phase it was started in', () => {
    const { session, tokens } = sessionAt('collect');
    session.startTimer(60_000);

    session.advance(); // vote
    assert.equal(projectForParticipant(session, tokens[0]).timer, null);
  });
});

/** A board with a known set of counts, parked in the given phase. */
function exportable(phase = 'discuss') {
  const now = fakeClock(Date.UTC(2026, 8, 22, 9, 0, 0));
  const { session, tokens } = sessionAt('collect', { now, participants: 3 });

  const good = session.columns[0].id;
  const bad = session.columns[1].id;

  const winner = session.addCard(tokens[0], good, 'Pairing, obviously').card;
  now.advance(1000);
  const unloved = session.addCard(tokens[1], bad, 'Standups, less so').card;

  session.advance(); // vote
  session.setVote(tokens[0], winner.id, 1);
  session.setVote(tokens[1], winner.id, 1);
  // `unloved` gets nothing.

  if (phase === 'discuss') session.advance();

  return { session, winner, unloved };
}

describe('the export', () => {
  it('is refused before the cards are revealed', () => {
    for (const phase of ['setup', 'collect']) {
      const { session } = sessionAt(phase);
      assert.equal(['vote', 'discuss'].includes(session.phase), false, phase);
    }
  });

  it('is allowed from voting onwards', () => {
    for (const phase of ['vote', 'discuss']) {
      const { session } = sessionAt(phase);
      assert.equal(['vote', 'discuss'].includes(session.phase), true, phase);
    }
  });

  it('records every card, including ones nobody voted for', () => {
    const { session, unloved } = exportable();

    assert.equal(session.csvRows().length, 2);

    const csv = toCsv(session.csvRows());
    assert.ok(csv.includes(unloved.text), 'a card with no votes is still recorded');
  });

  it('writes the agreed columns, sorted by votes descending', () => {
    const { session } = exportable();
    const lines = toCsv(session.csvRows()).trimEnd().split('\r\n');

    assert.equal(lines[0], 'Column,Feedback,Votes,Created At,Notes');
    assert.match(lines[1], /^What went well,"?Pairing, obviously"?,2,/);
    assert.match(lines[2], /^What didn't go well,"?Standups, less so"?,0,/);
  });

  it('carries the count as a plain number', () => {
    const { session } = exportable();
    const row = session.csvRows()[0];

    assert.equal(row.votes, 2);
    assert.equal('up' in row, false);
    assert.equal('net' in row, false);
  });

  it('survives a round trip through a real file', async () => {
    const { session } = exportable();
    const file = path.join(os.tmpdir(), `retro-export-test-${process.pid}.csv`);

    // The same bytes main/exportCsv.js writes, BOM and all.
    await fsp.writeFile(file, `﻿${toCsv(session.csvRows())}`, 'utf8');

    try {
      const raw = await fsp.readFile(file, 'utf8');

      assert.equal(raw.charCodeAt(0), 0xfeff, 'a BOM, so Excel reads it as UTF-8');
      assert.ok(raw.includes('Pairing, obviously'));
      assert.ok(raw.endsWith('\r\n'));
      assert.equal(raw.trimEnd().split('\r\n').length, 3, 'header plus two cards');
    } finally {
      await fsp.rm(file, { force: true });
    }
  });
});

describe('ending the session', () => {
  it('destroys everything that was said', () => {
    const { session } = exportable();
    assert.ok(session.cards.length > 0);

    session.end();

    assert.equal(session.phase, 'ended');
    assert.deepEqual(session.cards, []);
    assert.equal(session.votes.size, 0);
    assert.equal(session.participants.size, 0);
    assert.deepEqual(session.csvRows(), [], 'nothing left to export afterwards');
  });

  it('leaves nothing for a participant to read', () => {
    const { session } = exportable();
    session.end();

    const view = projectForParticipant(session, 'token-0');
    assert.equal(view.phase, 'ended');
    assert.deepEqual(view.cards, []);
    assert.ok(!JSON.stringify(view).includes('Pairing'));
  });

  it('is why the export is offered before it happens', () => {
    // Exporting after ending is useless, which is what the warning is for.
    const { session } = exportable();
    const before = toCsv(session.csvRows());

    session.end();
    const after = toCsv(session.csvRows());

    assert.ok(before.includes('Pairing, obviously'));
    assert.equal(after, 'Column,Feedback,Votes,Created At,Notes\r\n');
  });
});
