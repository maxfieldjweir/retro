// Collect, over real sockets, from two participants at once.
//
// The question these answer is not "does the server store a card" — cards.test
// covers that — but "what does the other person's browser actually receive".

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
let clock = 1_800_000_000_000;

const now = () => clock;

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
  hub.close();
  created.wss.close();
  created.echo.close();
  await close(created.server);
});

const open = [];

beforeEach(() => {
  // Each test shares one address, so jump past the rate limiter's memory.
  clock += 11 * 60_000;
  session = new Session({ now, random: seededRandom(3), code: '1234' });
  session.advance(); // straight into collect
});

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

  return {
    socket,
    opened: new Promise((resolve, reject) => {
      socket.once('open', resolve);
      socket.once('error', reject);
    }),
    send: (message) => socket.send(JSON.stringify(message)),

    next(timeoutMs = 2000) {
      if (queue.length) return Promise.resolve(queue.shift());
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('timed out waiting for a message')), timeoutMs);
        waiters.push((message) => { clearTimeout(timer); resolve(message); });
      });
    },

    /** Waits for the next SNAPSHOT, skipping anything else. */
    async snapshot(timeoutMs = 2000) {
      for (;;) {
        const message = await this.next(timeoutMs);
        if (message.type === SERVER.SNAPSHOT) return message;
      }
    },

    /**
     * Waits for the next ERROR. Broadcasts from other people land in the queue
     * at unpredictable moments, so a bare next() would often return one of
     * those instead of the rejection under test.
     */
    async error(timeoutMs = 2000) {
      for (;;) {
        const message = await this.next(timeoutMs);
        if (message.type === SERVER.ERROR) return message;
      }
    },

    close: () => socket.close(),
  };
}

// Tokens are unique per participant across the whole file. Reusing one leaves
// the previous test's socket registered under it, and the hub then treats the
// new participant as still connected somewhere else.
let tokenSeq = 0;

async function participant() {
  const client = connect();
  await client.opened;

  client.token = `token-${String(tokenSeq += 1).padStart(10, '0')}`;
  client.send({ type: CLIENT.JOIN, code: '1234', token: client.token, clientTime: 1 });

  await client.next(); // welcome
  // Kept, because the join consumes it and some tests want to inspect it.
  client.initial = await client.snapshot();
  return client;
}

after(() => {
  for (const socket of open) socket.close();
});

describe('writing cards', () => {
  it('shows the author their own card in full', async () => {
    const alex = await participant();
    const column = session.columns[0].id;

    alex.send({ type: CLIENT.CARD_ADD, columnId: column, text: 'standups run long' });

    const snapshot = await alex.snapshot();
    const mine = snapshot.cards.filter((card) => card.mine);

    assert.equal(mine.length, 1);
    assert.equal(mine[0].text, 'standups run long');
    assert.equal(mine[0].columnId, column);

    alex.close();
  });

  it('keeps a card out of the other browser altogether', async () => {
    const alex = await participant();
    const sam = await participant();

    alex.send({ type: CLIENT.CARD_ADD, columnId: session.columns[0].id, text: 'a private thought' });

    const seen = await sam.snapshot();
    const raw = JSON.stringify(seen);

    assert.deepEqual(seen.cards, [], 'nothing to hide, because nothing was sent');
    assert.ok(!raw.includes('a private thought'), 'the words never reach the other browser');
    assert.ok(!raw.includes('authorToken'));

    alex.close();
    sam.close();
  });

  it('still tells the other person that something was written', async () => {
    const alex = await participant();
    const sam = await participant();

    alex.send({ type: CLIENT.CARD_ADD, columnId: session.columns[1].id, text: 'live update' });

    const seen = await sam.snapshot();
    const column = seen.columns.find((entry) => entry.id === session.columns[1].id);

    // Pushed, not polled — and the count is what shows the room is busy now
    // that hidden cards leave no placeholder behind.
    assert.equal(column.cardCount, 1);
    assert.equal(seen.cards.length, 0);

    alex.close();
    sam.close();
  });

  it('refuses a card over the limit and says why', async () => {
    const alex = await participant();

    alex.send({
      type: CLIENT.CARD_ADD,
      columnId: session.columns[0].id,
      text: 'x'.repeat(281),
    });

    const error = await alex.error();
    assert.equal(error.type, SERVER.ERROR);
    assert.equal(error.code, 'too_long');
    assert.equal(error.about, CLIENT.CARD_ADD);
    assert.equal(session.cards.length, 0);

    alex.close();
  });

  it('accepts exactly the limit', async () => {
    const alex = await participant();

    alex.send({
      type: CLIENT.CARD_ADD,
      columnId: session.columns[0].id,
      text: 'x'.repeat(280),
    });

    const snapshot = await alex.snapshot();
    assert.equal(snapshot.cards.length, 1);

    alex.close();
  });
});

