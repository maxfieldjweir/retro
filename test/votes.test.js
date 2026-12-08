import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { fakeClock, sessionAt } from './helpers.js';

/** A session in Vote with `count` cards, all in the first column. */
function votingSession({ count = 12, participants = 3, ...options } = {}) {
  const { session, tokens } = sessionAt('collect', { participants, ...options });
  const column = session.columns[0].id;

  const cards = [];
  for (let i = 0; i < count; i += 1) cards.push(session.addCard(tokens[0], column, `card ${i}`).card);

  session.advance();
  return { session, tokens, cards };
}

describe('vote budget', () => {
  it('starts everyone at five', () => {
    const { session, tokens } = votingSession();
    assert.equal(session.limits.votesPerParticipant, 5);
    for (const token of tokens) assert.equal(session.votesRemaining(token), 5);
  });

  it('spends one per card and stops at the sixth', () => {
    const { session, tokens, cards } = votingSession();
    const voter = tokens[1];

    for (let i = 0; i < 5; i += 1) {
      const result = session.setVote(voter, cards[i].id, 1);
      assert.equal(result.ok, true, `vote ${i + 1}`);
      assert.equal(result.remaining, 4 - i);
    }

    assert.deepEqual(session.setVote(voter, cards[5].id, 1),
      { ok: false, error: 'no_votes_left', remaining: 0 });
    assert.equal(session.votesRemaining(voter), 0);
  });

  it('refunds a vote that is taken back', () => {
    const { session, tokens, cards } = votingSession();
    const voter = tokens[1];

    for (let i = 0; i < 5; i += 1) session.setVote(voter, cards[i].id, 1);
    assert.equal(session.votesRemaining(voter), 0);

    assert.equal(session.setVote(voter, cards[0].id, 0).remaining, 1);
    assert.equal(session.setVote(voter, cards[5].id, 1).ok, true, 'the refunded vote is usable');
    assert.equal(session.votesRemaining(voter), 0);
  });

  it('keeps budgets separate per participant', () => {
    const { session, tokens, cards } = votingSession();

    for (let i = 0; i < 5; i += 1) session.setVote(tokens[0], cards[i].id, 1);

    assert.equal(session.votesRemaining(tokens[0]), 0);
    assert.equal(session.votesRemaining(tokens[1]), 5);
    assert.equal(session.setVote(tokens[1], cards[0].id, 1).ok, true);
  });

  it('removing a vote that was never cast is harmless', () => {
    const { session, tokens, cards } = votingSession();

    assert.equal(session.setVote(tokens[1], cards[0].id, 0).remaining, 5);
    assert.equal(session.votesRemaining(tokens[1]), 5);
  });

  it('gives a late joiner the full five', () => {
    const { session } = votingSession();
    session.join('latecomer');

    assert.equal(session.votesRemaining('latecomer'), 5);
  });
});

describe('one vote per card', () => {
  it('cannot be stacked on a single card', () => {
    const { session, tokens, cards } = votingSession();
    const voter = tokens[1];

    for (let i = 0; i < 4; i += 1) {
      assert.equal(session.setVote(voter, cards[0].id, 1).ok, true, `press ${i + 1}`);
    }

    assert.equal(session.tally(cards[0].id), 1, 'still one vote, not four');
    assert.equal(session.votesRemaining(voter), 4, 'and it only cost one');
  });

  it('records each voter once across the room', () => {
    const { session, tokens, cards } = votingSession({ participants: 5 });

    for (const token of tokens) session.setVote(token, cards[0].id, 1);
    session.setVote(tokens[0], cards[0].id, 0);

    assert.equal(session.tally(cards[0].id), 4);
  });

  it('stores support as a set, so there is no value to be wrong', () => {
    const { session, tokens, cards } = votingSession();
    session.setVote(tokens[1], cards[0].id, 1);

    const cast = session.votes.get(tokens[1]);
    assert.ok(cast instanceof Set);
    assert.deepEqual([...cast], [cards[0].id]);
  });
});

describe('vote validity', () => {
  it('is refused outside the vote phase', () => {
    for (const phase of ['setup', 'collect', 'discuss']) {
      const { session, tokens } = sessionAt(phase);
      const card = session.cards[0];
      const id = card ? card.id : 'anything';

      assert.deepEqual(session.setVote(tokens[0], id, 1), { ok: false, error: 'wrong_phase' }, phase);
    }
  });

  it('rejects a downvote outright', () => {
    const { session, tokens, cards } = votingSession();

    assert.deepEqual(session.setVote(tokens[1], cards[0].id, -1), { ok: false, error: 'bad_value' });
    assert.equal(session.tally(cards[0].id), 0);
  });

  it('rejects anything that is not support or its removal', () => {
    const { session, tokens, cards } = votingSession();

    for (const bad of [2, -2, 0.5, '1', true, null, undefined, NaN]) {
      assert.deepEqual(session.setVote(tokens[1], cards[0].id, bad), { ok: false, error: 'bad_value' });
    }
  });

  it('rejects a vote on a card that does not exist', () => {
    const { session, tokens } = votingSession();
    assert.deepEqual(session.setVote(tokens[1], 'ghost', 1), { ok: false, error: 'unknown_card' });
  });

  it('rejects a vote from someone who never joined', () => {
    const { session, cards } = votingSession();
    assert.deepEqual(session.setVote('stranger', cards[0].id, 1), { ok: false, error: 'not_joined' });
  });

  it('allows voting for your own card', () => {
    const { session, tokens, cards } = votingSession();
    // cards were all written by tokens[0].
    assert.equal(session.setVote(tokens[0], cards[0].id, 1).ok, true);
    assert.equal(session.tally(cards[0].id), 1);
  });
});

