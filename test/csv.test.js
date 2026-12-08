import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { CSV_HEADER, toCsv } from '../src/core/csv.js';
import { fakeClock, sessionAt } from './helpers.js';

const AT = Date.UTC(2026, 8, 21, 12, 0, 0);

const row = (overrides = {}) => ({
  column: 'What went well',
  feedback: 'Pairing helped',
  votes: 3,
  createdAt: AT,
  ...overrides,
});

const lines = (csv) => csv.trimEnd().split('\r\n');

describe('format', () => {
  it('writes the agreed header', () => {
    assert.equal(lines(toCsv([]))[0], 'Column,Feedback,Votes,Created At,Notes');
    assert.deepEqual(CSV_HEADER,
      ['Column', 'Feedback', 'Votes', 'Created At', 'Notes']);
  });

  it('uses CRLF line endings and ends with one', () => {
    const csv = toCsv([row(), row()]);
    assert.ok(csv.endsWith('\r\n'));
    assert.equal(csv.split('\r\n').length - 1, 3);
  });

  it('writes a plain row unquoted', () => {
    assert.equal(lines(toCsv([row()]))[1],
      'What went well,Pairing helped,3,2026-09-21T12:00:00.000Z,');
  });

  it('leaves the count as a bare number', () => {
    // The formula guard is for text cells; it must not touch the count.
    assert.match(lines(toCsv([row({ votes: 0 })]))[1], /,Pairing helped,0,/);
  });
});

describe('quoting', () => {
  it('quotes cells containing a comma', () => {
    assert.match(lines(toCsv([row({ feedback: 'Fast, focused, fun' })]))[1],
      /,"Fast, focused, fun",/);
  });

  it('doubles embedded quotes', () => {
    assert.match(lines(toCsv([row({ feedback: 'He said "ship it"' })]))[1],
      /,"He said ""ship it""",/);
  });

  it('quotes cells containing newlines without breaking the row', () => {
    const csv = toCsv([row({ feedback: 'Line one\nLine two' })]);
    assert.ok(csv.includes('"Line one\nLine two"'));
  });

  it('survives a cell with every troublesome character at once', () => {
    const nasty = 'a,b"c\nd\re';
    const csv = toCsv([row({ feedback: nasty })]);
    assert.ok(csv.includes('"a,b""c\nd\re"'));
  });
});

describe('spreadsheet formula guard', () => {
  it('defuses text cells that would be read as formulas', () => {
    for (const lead of ['=', '+', '-', '@']) {
      const csv = toCsv([row({ feedback: `${lead}HYPERLINK("http://x")` })]);
      assert.ok(csv.includes(`"'${lead}HYPERLINK(""http://x"")"`), lead);
    }
  });

  it('guards the column name too', () => {
    assert.match(lines(toCsv([row({ column: '=cmd' })]))[1], /^'=cmd,/);
  });

  it('leaves ordinary text alone', () => {
    assert.match(lines(toCsv([row({ feedback: 'Nothing odd here' })]))[1], /,Nothing odd here,/);
  });
});

describe('export from a session', () => {
  it('sorts by votes descending, ties by the earlier card', () => {
    const now = fakeClock(AT);
    const { session, tokens } = sessionAt('collect', { now, participants: 4 });
    const [good, bad] = session.columns;

    const winner = session.addCard(tokens[0], good.id, 'winner').card;
    now.advance(1000);
    const tiedEarly = session.addCard(tokens[0], good.id, 'tied early').card;
    now.advance(1000);
    const tiedLate = session.addCard(tokens[0], bad.id, 'tied late').card;
    now.advance(1000);
    const unloved = session.addCard(tokens[0], bad.id, 'unloved').card;

    session.advance();

    session.setVote(tokens[1], winner.id, 1);
    session.setVote(tokens[2], winner.id, 1);    // 2
    session.setVote(tokens[1], tiedEarly.id, 1); // 1
    session.setVote(tokens[1], tiedLate.id, 1);  // 1
    // `unloved` gets nothing, and there is no way to give it less.

    const rows = session.csvRows();
    assert.deepEqual(rows.map((entry) => entry.feedback),
      ['winner', 'tied early', 'tied late', 'unloved']);

    const body = lines(toCsv(rows)).slice(1);
    assert.match(body[0], /^What went well,winner,2,/);
    assert.match(body[3], /^What didn't go well,unloved,0,/);
  });

  it('names the column each card came from', () => {
    const { session, tokens } = sessionAt('collect', { participants: 2 });
    session.addCard(tokens[0], session.columns[2].id, 'third column');
    session.advance();

    assert.equal(session.csvRows()[0].column, 'Areas to improve');
  });

  it('exports an empty board as a header and nothing else', () => {
    const { session } = sessionAt('vote');
    assert.deepEqual(session.csvRows(), []);
    assert.equal(toCsv(session.csvRows()), 'Column,Feedback,Votes,Created At,Notes\r\n');
  });

  it('quotes a card that a participant wrote with a comma in it', () => {
    const { session, tokens } = sessionAt('collect', { participants: 2 });
    session.addCard(tokens[0], session.columns[0].id, 'Standups: short, useful');
    session.advance();

    assert.ok(toCsv(session.csvRows()).includes('"Standups: short, useful"'));
  });
});