describe('editing and deleting', () => {
  it('lets the author change their own card', async () => {
    const alex = await participant();
    alex.send({ type: CLIENT.CARD_ADD, columnId: session.columns[0].id, text: 'first thought' });

    const added = await alex.snapshot();
    const id = added.cards[0].id;

    alex.send({ type: CLIENT.CARD_EDIT, cardId: id, text: 'better thought' });

    const edited = await alex.snapshot();
    assert.equal(edited.cards[0].text, 'better thought');

    alex.close();
  });

  it('refuses an edit even from someone who knows the card id', async () => {
    const alex = await participant();
    const sam = await participant();

    alex.send({ type: CLIENT.CARD_ADD, columnId: session.columns[0].id, text: 'mine alone' });
    await alex.snapshot();

    // Sam's client was never sent this id; taking it from the session is a
    // stand-in for a malicious client that guessed or scraped one.
    const id = session.cards[0].id;
    sam.send({ type: CLIENT.CARD_EDIT, cardId: id, text: 'hijacked' });

    const error = await sam.error();
    assert.equal(error.code, 'not_yours');
    assert.equal(session.cards[0].text, 'mine alone');

    alex.close();
    sam.close();
  });

  it('refuses a delete even from someone who knows the card id', async () => {
    const alex = await participant();
    const sam = await participant();

    alex.send({ type: CLIENT.CARD_ADD, columnId: session.columns[0].id, text: 'mine alone' });
    await alex.snapshot();

    sam.send({ type: CLIENT.CARD_DELETE, cardId: session.cards[0].id });

    const error = await sam.error();
    assert.equal(error.code, 'not_yours');
    assert.equal(session.cards.length, 1);

    alex.close();
    sam.close();
  });

  it('drops the count for everyone when a card is deleted', async () => {
    const alex = await participant();
    const sam = await participant();

    alex.send({ type: CLIENT.CARD_ADD, columnId: session.columns[0].id, text: 'never mind' });
    assert.equal((await sam.snapshot()).columns[0].cardCount, 1);

    alex.send({ type: CLIENT.CARD_DELETE, cardId: (await alex.snapshot()).cards[0].id });

    assert.equal((await sam.snapshot()).columns[0].cardCount, 0);

    alex.close();
    sam.close();
  });

  it('sends the state back when a command is rejected', async () => {
    const alex = await participant();

    // A card id that never existed: the client is out of step, so it is
    // resynced rather than left guessing.
    alex.send({ type: CLIENT.CARD_EDIT, cardId: 'ghost', text: 'hello' });

    const error = await alex.error();
    assert.equal(error.type, SERVER.ERROR);

    const resync = await alex.next();
    assert.equal(resync.type, SERVER.SNAPSHOT);

    alex.close();
  });
});

describe('what the board carries', () => {
  it('never puts a timestamp in front of a participant', async () => {
    const alex = await participant();
    alex.send({ type: CLIENT.CARD_ADD, columnId: session.columns[0].id, text: 'whenever' });

    const snapshot = await alex.snapshot();
    const raw = JSON.stringify(snapshot);

    assert.ok(!raw.includes('createdAt'));
    assert.ok(!raw.includes('"seq"'));

    alex.close();
  });

  it('keeps the columns and the limit on the snapshot', async () => {
    const alex = await participant();

    assert.equal(alex.initial.limits.maxCardLength, 280);
    assert.equal(alex.initial.columns.length, 4);
    assert.equal(alex.initial.you.canAdd, true);

    alex.close();
  });

  it('counts only the people still connected', async () => {
    const alex = await participant();
    const sam = await participant();

    alex.send({ type: CLIENT.CARD_ADD, columnId: session.columns[0].id, text: 'tick' });
    assert.equal((await sam.snapshot()).participants, 2);

    sam.close();
    await new Promise((resolve) => setTimeout(resolve, 120));

    assert.equal(session.connectedCount(), 1);
    alex.close();
  });
});

describe('the host sharing cards live', () => {
  it('sends the other cards out the moment it is switched on', async () => {
    const alex = await participant();
    const sam = await participant();

    alex.send({ type: CLIENT.CARD_ADD, columnId: session.columns[0].id, text: 'now you see it' });
    assert.deepEqual((await sam.snapshot()).cards, []);

    // A host action, arriving over IPC in the real app.
    session.setCardsVisible(true);
    hub.broadcastNow();

    const shared = await sam.snapshot();
    assert.equal(shared.cards.length, 1);
    assert.equal(shared.cards[0].text, 'now you see it');
    assert.equal(shared.cards[0].mine, false);

    alex.close();
    sam.close();
  });

  it('takes them away again when switched off', async () => {
    const alex = await participant();
    const sam = await participant();

    alex.send({ type: CLIENT.CARD_ADD, columnId: session.columns[0].id, text: 'fleeting' });
    await sam.snapshot();

    session.setCardsVisible(true);
    hub.broadcastNow();
    assert.equal((await sam.snapshot()).cards.length, 1);

    session.setCardsVisible(false);
    hub.broadcastNow();

    const hidden = await sam.snapshot();
    assert.deepEqual(hidden.cards, []);
    assert.ok(!JSON.stringify(hidden).includes('fleeting'));

    alex.close();
    sam.close();
  });

  it('never lets a participant flip it themselves', async () => {
    const sam = await participant();

    // There is no such message type; the wire has no word for it.
    sam.send({ type: 'session:setCardsVisible', value: true });
    sam.send({ type: 'setCardsVisible', value: true });
    await new Promise((resolve) => setTimeout(resolve, 150));

    assert.equal(session.cardsVisible, false);
    sam.close();
  });

  it('leaves your own cards alone either way', async () => {
    const alex = await participant();

    alex.send({ type: CLIENT.CARD_ADD, columnId: session.columns[0].id, text: 'always mine' });
    assert.equal((await alex.snapshot()).cards[0].text, 'always mine');

    session.setCardsVisible(true);
    hub.broadcastNow();
    assert.equal((await alex.snapshot()).cards[0].text, 'always mine');

    session.setCardsVisible(false);
    hub.broadcastNow();

    const mine = await alex.snapshot();
    assert.equal(mine.cards.length, 1);
    assert.equal(mine.cards[0].text, 'always mine');
    assert.equal(mine.cards[0].mine, true);

    alex.close();
  });
});
