// Discussion, over real sockets.
//
// The ranking itself is proved in votes.test.js. What matters here is that every
// browser in the room agrees on the order and on which card is being talked
// about, and that the scores finally appear.

import assert from 'node:assert/strict';
import path from 'node:path';
import { after, before, beforeEach, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { WebSocket } from 'ws';

import { projectForHost } from '../src/core/project.js';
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
let clock = 2_000_000_000_000;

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
  clock += 11 * 60_000;
  session = new Session({ now, random: seededRandom(9), code: '1234' });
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

/**
 * A board with a known shape across two columns.
 *
 *   column 1 (good):  goodTop 2 · goodTiedEarly 0 · goodTiedLate 0 · unloved 0
 *   column 2 (bad):   badTop  1 · badZero 0
 *
 * Every card is walked through. The three on zero in the first column differ
 * only by when they were written, which is what decides their order.
 */
function stockedBoard() {
  const [good, bad] = session.columns;
  const voters = ['voter-a', 'voter-b', 'voter-c'];
  for (const token of voters) session.join(token);

  const cards = {};
  const write = (name, column, text) => {
    cards[name] = session.addCard('writer', column, text).card;
    clock += 1000; // a distinct createdAt for each, so ties are decidable
  };

  session.join('writer');
  write('goodTop', good.id, 'good top');
  write('goodTiedEarly', good.id, 'good tied early');
  write('badTop', bad.id, 'bad top');
  write('goodTiedLate', good.id, 'good tied late');
  write('unloved', good.id, 'the unloved one');
  write('badZero', bad.id, 'bad zero');

  session.advance(); // vote

  session.setVote(voters[0], cards.goodTop.id, 1);
  session.setVote(voters[1], cards.goodTop.id, 1);
  session.setVote(voters[0], cards.badTop.id, 1);
  // `unloved`, both tied cards and `badZero` get nothing.

  return cards;
}

function closeVoting() {
  session.advance(); // discuss
  hub.broadcastNow();
}

const inDiscuss = (s) => s.phase === 'discuss';

describe('the walkthrough', () => {
  it('reaches every participant in the same order', async () => {
    stockedBoard();

    const alex = await participant();
    const sam = await participant();
    closeVoting();

    const mine = await alex.until(inDiscuss);
    const theirs = await sam.until(inDiscuss);

    assert.deepEqual(mine.discuss.order, theirs.discuss.order, 'one order, not one each');

    alex.close();
    sam.close();
  });

  it('goes column by column, in the order the host arranged them', async () => {
    const cards = stockedBoard();

    const alex = await participant();
    closeVoting();

    const seen = await alex.until(inDiscuss);
    const [good, bad] = seen.columns.map((column) => column.id);

    const columnOf = new Map(seen.cards.map((card) => [card.id, card.columnId]));
    const columnsInOrder = seen.discuss.order.map((id) => columnOf.get(id));

    // Every card from the first column, then every card from the second.
    assert.deepEqual(columnsInOrder, [good, good, good, good, bad, bad]);
    assert.equal(seen.discuss.order[0], cards.goodTop.id);

    alex.close();
  });

  it('puts the best supported card at the top of each column', async () => {
    const cards = stockedBoard();

    const alex = await participant();
    closeVoting();

    const order = (await alex.until(inDiscuss)).discuss.order;

    assert.equal(order[0], cards.goodTop.id, '2 votes leads its column');
    assert.equal(order[4], cards.badTop.id, '1 vote leads its column');

    // The 1-vote card in the second column still comes after the 0-vote cards
    // in the first: columns are walked in order, not scores.
    assert.ok(order.indexOf(cards.goodTiedLate.id) < order.indexOf(cards.badTop.id));

    alex.close();
  });

  it('puts the earlier card first when scores tie within a column', async () => {
    const cards = stockedBoard();

    const alex = await participant();
    closeVoting();

    const order = (await alex.until(inDiscuss)).discuss.order;

    assert.ok(order.indexOf(cards.goodTiedEarly.id) < order.indexOf(cards.goodTiedLate.id),
      'both on zero, so the earlier one wins');

    alex.close();
  });

  it('walks through every card, however few votes it got', async () => {
    const cards = stockedBoard();

    const alex = await participant();
    closeVoting();

    const seen = await alex.until(inDiscuss);

    assert.equal(seen.discuss.order.length, 6, 'six written, six discussed');
    assert.ok(seen.discuss.order.includes(cards.unloved.id), 'nothing is filtered out');
    assert.equal('setAside' in seen.discuss, false, 'nothing is set aside any more');

    alex.close();
  });

  it('keeps a card nobody voted for', async () => {
    const cards = stockedBoard();

    const alex = await participant();
    closeVoting();

    const order = (await alex.until(inDiscuss)).discuss.order;
    assert.ok(order.includes(cards.goodTiedEarly.id));

    alex.close();
  });

  it('starts on the top card', async () => {
    stockedBoard();

    const alex = await participant();
    closeVoting();

    assert.equal((await alex.until(inDiscuss)).discuss.index, 0);

    alex.close();
  });
});

describe('scores at last', () => {
  it('shows the totals to everyone once voting closes', async () => {
    const cards = stockedBoard();

    const alex = await participant();
    const duringVote = await alex.until((s) => s.phase === 'vote');
    assert.ok(!JSON.stringify(duringVote).includes('"votes"'), 'still hidden while voting');

    closeVoting();

    const seen = await alex.until(inDiscuss);
    const top = seen.cards.find((card) => card.id === cards.goodTop.id);
    assert.equal(top.votes, 2, 'a plain count');

    const unloved = seen.cards.find((card) => card.id === cards.unloved.id);
    assert.equal(unloved.votes, 0);

    alex.close();
  });

  it('still says nothing about who wrote or voted for what', async () => {
    stockedBoard();

    const alex = await participant();
    closeVoting();

    const raw = JSON.stringify(await alex.until(inDiscuss));

    assert.ok(!raw.includes('authorToken'));
    assert.ok(!raw.includes('writer'));
    assert.ok(!raw.includes('voter-a'));
    assert.ok(!raw.includes('createdAt'));

    alex.close();
  });
});

describe('stepping through', () => {
  it('moves everyone together when the host advances', async () => {
    stockedBoard();

    const alex = await participant();
    const sam = await participant();
    closeVoting();

    await alex.until(inDiscuss);
    await sam.until(inDiscuss);

    // A host action; it arrives over IPC in the real app.
    session.discussNext();
    hub.broadcastNow();

    assert.equal((await alex.until((s) => s.discuss.index === 1)).discuss.index, 1);
    assert.equal((await sam.until((s) => s.discuss.index === 1)).discuss.index, 1);

    session.discussNext();
    session.discussPrev();
    hub.broadcastNow();

    assert.equal((await alex.until((s) => s.discuss.index === 1)).discuss.index, 1);

    alex.close();
    sam.close();
  });

  it('will not run off either end', async () => {
    stockedBoard();

    const alex = await participant();
    closeVoting();
    await alex.until(inDiscuss);

    assert.deepEqual(session.discussPrev(), { ok: true, index: 0 });

    for (let i = 0; i < 10; i += 1) session.discussNext();
    hub.broadcastNow();

    const last = await alex.until((s) => s.discuss.index === 5);
    assert.equal(last.discuss.index, last.discuss.order.length - 1);
    assert.equal(last.discuss.order.length, 6);

    alex.close();
  });

  it('gives the host the same order, with the scores', () => {
    const cards = stockedBoard();
    session.advance();

    const view = projectForHost(session);

    assert.equal(view.ranked[0].id, cards.goodTop.id);
    assert.equal(view.ranked[0].votes, 2);
    assert.equal(view.ranked[0].column, session.columns[0].title);
    assert.equal(view.discussIndex, 0);

    // Only the count reaches the screen; there is no breakdown any more.
    assert.equal('up' in view.ranked[0], false);
    assert.equal('down' in view.ranked[0], false);
    assert.equal('net' in view.ranked[0], false);

    // The host's list and the participants' order must not diverge.
    assert.deepEqual(
      view.ranked.map((entry) => entry.id),
      session.discussable().map((entry) => entry.card.id));

    // Both cover every card now.
    assert.equal(session.ranked().length, 6);
    assert.equal(view.ranked.length, 6);
  });
});

describe('an empty retro', () => {
  it('leaves the list empty rather than breaking', async () => {
    session.join('nobody');

    const alex = await participant();
    session.advance(); // vote, with no cards
    session.advance(); // discuss
    hub.broadcastNow();

    const seen = await alex.until(inDiscuss);

    assert.deepEqual(seen.discuss.order, []);
    assert.deepEqual(seen.cards, []);
    assert.deepEqual(session.discussNext(), { ok: false, error: 'no_cards' });

    alex.close();
  });
});

describe('the door is shut', () => {
  it('refuses anyone new once discussion starts', async () => {
    stockedBoard();
    closeVoting();

    const latecomer = connect();
    await latecomer.opened;
    latecomer.send({ type: CLIENT.JOIN, code: '1234', token: 'token-latecomer1', clientTime: 1 });

    const rejected = await latecomer.waitFor(SERVER.REJECTED);
    assert.equal(rejected.reason, 'closed');

    latecomer.close();
  });

  it('lets someone already in the room reconnect', async () => {
    stockedBoard();

    const alex = await participant();
    closeVoting();
    await alex.until(inDiscuss);

    // Their laptop sleeps, or they reload the tab. (The other tokens in this
    // fixture never had sockets, so check this one rather than the total.)
    alex.close();
    await new Promise((resolve) => setTimeout(resolve, 150));
    assert.equal(session.participants.get(alex.token).connected, false);

    const back = connect();
    await back.opened;
    back.send({ type: CLIENT.JOIN, code: '1234', token: alex.token, clientTime: 1 });

    const welcome = await back.waitFor(SERVER.WELCOME);
    assert.equal(welcome.rejoined, true);

    const seen = await back.until(inDiscuss);
    assert.equal(seen.discuss.order.length, 6, 'straight back to the list');

    back.close();
  });

  it('refuses new cards and votes', async () => {
    stockedBoard();

    const alex = await participant();
    closeVoting();
    await alex.until(inDiscuss);

    const before = session.cards.length;
    alex.send({ type: CLIENT.CARD_ADD, columnId: session.columns[0].id, text: 'too late' });

    const error = await alex.waitFor(SERVER.ERROR);
    assert.equal(error.code, 'wrong_phase');
    assert.equal(session.cards.length, before);

    alex.close();
  });
});
