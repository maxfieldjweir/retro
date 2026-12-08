import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { projectForHost, projectForParticipant } from '../src/core/project.js';
import { sessionAt } from './helpers.js';

/**
 * A board with one card per participant, so every assertion about "somebody
 * else's card" has a real author behind it.
 */
function board({ phase = 'collect', participants = 3, ...options } = {}) {
  const { session, tokens } = sessionAt('collect', { participants, ...options });
  const column = session.columns[0].id;

  const cards = tokens.map((token, i) =>
    session.addCard(token, column, `secret from ${i}`).card);

  // Guarded: advance() stops returning ok at discuss, so an unreachable
  // target phase fails the test rather than spinning.
  while (session.phase !== phase) {
    if (!session.advance().ok) throw new Error(`cannot reach phase ${phase}`);
  }
  return { session, tokens, cards };
}

const wire = (value) => JSON.stringify(value);

describe('setup projection', () => {
  it('shows a waiting participant the columns and nothing else', () => {
    const { session, tokens } = sessionAt('setup', { participants: 2 });
    const view = projectForParticipant(session, tokens[0]);

    assert.equal(view.phase, 'setup');
    assert.deepEqual(view.cards, []);
    assert.equal(view.columns.length, 4);
  });
});

describe('collect projection', () => {
  it('shows you your own cards in full', () => {
    const { session, tokens, cards } = board();
    const view = projectForParticipant(session, tokens[0]);

    const mine = view.cards.find((card) => card.id === cards[0].id);
    assert.equal(mine.mine, true);
    assert.equal(mine.text, 'secret from 0');
  });

  it('keeps other people out of your snapshot entirely', () => {
    const { session, tokens, cards } = board();
    const view = projectForParticipant(session, tokens[0]);

    // Not hidden client-side: simply absent. A card that is not in the
    // snapshot cannot be read out of it.
    assert.equal(view.cards.length, 1);
    assert.equal(view.cards[0].id, cards[0].id);

    for (const id of [cards[1].id, cards[2].id]) {
      assert.equal(view.cards.find((card) => card.id === id), undefined);
    }
  });

  it('always gives you your own cards, whatever the host has chosen', () => {
    const { session, tokens, cards } = board();

    for (const visible of [false, true]) {
      session.setCardsVisible(visible);
      const view = projectForParticipant(session, tokens[0]);
      const mine = view.cards.filter((card) => card.mine);

      assert.equal(mine.length, 1, `own card present with sharing ${visible}`);
      assert.equal(mine[0].text, 'secret from 0');
      assert.equal(mine[0].id, cards[0].id);
    }
  });

  it('does not put other people words on the wire', () => {
    const { session, tokens } = board();
    const serialised = wire(projectForParticipant(session, tokens[0]));

    assert.ok(serialised.includes('secret from 0'), 'your own card is there');
    assert.ok(!serialised.includes('secret from 1'), 'nobody else is');
    assert.ok(!serialised.includes('secret from 2'));
  });

  it('still counts every card, so the room can see people writing', () => {
    const { session, tokens } = board();
    const view = projectForParticipant(session, tokens[0]);

    // The count covers cards this person cannot read. It is what replaced the
    // placeholder pills as the signal that something is happening.
    assert.equal(view.columns[0].cardCount, 3);
    assert.equal(view.cards.length, 1);
  });
});

describe('the host card-sharing toggle', () => {
  it('is off to begin with', () => {
    const { session } = board();
    assert.equal(session.cardsVisible, false);
    assert.equal(projectForParticipant(session, 'anyone').cardsVisible, false);
  });

  it('hands everyone every card when switched on', () => {
    const { session, tokens } = board();
    session.setCardsVisible(true);

    const view = projectForParticipant(session, tokens[0]);
    assert.equal(view.cards.length, 3);

    const serialised = wire(view);
    for (let i = 0; i < 3; i += 1) assert.ok(serialised.includes(`secret from ${i}`));
  });

  it('still does not say who wrote them', () => {
    const { session, tokens } = board();
    session.setCardsVisible(true);

    const serialised = wire(projectForParticipant(session, tokens[0]));
    assert.ok(!serialised.includes('authorToken'));
    for (const token of tokens) assert.ok(!serialised.includes(token));
  });

  it('marks which of the shared cards are yours', () => {
    const { session, tokens, cards } = board();
    session.setCardsVisible(true);

    const view = projectForParticipant(session, tokens[1]);
    assert.equal(view.cards.find((card) => card.id === cards[1].id).mine, true);
    assert.equal(view.cards.find((card) => card.id === cards[0].id).mine, false);
  });

  it('takes the cards away again when switched back off', () => {
    const { session, tokens } = board();

    session.setCardsVisible(true);
    assert.equal(projectForParticipant(session, tokens[0]).cards.length, 3);

    session.setCardsVisible(false);
    const view = projectForParticipant(session, tokens[0]);

    assert.equal(view.cards.length, 1);
    assert.ok(!wire(view).includes('secret from 1'));
  });

  it('makes no difference once voting has opened', () => {
    const { session, tokens } = board({ phase: 'vote' });
    assert.equal(session.cardsVisible, false);

    // Everything is revealed at Vote regardless of the toggle.
    assert.equal(projectForParticipant(session, tokens[0]).cards.length, 3);
  });
});

