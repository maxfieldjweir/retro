// End-to-end over a real socket: the join handshake, rate limiting, the cap,
// and what a participant actually receives on the wire.

import assert from 'node:assert/strict';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { WebSocket } from 'ws';

import { Session } from '../src/core/session.js';
import { close, createServer, listen } from '../src/server/httpServer.js';
import { createHub } from '../src/server/wsHub.js';
import { REJECT, SERVER } from '../src/shared/protocol.js';
import { seededRandom } from './helpers.js';

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../src');

let created;
let hub;
let origin;
let session;
let clock = 1_700_000_000_000;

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

function freshSession(options = {}) {
  // Every client here shares one address, so failed attempts from an earlier
  // test would still be blocking this one. Jumping the injected clock past the
  // limiter's memory gives each test a clean slate, as a real new session would.
  clock += 11 * 60_000;

  session = new Session({ now, random: seededRandom(7), code: '1234', ...options });
  return session;
}

/** A participant socket with a promise-based read. */
function connect() {
  const socket = new WebSocket(origin);
  const queue = [];
  const waiters = [];

  socket.on('message', (raw) => {
    const message = JSON.parse(raw.toString());
    const waiter = waiters.shift();
    if (waiter) waiter(message);
    else queue.push(message);
  });

  const open = new Promise((resolve, reject) => {
    socket.once('open', resolve);
    socket.once('error', reject);
  });

  return {
    socket,
    open,
    send: (message) => socket.send(JSON.stringify(message)),

    /** Next message, with a timeout so a hang fails rather than stalls. */
    next(timeoutMs = 2000) {
      if (queue.length) return Promise.resolve(queue.shift());

      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('timed out waiting for a message')), timeoutMs);
        waiters.push((message) => { clearTimeout(timer); resolve(message); });
      });
    },

    close: () => socket.close(),
  };
}

async function join(client, { code = '1234', token = 'token-aaaaaaaa' } = {}) {
  client.send({ type: 'join', code, token, clientTime: 111 });
  return client.next();
}

describe('joining', () => {
  it('welcomes a correct code and sends a snapshot', async () => {
    freshSession();
    const client = connect();
    await client.open;

    const welcome = await join(client);
    assert.equal(welcome.type, SERVER.WELCOME);
    assert.equal(welcome.sessionId, session.id);
    assert.equal(welcome.rejoined, false);
    assert.equal(welcome.clientTime, 111, 'echoed for the clock offset');

    const snapshot = await client.next();
    assert.equal(snapshot.type, SERVER.SNAPSHOT);
    assert.equal(snapshot.phase, 'setup');
    assert.equal(snapshot.columns.length, 4);

    client.close();
  });

  it('refuses a wrong code without joining anyone', async () => {
    freshSession();
    const client = connect();
    await client.open;

    const rejected = await join(client, { code: '9999' });
    assert.equal(rejected.type, SERVER.REJECTED);
    assert.equal(rejected.reason, REJECT.BAD_CODE);
    assert.equal(session.participants.size, 0);

    client.close();
  });

  it('refuses a malformed token', async () => {
    freshSession();
    const client = connect();
    await client.open;

    const rejected = await join(client, { token: 'short' });
    assert.equal(rejected.reason, REJECT.MALFORMED);

    client.close();
  });

  it('never echoes the join code back', async () => {
    freshSession();
    const client = connect();
    await client.open;

    const welcome = await join(client);
    const snapshot = await client.next();

    assert.ok(!JSON.stringify(welcome).includes('"code"'));
    assert.ok(!JSON.stringify(snapshot).includes('"code"'));

    client.close();
  });

  it('keeps your cards when you reconnect', async () => {
    freshSession();
    session.advance(); // collect

    const first = connect();
    await first.open;
    await join(first);
    await first.next();

    session.addCard('token-aaaaaaaa', session.columns[0].id, 'written before the drop');
    first.close();

    // Same token, new socket.
    const second = connect();
    await second.open;
    const welcome = await join(second);

    assert.equal(welcome.rejoined, true);

    const snapshot = await second.next();
    const mine = snapshot.cards.filter((card) => card.mine);
    assert.equal(mine.length, 1);
    assert.equal(mine[0].text, 'written before the drop');

    second.close();
  });

  it('turns people away once the session is full', async () => {
    freshSession({ limits: { maxParticipants: 2 } });

    const clients = [];
    for (const token of ['token-aaaaaaaa', 'token-bbbbbbbb']) {
      const client = connect();
      await client.open;
      const welcome = await join(client, { token });
      assert.equal(welcome.type, SERVER.WELCOME);
      await client.next();
      clients.push(client);
    }

    const extra = connect();
    await extra.open;
    const rejected = await join(extra, { token: 'token-cccccccc' });

    assert.equal(rejected.reason, REJECT.FULL);

    extra.close();
    for (const client of clients) client.close();
  });

  it('refuses joins once the retro reaches discuss', async () => {
    freshSession();
    session.advance();
    session.advance();
    session.advance();

    const client = connect();
    await client.open;

    assert.equal((await join(client)).reason, REJECT.CLOSED);
    client.close();
  });
});

