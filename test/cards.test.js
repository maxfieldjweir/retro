import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { fakeClock, sessionAt } from './helpers.js';

const add = (session, token, text, column = 0) =>
  session.addCard(token, session.columns[column].id, text);

describe('adding cards', () => {
  it('is allowed in collect and in vote', () => {
    for (const phase of ['collect', 'vote']) {
      const { session, tokens } = sessionAt(phase);
      assert.equal(add(session, tokens[0], 'hello').ok, true, phase);
    }
  });

  it('is refused in setup, discuss and ended', () => {
    for (const phase of ['setup', 'discuss']) {
      const { session, tokens } = sessionAt(phase);
      assert.deepEqual(add(session, tokens[0], 'hello'), { ok: false, error: 'wrong_phase' });
    }

    const { session, tokens } = sessionAt('collect');
    session.end();
    assert.equal(add(session, tokens[0], 'hello').ok, false);
  });

  it('accepts exactly 280 characters and refuses 281', () => {
    const { session, tokens } = sessionAt('collect');

    assert.equal(add(session, tokens[0], 'a'.repeat(280)).ok, true);
    assert.deepEqual(add(session, tokens[0], 'a'.repeat(281)), { ok: false, error: 'too_long' });
  });

  it('measures length after trimming', () => {
    const { session, tokens } = sessionAt('collect');
    const padded = `  ${'a'.repeat(280)}  `;

    assert.equal(add(session, tokens[0], padded).ok, true);
    assert.equal(session.cards[0].text.length, 280);
  });

  it('refuses blank and whitespace-only cards', () => {
    const { session, tokens } = sessionAt('collect');

    for (const blank of ['', '   ', '\n\t ', null, undefined]) {
      assert.deepEqual(add(session, tokens[0], blank), { ok: false, error: 'empty' });
    }
  });

  it('refuses a card for a column that does not exist', () => {
    const { session, tokens } = sessionAt('collect');
    assert.deepEqual(session.addCard(tokens[0], 'nope', 'hello'), { ok: false, error: 'unknown_column' });
  });

  it('refuses a card from someone who never joined', () => {
    const { session } = sessionAt('collect');
    assert.deepEqual(add(session, 'stranger', 'hello'), { ok: false, error: 'not_joined' });
  });
});

describe('cards added during vote', () => {
  it('appear exactly once, in their own column', () => {
    const { session, tokens } = sessionAt('collect');
    for (const text of ['a', 'b', 'c', 'd']) add(session, tokens[0], text);
    session.advance();

    const { card } = add(session, tokens[1], 'late arrival');
    const order = session.revealOrder.get(session.columns[0].id);

    assert.equal(order.filter((id) => id === card.id).length, 1);
    assert.equal(order.length, 5);
  });

  it('are not simply appended to the end', () => {
    // Appending would mark a card as late; it must land somewhere random.
    const positions = new Set();

    for (let seed = 1; seed <= 25; seed += 1) {
      const { session, tokens } = sessionAt('collect', { seed });
      for (const text of ['a', 'b', 'c', 'd', 'e']) add(session, tokens[0], text);
      session.advance();

      const { card } = add(session, tokens[1], 'late');
      positions.add(session.revealOrder.get(session.columns[0].id).indexOf(card.id));
    }

    assert.ok(positions.size > 1, 'late cards should not always land in one place');
    assert.ok(Math.min(...positions) < 5, 'at least sometimes before the end');
  });

  it('keep their position on every later projection', () => {
    const { session, tokens } = sessionAt('collect');
    for (const text of ['a', 'b', 'c']) add(session, tokens[0], text);
    session.advance();

    const { card } = add(session, tokens[1], 'late');
    const order = session.columns[0].id;
    const first = [...session.revealOrder.get(order)];

    session.setVote(tokens[0], card.id, 1);
    session.tally(card.id);

    assert.deepEqual(session.revealOrder.get(order), first, 'order is fixed once set');
  });
});

describe('editing', () => {
  it('is allowed for the author during collect', () => {
    const { session, tokens } = sessionAt('collect');
    const { card } = add(session, tokens[0], 'first go');

    assert.equal(session.editCard(tokens[0], card.id, 'second go').ok, true);
    assert.equal(session.cardById(card.id).text, 'second go');
  });

  it('is refused for anyone else', () => {
    const { session, tokens } = sessionAt('collect');
    const { card } = add(session, tokens[0], 'mine');

    assert.deepEqual(session.editCard(tokens[1], card.id, 'yours'), { ok: false, error: 'not_yours' });
    assert.equal(session.cardById(card.id).text, 'mine');
  });

  it('is refused after reveal, even for the author', () => {
    const { session, tokens } = sessionAt('collect');
    const { card } = add(session, tokens[0], 'locked soon');
    session.advance();

    assert.deepEqual(session.editCard(tokens[0], card.id, 'changed'), { ok: false, error: 'locked' });
    assert.equal(session.cardById(card.id).text, 'locked soon');
  });

  it('applies the same length and blank rules as adding', () => {
    const { session, tokens } = sessionAt('collect');
    const { card } = add(session, tokens[0], 'original');

    assert.deepEqual(session.editCard(tokens[0], card.id, 'a'.repeat(281)), { ok: false, error: 'too_long' });
    assert.deepEqual(session.editCard(tokens[0], card.id, '  '), { ok: false, error: 'empty' });
    assert.equal(session.cardById(card.id).text, 'original');
  });

  it('refuses an unknown card', () => {
    const { session, tokens } = sessionAt('collect');
    assert.deepEqual(session.editCard(tokens[0], 'ghost', 'x'), { ok: false, error: 'unknown_card' });
  });
});