describe('reveal projection', () => {
  it('gives everyone every card once voting opens', () => {
    const { session, tokens } = board({ phase: 'vote' });
    const serialised = wire(projectForParticipant(session, tokens[0]));

    for (let i = 0; i < 3; i += 1) assert.ok(serialised.includes(`secret from ${i}`));
  });

  it('presents cards in the shuffled order, identically for everyone', () => {
    const { session, tokens } = board({ phase: 'vote', participants: 4, seed: 11 });

    const seenBy = tokens.map((token) =>
      projectForParticipant(session, token).cards.map((card) => card.id));

    for (const order of seenBy) assert.deepEqual(order, seenBy[0], 'one shared order');
    assert.deepEqual(session.revealOrder.get(session.columns[0].id), seenBy[0]);
  });

  it('marks a late card no differently from an early one', () => {
    const { session, tokens } = board({ phase: 'vote' });
    const late = session.addCard(tokens[1], session.columns[0].id, 'written late').card;

    const view = projectForParticipant(session, tokens[2]);
    const lateCard = view.cards.find((card) => card.id === late.id);
    const earlyCard = view.cards.find((card) => card.id !== late.id);

    assert.deepEqual(Object.keys(lateCard).sort(), Object.keys(earlyCard).sort());
  });
});

describe('what never crosses the wire', () => {
  it('omits authorship in every phase', () => {
    for (const phase of ['collect', 'vote', 'discuss']) {
      const { session, tokens } = board({ phase });

      for (const token of tokens) {
        const serialised = wire(projectForParticipant(session, token));
        assert.ok(!serialised.includes('authorToken'), `authorToken leaked in ${phase}`);
        // The tokens themselves must not appear either.
        for (const other of tokens) {
          assert.ok(!serialised.includes(other), `a participant token leaked in ${phase}`);
        }
      }
    }
  });

  it('omits timestamps and sequence numbers in every phase', () => {
    for (const phase of ['collect', 'vote', 'discuss']) {
      const { session, tokens } = board({ phase });
      const serialised = wire(projectForParticipant(session, tokens[0]));

      assert.ok(!serialised.includes('createdAt'), `createdAt leaked in ${phase}`);
      assert.ok(!serialised.includes('"seq"'), `seq leaked in ${phase}`);
    }
  });

  it('never sends the join code to a participant', () => {
    for (const phase of ['collect', 'vote', 'discuss']) {
      const { session, tokens } = board({ phase });
      const view = projectForParticipant(session, tokens[0]);

      assert.equal('code' in view, false, phase);
      assert.ok(!wire(view).includes('"code"'), phase);
    }
  });
});

describe('totals', () => {
  it('stay hidden all through voting', () => {
    const { session, tokens, cards } = board({ phase: 'vote' });
    session.setVote(tokens[0], cards[0].id, 1);
    session.setVote(tokens[1], cards[0].id, 1);

    const view = projectForParticipant(session, tokens[2]);
    const card = view.cards.find((entry) => entry.id === cards[0].id);

    assert.equal('votes' in card, false);
    assert.ok(!wire(view).includes('"up"'));
  });

  it('appear for everyone once the host closes voting', () => {
    const { session, tokens, cards } = board({ phase: 'vote' });
    session.setVote(tokens[0], cards[0].id, 1);
    session.setVote(tokens[1], cards[0].id, 1);
    session.advance();

    const view = projectForParticipant(session, tokens[2]);
    const card = view.cards.find((entry) => entry.id === cards[0].id);

    assert.equal(card.votes, 2, 'a plain count, not a breakdown');
  });

  it('shows you whether you voted, and nobody else', () => {
    const { session, tokens, cards } = board({ phase: 'vote' });
    session.setVote(tokens[0], cards[0].id, 1);

    const mine = projectForParticipant(session, tokens[0]);
    const theirs = projectForParticipant(session, tokens[1]);

    assert.equal(mine.cards.find((c) => c.id === cards[0].id).yourVote, 1);
    assert.equal(theirs.cards.find((c) => c.id === cards[0].id).yourVote, 0);
  });

  it('reports your remaining budget', () => {
    const { session, tokens, cards } = board({ phase: 'vote' });
    session.setVote(tokens[0], cards[0].id, 1);
    session.setVote(tokens[0], cards[1].id, 1);

    assert.equal(projectForParticipant(session, tokens[0]).you.votesRemaining, 3);
    assert.equal(projectForParticipant(session, tokens[1]).you.votesRemaining, 5);
  });
});