describe('the score', () => {
  it('is a plain count, not a breakdown', () => {
    const { session, tokens, cards } = votingSession({ participants: 4 });

    session.setVote(tokens[0], cards[0].id, 1);
    session.setVote(tokens[1], cards[0].id, 1);

    assert.equal(session.tally(cards[0].id), 2);
    assert.equal(typeof session.tally(cards[0].id), 'number');
  });

  it('is zero for a card nobody chose', () => {
    const { session, cards } = votingSession();
    assert.equal(session.tally(cards[0].id), 0);
  });

  it('never goes below zero, because nothing subtracts', () => {
    const { session, tokens, cards } = votingSession({ participants: 5 });

    for (const token of tokens) session.setVote(token, cards[0].id, 1);
    for (const token of tokens) session.setVote(token, cards[0].id, 0);

    assert.equal(session.tally(cards[0].id), 0);
  });
});

describe('ranking', () => {
  it('orders by votes, most first', () => {
    const { session, tokens, cards } = votingSession({ count: 3, participants: 5 });

    session.setVote(tokens[0], cards[0].id, 1);
    session.setVote(tokens[1], cards[0].id, 1); // 2
    session.setVote(tokens[2], cards[2].id, 1); // 1
    // cards[1] gets nothing

    assert.deepEqual(session.ranked().map((entry) => entry.card.id),
      [cards[0].id, cards[2].id, cards[1].id]);
  });

  it('reports the count alongside each card', () => {
    const { session, tokens, cards } = votingSession({ count: 2, participants: 3 });
    session.setVote(tokens[0], cards[1].id, 1);

    const top = session.ranked()[0];
    assert.equal(top.card.id, cards[1].id);
    assert.equal(top.votes, 1);
  });

  it('breaks ties by the earlier card', () => {
    const now = fakeClock();
    const { session, tokens } = sessionAt('collect', { now, participants: 3 });
    const column = session.columns[0].id;

    const first = session.addCard(tokens[0], column, 'earlier').card;
    now.advance(5000);
    const second = session.addCard(tokens[0], column, 'later').card;

    session.advance();
    session.setVote(tokens[1], first.id, 1);
    session.setVote(tokens[1], second.id, 1);

    assert.deepEqual(session.ranked().map((entry) => entry.card.id), [first.id, second.id]);
  });

  it('breaks identical timestamps by insertion order', () => {
    // A frozen clock: both cards share createdAt, so seq has to decide.
    const { session, tokens } = sessionAt('collect', { now: fakeClock(), participants: 2 });
    const column = session.columns[0].id;

    const first = session.addCard(tokens[0], column, 'a').card;
    const second = session.addCard(tokens[0], column, 'b').card;

    assert.equal(first.createdAt, second.createdAt);
    session.advance();

    assert.deepEqual(session.ranked().map((entry) => entry.card.id), [first.id, second.id]);
  });

  it('ranks across all columns together', () => {
    const { session, tokens } = sessionAt('collect', { participants: 3 });

    const a = session.addCard(tokens[0], session.columns[0].id, 'column one').card;
    const b = session.addCard(tokens[0], session.columns[1].id, 'column two').card;
    session.advance();

    session.setVote(tokens[1], b.id, 1);

    const ranked = session.ranked();
    assert.equal(ranked.length, 2);
    assert.equal(ranked[0].card.id, b.id, 'more votes wins regardless of column');
    assert.equal(ranked[1].card.id, a.id);
  });

  it('is total — no two cards ever compare equal', () => {
    const { session, cards } = votingSession({ count: 20 });
    const ranked = session.ranked();

    assert.equal(ranked.length, cards.length);
    assert.equal(new Set(ranked.map((entry) => entry.card.id)).size, cards.length);
  });
});

describe('the walkthrough', () => {
  it('keeps every card, however few votes it got', () => {
    const { session, tokens, cards } = votingSession({ count: 4 });
    session.setVote(tokens[1], cards[2].id, 1);
    session.advance();

    assert.equal(session.discussable().length, 4, 'nothing is filtered out');
  });

  it('puts the best supported card first within each column', () => {
    const { session, tokens } = sessionAt('collect', { participants: 4 });
    const [good, bad] = session.columns;

    const quiet = session.addCard(tokens[0], good.id, 'quiet').card;
    const loud = session.addCard(tokens[0], good.id, 'loud').card;
    const other = session.addCard(tokens[0], bad.id, 'other column').card;

    session.advance();
    session.setVote(tokens[1], loud.id, 1);
    session.setVote(tokens[2], loud.id, 1);
    session.setVote(tokens[3], other.id, 1);
    session.advance();

    // Column order wins over score: the 1-vote card in the second column still
    // comes after the 0-vote card in the first.
    assert.deepEqual(session.discussable().map((entry) => entry.card.id),
      [loud.id, quiet.id, other.id]);
  });
});

describe('discuss navigation', () => {
  it('steps forward and back without running off either end', () => {
    const { session } = votingSession({ count: 3 });
    session.advance();

    assert.equal(session.discussIndex, 0);
    assert.deepEqual(session.discussPrev(), { ok: true, index: 0 }, 'clamped at the top');

    assert.equal(session.discussNext().index, 1);
    assert.equal(session.discussNext().index, 2);
    assert.deepEqual(session.discussNext(), { ok: true, index: 2 }, 'clamped at the bottom');
    assert.equal(session.discussPrev().index, 1);
  });

  it('is refused outside discuss', () => {
    const { session } = votingSession();
    assert.deepEqual(session.discussNext(), { ok: false, error: 'wrong_phase' });
  });

  it('says so when there is nothing to discuss', () => {
    const { session } = sessionAt('discuss');
    assert.deepEqual(session.discussNext(), { ok: false, error: 'no_cards' });
  });
});
