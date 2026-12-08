// Voting, over real sockets.
//
// The core suite already proves the budget arithmetic. What these check is what
// each browser is actually handed: the shuffle, the hidden totals, and the fact
// that collecting stays open.

import assert from 'node:assert/strict';
import path from 'node:path';
import { after, before, beforeEach, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { WebSocket } from 'ws';

import { Session } from '../src/core/session.js';
import { close, createServer, listen } from '../src/server/httpServer.js';
import { createHub } from '../src/server/wsHub.js';
import { CLIENT, SERVER } from '../src/shared/protocol.js';
import { seededRandom } from './helpers.js';

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../src');

let created;
let hub;
let origin;
let session;
let clock = 1_900_000_000_000;

const now = () => clock;
const open = [];

before(async () => {
  created = createServer({
    publicDir: path.join(SRC, 'public'),
    sharedDir: path.join(SRC, 'shared'),
  });

  const port = await listen({ server: created.server, port: 0, host: '127.0.0.1' });
  origin = `ws://127.0.0.1:${port}/ws`;

  hub = createHub({ wss: created.wss, getSession: () => session, now });
});

after(async () => {
  for (const socket of open) socket.close();
  hub.close();
  created.wss.close();
  created.echo.close();
  await close(created.server);
});

beforeEach(() => {
  clock += 11 * 60_000; // past the rate limiter's memory
  session = new Session({ now, random: seededRandom(5), code: '1234' });
  session.advance(); // collect
});

let tokenSeq = 0;

function connect() {
  const socket = new WebSocket(origin);
  open.push(socket);

  const queue = [];
  const waiters = [];

  socket.on('message', (raw) => {
    const message = JSON.parse(raw.toString());
    const waiter = waiters.shift();
    if (waiter) waiter(message);
    else queue.push(message);
  });

  const client = {
    socket,
    opened: new Promise((resolve, reject) => {
      socket.once('open', resolve);
      socket.once('error', reject);
    }),
    send: (message) => socket.send(JSON.stringify(message)),

    next(timeoutMs = 2000) {
      if (queue.length) return Promise.resolve(queue.shift());
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('timed out')), timeoutMs);
        waiters.push((message) => { clearTimeout(timer); resolve(message); });
      });
    },

    async waitFor(type, timeoutMs = 2000) {
      for (;;) {
        const message = await client.next(timeoutMs);
        if (message.type === type) return message;
      }
    },

    snapshot: (ms) => client.waitFor(SERVER.SNAPSHOT, ms),
    error: (ms) => client.waitFor(SERVER.ERROR, ms),

    /**
     * Reads snapshots until one satisfies `predicate`.
     *
     * Broadcasts are coalesced, so how many snapshots a client receives for a
     * given change is deliberately not fixed. Asserting on "the next one"
     * makes a test that depends on timing; asserting on "eventually one that
     * looks like this" matches how the real client behaves.
     */
    async until(predicate, timeoutMs = 2000) {
      const deadline = Date.now() + timeoutMs;
      for (;;) {
        const snapshot = await client.snapshot(Math.max(50, deadline - Date.now()));
        if (predicate(snapshot)) return snapshot;
      }
    },

    close: () => socket.close(),
  };

  return client;
}

async function participant() {
  const client = connect();
  await client.opened;

  client.token = `token-${String(tokenSeq += 1).padStart(10, '0')}`;
  client.send({ type: CLIENT.JOIN, code: '1234', token: client.token, clientTime: 1 });

  await client.waitFor(SERVER.WELCOME);
  client.initial = await client.snapshot();
  return client;
}

/** Fills the board with `count` cards, then opens voting. */
function stock(count = 12) {
  const column = session.columns[0].id;
  const cards = [];
  for (let i = 0; i < count; i += 1) {
    cards.push(session.addCard('author-token', column, `card ${i}`).card);
  }
  return cards;
}

function openVoting() {
  session.advance();
  hub.broadcastNow();
}