describe('code guessing', () => {
  it('slows down after three wrong codes on one connection', async () => {
    freshSession();
    const client = connect();
    await client.open;

    for (let attempt = 1; attempt <= 2; attempt += 1) {
      const rejected = await join(client, { code: '0000' });
      assert.equal(rejected.reason, REJECT.BAD_CODE);
      assert.ok(!rejected.retryAfterMs, `attempt ${attempt} is free`);
    }

    const third = await join(client, { code: '0000' });
    assert.equal(third.reason, REJECT.BAD_CODE);
    assert.equal(third.retryAfterMs, 2000, 'the third failure starts the wait');

    const fourth = await join(client, { code: '0000' });
    assert.equal(fourth.reason, REJECT.RATE_LIMITED);
    assert.ok(fourth.retryAfterMs > 0);

    client.close();
  });

  it('still refuses the correct code while blocked', async () => {
    freshSession();
    const client = connect();
    await client.open;

    for (let i = 0; i < 3; i += 1) await join(client, { code: '0000' });

    const rejected = await join(client, { code: '1234' });
    assert.equal(rejected.reason, REJECT.RATE_LIMITED);
    assert.equal(session.participants.size, 0);

    client.close();
  });

  it('lets the right code through once the wait has passed', async () => {
    freshSession();
    const client = connect();
    await client.open;

    for (let i = 0; i < 3; i += 1) await join(client, { code: '0000' });

    clock += 2500; // injected clock: no real waiting
    const welcome = await join(client, { code: '1234' });

    assert.equal(welcome.type, SERVER.WELCOME);
    client.close();
  });

  it('does not hand out a fresh allowance on reconnect', async () => {
    freshSession();

    const first = connect();
    await first.open;
    for (let i = 0; i < 3; i += 1) await join(first, { code: '0000' });
    first.close();

    // A new socket from the same address inherits the address-level block.
    const second = connect();
    await second.open;
    const rejected = await join(second, { code: '0000' });

    assert.equal(rejected.reason, REJECT.RATE_LIMITED);
    second.close();
  });
});

describe('live updates', () => {
  it('pushes a new snapshot to everyone when the phase changes', async () => {
    freshSession();

    const client = connect();
    await client.open;
    await join(client);
    await client.next(); // initial snapshot

    session.advance();
    hub.broadcast();

    const snapshot = await client.next();
    assert.equal(snapshot.phase, 'collect');

    client.close();
  });

  it('counts a participant as gone once their socket closes', async () => {
    freshSession();

    const client = connect();
    await client.open;
    await join(client);
    await client.next();

    assert.equal(session.connectedCount(), 1);

    client.close();
    await new Promise((resolve) => setTimeout(resolve, 100));

    assert.equal(session.connectedCount(), 0);
    assert.equal(session.participants.size, 1, 'they keep their slot and their cards');
  });
});