describe('delete affordance', () => {
  it('is offered on your own unvoted card and withdrawn once voted', () => {
    const { session, tokens, cards } = board({ phase: 'vote' });

    const before = projectForParticipant(session, tokens[0]);
    assert.equal(before.cards.find((c) => c.id === cards[0].id).canDelete, true);

    session.setVote(tokens[1], cards[0].id, 1);

    const after = projectForParticipant(session, tokens[0]);
    assert.equal(after.cards.find((c) => c.id === cards[0].id).canDelete, false);
  });

  it('is never offered on someone else card', () => {
    const { session, tokens, cards } = board({ phase: 'vote' });
    const view = projectForParticipant(session, tokens[0]);

    assert.equal('canDelete' in view.cards.find((c) => c.id === cards[1].id), false);
  });
});

describe('discuss projection', () => {
  it('gives every client the same ranked order and position', () => {
    const { session, tokens, cards } = board({ phase: 'vote' });
    session.setVote(tokens[0], cards[2].id, 1);
    session.advance();
    session.discussNext();

    for (const token of tokens) {
      const view = projectForParticipant(session, token);
      assert.equal(view.discuss.order[0], cards[2].id);
      assert.equal(view.discuss.index, 1);
    }
  });
});

describe('host projection', () => {
  it('shows counts but no card text during collect', () => {
    const { session } = board({ phase: 'collect' });
    const view = projectForHost(session);
    const serialised = wire(view);

    assert.equal(view.cardCount, 3);
    assert.equal(view.columns[0].cardCount, 3);
    for (let i = 0; i < 3; i += 1) {
      assert.ok(!serialised.includes(`secret from ${i}`), 'the shared screen stays blank');
    }
  });

  it('shows the cards on the shared screen only once sharing is on', () => {
    const { session } = board({ phase: 'collect' });

    // The host window must never show something the room cannot already see,
    // so the same switch governs both.
    assert.ok(!wire(projectForHost(session)).includes('secret from 1'));

    session.setCardsVisible(true);
    const shared = wire(projectForHost(session));

    for (let i = 0; i < 3; i += 1) assert.ok(shared.includes(`secret from ${i}`));
  });

  it('shows card text from the reveal onwards', () => {
    const { session } = board({ phase: 'vote' });
    const serialised = wire(projectForHost(session));

    for (let i = 0; i < 3; i += 1) assert.ok(serialised.includes(`secret from ${i}`));
  });

  it('hides vote totals from the shared screen during voting', () => {
    const { session, tokens, cards } = board({ phase: 'vote' });
    session.setVote(tokens[0], cards[0].id, 1);

    const serialised = wire(projectForHost(session));
    assert.ok(!serialised.includes('"net"'));
    assert.ok(!serialised.includes('"up"'));
  });

  it('reports how many people have spent all their votes', () => {
    // Six cards, so a participant can actually exhaust a five-vote budget.
    const { session, tokens } = sessionAt('collect', { participants: 3 });
    const column = session.columns[0].id;
    const cards = [];
    for (let i = 0; i < 6; i += 1) cards.push(session.addCard(tokens[0], column, `card ${i}`).card);
    session.advance();

    assert.equal(projectForHost(session).votingComplete, 0);

    for (let i = 0; i < 5; i += 1) session.setVote(tokens[0], cards[i].id, 1);
    assert.equal(session.votesRemaining(tokens[0]), 0);
    assert.equal(projectForHost(session).votingComplete, 1);

    for (let i = 0; i < 5; i += 1) session.setVote(tokens[1], cards[i].id, 1);
    assert.equal(projectForHost(session).votingComplete, 2);

    // Someone who leaves stops being counted as present-and-finished.
    session.disconnect(tokens[0]);
    assert.equal(projectForHost(session).votingComplete, 1);
  });

  it('shows the ranked list with vote counts in discuss', () => {
    const { session, tokens, cards } = board({ phase: 'vote' });
    session.setVote(tokens[0], cards[1].id, 1);
    session.advance();

    const view = projectForHost(session);
    assert.equal(view.ranked[0].id, cards[1].id);
    assert.equal(view.ranked[0].votes, 1);
    assert.equal(view.ranked[0].column, session.columns[0].title);
    assert.equal(view.discussIndex, 0);

    // Every card is walked through, whether or not anyone voted for it.
    assert.equal(view.ranked.length, cards.length);
  });

  it('never exposes authorship to the host either', () => {
    for (const phase of ['collect', 'vote', 'discuss']) {
      const { session, tokens } = board({ phase });
      const serialised = wire(projectForHost(session));

      assert.ok(!serialised.includes('authorToken'), phase);
      for (const token of tokens) assert.ok(!serialised.includes(token), phase);
    }
  });

  it('carries the join code, which only the host may see', () => {
    const { session } = board({ phase: 'collect' });
    assert.equal(projectForHost(session).code, session.code);
  });
});