describe('the reveal', () => {
  it('hands every card to everyone when voting opens', async () => {
    session.join('author-token');
    stock(6);

    const alex = await participant();
    const sam = await participant();
    assert.deepEqual(alex.initial.cards, [], 'nothing shared during collect');

    openVoting();

    const seen = await alex.until((s) => s.phase === 'vote');
    assert.equal(seen.cards.length, 6);
    for (let i = 0; i < 6; i += 1) {
      assert.ok(JSON.stringify(seen).includes(`card ${i}`));
    }

    const same = await sam.snapshot();
    assert.deepEqual(same.cards.map((card) => card.id), seen.cards.map((card) => card.id),
      'one shared order, not one per person');

    alex.close();
    sam.close();
  });

  it('does not hand them out in the order they were written', async () => {
    session.join('author-token');
    const written = stock(12).map((card) => card.id);

    const alex = await participant();
    openVoting();

    const revealed = (await alex.until((s) => s.phase === 'vote')).cards.map((card) => card.id);

    assert.deepEqual([...revealed].sort(), [...written].sort(), 'same cards');
    assert.notDeepEqual(revealed, written, 'shuffled, so order hints at nothing');

    alex.close();
  });

  it('still says nothing about who wrote what', async () => {
    session.join('author-token');
    stock(4);

    const alex = await participant();
    openVoting();

    const raw = JSON.stringify(await alex.until((s) => s.phase === 'vote'));
    assert.ok(!raw.includes('authorToken'));
    assert.ok(!raw.includes('author-token'));
    assert.ok(!raw.includes('createdAt'));

    alex.close();
  });
});

describe('casting votes', () => {
  it('spends one and reports the balance', async () => {
    session.join('author-token');
    stock(3);

    const alex = await participant();
    openVoting();

    const revealed = await alex.until((s) => s.phase === 'vote');
    alex.send({ type: CLIENT.VOTE_SET, cardId: revealed.cards[0].id, value: 1 });

    const after = await alex.until((s) => s.you.votesRemaining === 4);
    assert.equal(after.cards.find((card) => card.id === revealed.cards[0].id).yourVote, 1);

    alex.close();
  });

  it('gives the vote back when it is taken back', async () => {
    session.join('author-token');
    stock(3);

    const alex = await participant();
    openVoting();

    const id = (await alex.until((s) => s.phase === 'vote')).cards[0].id;

    alex.send({ type: CLIENT.VOTE_SET, cardId: id, value: 1 });
    const cast = await alex.until((s) => s.you.votesRemaining === 4);
    assert.equal(cast.cards.find((card) => card.id === id).yourVote, 1);

    alex.send({ type: CLIENT.VOTE_SET, cardId: id, value: 0 });

    const refunded = await alex.until((s) => s.you.votesRemaining === 5);
    assert.equal(refunded.cards.find((card) => card.id === id).yourVote, 0);

    alex.close();
  });

  it('refuses the sixth and says why', async () => {
    session.join('author-token');
    const cards = stock(12);

    const alex = await participant();
    openVoting();

    const revealed = (await alex.until((s) => s.phase === 'vote')).cards;
    for (let i = 0; i < 5; i += 1) {
      alex.send({ type: CLIENT.VOTE_SET, cardId: revealed[i].id, value: 1 });
    }
    await new Promise((resolve) => setTimeout(resolve, 200));

    alex.send({ type: CLIENT.VOTE_SET, cardId: revealed[5].id, value: 1 });

    const error = await alex.error();
    assert.equal(error.code, 'no_votes_left');
    assert.equal(session.votesRemaining(alex.token), 0);
    assert.equal(cards.length, 12);

    alex.close();
  });

  it('shows you your own vote and nobody else’s', async () => {
    session.join('author-token');
    stock(3);

    const alex = await participant();
    const sam = await participant();
    openVoting();

    const id = (await alex.until((s) => s.phase === 'vote')).cards[0].id;

    alex.send({ type: CLIENT.VOTE_SET, cardId: id, value: 1 });
    await alex.until((s) => s.you.votesRemaining === 4);

    const theirs = await sam.until((s) => s.phase === 'vote');
    const card = theirs.cards.find((entry) => entry.id === id);

    assert.equal(card.yourVote, 0, 'their own vote, which is none');
    assert.equal(theirs.you.votesRemaining, 5);

    alex.close();
    sam.close();
  });
});

describe('totals stay hidden', () => {
  it('sends no scores at all while voting is open', async () => {
    session.join('author-token');
    stock(3);

    const alex = await participant();
    const sam = await participant();
    openVoting();

    const id = (await alex.until((s) => s.phase === 'vote')).cards[0].id;
    await sam.until((s) => s.phase === 'vote');

    alex.send({ type: CLIENT.VOTE_SET, cardId: id, value: 1 });
    sam.send({ type: CLIENT.VOTE_SET, cardId: id, value: 1 });

    const raw = JSON.stringify(await sam.until((s) => s.you.votesRemaining === 4));
    assert.ok(!raw.includes('"votes":'), 'no count reaches anyone while voting is open');

    alex.close();
    sam.close();
  });
});