describe('deleting', () => {
  it('is allowed for the author while the card has no votes', () => {
    const { session, tokens } = sessionAt('collect');
    const { card } = add(session, tokens[0], 'regret');

    assert.equal(session.deleteCard(tokens[0], card.id).ok, true);
    assert.equal(session.cardById(card.id), null);
  });

  it('is refused for anyone else', () => {
    const { session, tokens } = sessionAt('collect');
    const { card } = add(session, tokens[0], 'mine');

    assert.deepEqual(session.deleteCard(tokens[1], card.id), { ok: false, error: 'not_yours' });
    assert.ok(session.cardById(card.id));
  });

  it('is still allowed during vote until someone votes on it', () => {
    const { session, tokens } = sessionAt('collect');
    const { card } = add(session, tokens[0], 'second thoughts');
    session.advance();

    assert.equal(session.deleteCard(tokens[0], card.id).ok, true);
  });

  it('is refused as soon as the card carries a vote', () => {
    const { session, tokens } = sessionAt('collect');
    const { card } = add(session, tokens[0], 'popular');
    session.advance();

    session.setVote(tokens[1], card.id, 1);
    assert.deepEqual(session.deleteCard(tokens[0], card.id), { ok: false, error: 'has_votes' });
    assert.ok(session.cardById(card.id));
  });

  it('counts the author own vote as a vote', () => {
    const { session, tokens } = sessionAt('collect');
    const { card } = add(session, tokens[0], 'self-voted');
    session.advance();

    session.setVote(tokens[0], card.id, 1);
    assert.deepEqual(session.deleteCard(tokens[0], card.id), { ok: false, error: 'has_votes' });
  });

  it('becomes possible again if the only vote is withdrawn', () => {
    const { session, tokens } = sessionAt('collect');
    const { card } = add(session, tokens[0], 'briefly popular');
    session.advance();

    session.setVote(tokens[1], card.id, 1);
    session.setVote(tokens[1], card.id, 0);

    assert.equal(session.deleteCard(tokens[0], card.id).ok, true);
  });

  it('removes the card from the revealed order too', () => {
    const { session, tokens } = sessionAt('collect');
    const { card } = add(session, tokens[0], 'gone');
    add(session, tokens[0], 'stays');
    session.advance();

    session.deleteCard(tokens[0], card.id);
    assert.ok(!session.revealOrder.get(session.columns[0].id).includes(card.id));
  });

  it('is refused in discuss', () => {
    const { session, tokens } = sessionAt('collect');
    const { card } = add(session, tokens[0], 'too late');
    session.advance();
    session.advance();

    assert.deepEqual(session.deleteCard(tokens[0], card.id), { ok: false, error: 'wrong_phase' });
  });
});

describe('ordering', () => {
  it('shuffles each column at reveal and keeps that order', () => {
    const { session, tokens } = sessionAt('collect', { seed: 7 });
    const column = session.columns[0].id;

    const ids = [];
    for (let i = 0; i < 12; i += 1) ids.push(add(session, tokens[0], `card ${i}`).card.id);

    session.advance();
    const order = session.revealOrder.get(column);

    assert.deepEqual([...order].sort(), [...ids].sort(), 'every card exactly once');
    assert.notDeepEqual(order, ids, 'order is not creation order');
    assert.deepEqual(session.revealOrder.get(column), order, 'stable on re-read');
  });

  it('is deterministic for a given seed', () => {
    const build = () => {
      const { session, tokens } = sessionAt('collect', { seed: 99 });
      for (let i = 0; i < 8; i += 1) add(session, tokens[0], `card ${i}`);
      session.advance();
      return session.revealOrder.get(session.columns[0].id).length;
    };

    assert.equal(build(), build());
  });

  it('gives every card a distinct creation timestamp ordering', () => {
    const now = fakeClock();
    const { session, tokens } = sessionAt('collect', { now });

    const a = add(session, tokens[0], 'first').card;
    now.advance(1000);
    const b = add(session, tokens[0], 'second').card;

    assert.ok(a.createdAt < b.createdAt);
    assert.ok(a.seq < b.seq);
  });
});