describe('collecting stays open during voting', () => {
  it('accepts a new card and shows it to everyone straight away', async () => {
    session.join('author-token');
    stock(4);

    const alex = await participant();
    const sam = await participant();
    openVoting();

    await alex.until((s) => s.phase === 'vote');
    await sam.until((s) => s.phase === 'vote');

    alex.send({ type: CLIENT.CARD_ADD, columnId: session.columns[0].id, text: 'thought of late' });

    const mine = await alex.until((s) => s.cards.length === 5);
    assert.ok(mine.cards.some((c) => c.text === 'thought of late'));

    const theirs = await sam.until((s) => s.cards.length === 5);
    assert.ok(JSON.stringify(theirs).includes('thought of late'));

    alex.close();
    sam.close();
  });

  it('gives a late card the same shape as an early one', async () => {
    session.join('author-token');
    stock(4);

    const alex = await participant();
    const sam = await participant();

    // Both of these are Alex's, one written before the reveal and one after.
    alex.send({ type: CLIENT.CARD_ADD, columnId: session.columns[0].id, text: 'written early' });
    await alex.until((s) => s.cards.some((card) => card.text === 'written early'));

    openVoting();
    await alex.until((s) => s.phase === 'vote');

    alex.send({ type: CLIENT.CARD_ADD, columnId: session.columns[0].id, text: 'written late' });

    const hasLate = (s) => s.phase === 'vote' && s.cards.some((card) => card.text === 'written late');
    const find = (snapshot, text) => snapshot.cards.find((card) => card.text === text);

    // To everyone else, both are simply cards.
    const theirs = await sam.until(hasLate);
    assert.deepEqual(
      Object.keys(find(theirs, 'written late')).sort(),
      Object.keys(find(theirs, 'written early')).sort(),
      'nothing on the card marks it as late');
    assert.equal(find(theirs, 'written late').mine, false);

    // And to their author, the two look alike as well.
    const mine = await alex.until(hasLate);
    assert.deepEqual(
      Object.keys(find(mine, 'written late')).sort(),
      Object.keys(find(mine, 'written early')).sort());

    alex.close();
    sam.close();
  });

  it('refuses an edit once the cards are revealed', async () => {
    session.join('author-token');

    const alex = await participant();
    alex.send({ type: CLIENT.CARD_ADD, columnId: session.columns[0].id, text: 'mine, early' });
    const id = (await alex.until((s) => s.cards.length === 1)).cards[0].id;

    openVoting();
    await alex.until((s) => s.phase === 'vote');

    alex.send({ type: CLIENT.CARD_EDIT, cardId: id, text: 'changed my mind' });

    const error = await alex.error();
    assert.equal(error.code, 'locked');
    assert.equal(session.cardById(id).text, 'mine, early');

    alex.close();
  });

  it('lets you withdraw your own card until someone votes on it', async () => {
    session.join('author-token');
    stock(2);

    const alex = await participant();
    const sam = await participant();

    alex.send({ type: CLIENT.CARD_ADD, columnId: session.columns[0].id, text: 'second thoughts' });
    const id = (await alex.until((s) => s.cards.length === 1)).cards[0].id;

    openVoting();
    const revealed = await alex.until((s) => s.phase === 'vote');
    assert.equal(revealed.cards.find((card) => card.id === id).canDelete, true);

    await sam.until((s) => s.phase === 'vote');
    sam.send({ type: CLIENT.VOTE_SET, cardId: id, value: 1 });

    await alex.until((s) => s.cards.find((card) => card.id === id)?.canDelete === false);

    alex.send({ type: CLIENT.CARD_DELETE, cardId: id });
    const error = await alex.error();
    assert.equal(error.code, 'has_votes');

    alex.close();
    sam.close();
  });
});

describe('joining mid-vote', () => {
  it('admits a latecomer with a full five votes', async () => {
    session.join('author-token');
    stock(3);
    openVoting();

    const late = await participant();

    assert.equal(late.initial.phase, 'vote');
    assert.equal(late.initial.you.votesRemaining, 5);
    assert.equal(late.initial.cards.length, 3);

    late.close();
  });
});
