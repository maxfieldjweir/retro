// The WebSocket half of the participant server.
//
// Owns connection state, the join handshake and broadcasting. It translates
// between sockets and core commands and does no retro logic of its own.

import { codeMatches } from '../core/codes.js';
import { projectForParticipant } from '../core/project.js';
import { CLIENT, REJECT, SERVER } from '../shared/protocol.js';
import { normaliseRemote } from './net.js';
import { createRateLimiter } from './rateLimit.js';

// Snapshots are coalesced rather than sent per keystroke-free action, so a
// burst of cards from a busy room becomes one update per client.
const BROADCAST_INTERVAL_MS = 50;

// A browser that has gone away without closing cleanly (laptop lid, dead wifi)
// would otherwise sit in the participant count forever.
const HEARTBEAT_MS = 30_000;

const send = (socket, type, payload) => {
  if (socket.readyState !== socket.OPEN) return;
  socket.send(JSON.stringify({ type, ...payload }));
};

/**
 * @param {object} options
 * @param {import('ws').WebSocketServer} options.wss
 * @param {() => (import('../core/session.js').Session | null)} options.getSession
 * @param {() => number} options.now
 * @param {() => void} [options.onChange] called when participants change, so
 *        the host window can update its count
 */
export function createHub({ wss, getSession, now, onChange = () => {} }) {
  /** @type {Map<import('ws').WebSocket, {token: string|null, address: string}>} */
  const clients = new Map();

  const limiter = createRateLimiter({ now });

  let broadcastTimer = null;
  let heartbeatTimer = null;
  let connectionSeq = 0;

  function snapshotFor(socket, client) {
    const session = getSession();
    if (!session || !client.token) return;

    send(socket, SERVER.SNAPSHOT, projectForParticipant(session, client.token));
  }

  function broadcastNow() {
    // Cancel any coalesced broadcast still pending, or it fires afterwards and
    // sends everyone a second copy of what they already have.
    clearTimeout(broadcastTimer);
    broadcastTimer = null;

    for (const [socket, client] of clients) {
      if (client.token) snapshotFor(socket, client);
    }
  }

  /** Coalesce: many changes in one tick produce one snapshot per client. */
  function broadcast() {
    if (broadcastTimer) return;
    broadcastTimer = setTimeout(broadcastNow, BROADCAST_INTERVAL_MS);
  }

  function handleJoin(socket, client, message) {
    const session = getSession();
    if (!session) return send(socket, SERVER.REJECTED, { reason: REJECT.NO_SESSION });

    // Both keys must allow it: the socket itself, and the address behind it,
    // so that reconnecting does not reset the count.
    for (const key of [client.key, client.address]) {
      const verdict = limiter.check(key);
      if (!verdict.allowed) {
        return send(socket, SERVER.REJECTED, {
          reason: REJECT.RATE_LIMITED,
          retryAfterMs: verdict.retryAfterMs,
        });
      }
    }

    const token = typeof message.token === 'string' ? message.token : '';
    if (!token || token.length < 8 || token.length > 128) {
      return send(socket, SERVER.REJECTED, { reason: REJECT.MALFORMED });
    }

    if (!codeMatches(session.code, message.code)) {
      limiter.fail(client.address);
      const { retryAfterMs } = limiter.fail(client.key);

      return send(socket, SERVER.REJECTED, {
        reason: REJECT.BAD_CODE,
        retryAfterMs,
      });
    }

    const result = session.join(token);
    if (!result.ok) {
      // A correct code that cannot be admitted is not an attack; clear the count.
      limiter.succeed(client.key);
      limiter.succeed(client.address);

      const reason = result.error === 'full' ? REJECT.FULL : REJECT.CLOSED;
      return send(socket, SERVER.REJECTED, { reason });
    }

    limiter.succeed(client.key);
    limiter.succeed(client.address);

    client.token = token;

    send(socket, SERVER.WELCOME, {
      sessionId: session.id,
      serverTime: now(),
      // Echoed so the client can work out its clock offset for the countdown.
      clientTime: message.clientTime ?? null,
      rejoined: result.rejoined,
    });

    snapshotFor(socket, client);
    onChange();
    broadcast();
  }

  /** Card and vote commands. Everything here requires a joined client. */
  function handleCommand(socket, client, message) {
    const session = getSession();
    if (!session || !client.token) return;

    const token = client.token;
    let result;

    switch (message.type) {
      case CLIENT.CARD_ADD:
        result = session.addCard(token, message.columnId, message.text);
        break;
      case CLIENT.CARD_EDIT:
        result = session.editCard(token, message.cardId, message.text);
        break;
      case CLIENT.CARD_DELETE:
        result = session.deleteCard(token, message.cardId);
        break;
      case CLIENT.VOTE_SET:
        result = session.setVote(token, message.cardId, message.value);
        break;
      default:
        return;
    }

    if (!result.ok) {
      send(socket, SERVER.ERROR, { code: result.error, about: message.type });
      // Still resend state: the client's view may be stale, which is often
      // exactly why the command was rejected.
      snapshotFor(socket, client);
      return;
    }

    onChange();
    broadcast();
  }

  wss.on('connection', (socket, request) => {
    const address = normaliseRemote(request.socket.remoteAddress);
    connectionSeq += 1;

    const client = {
      token: null,
      address,
      // Identifies this socket for rate limiting, distinct from the address.
      key: `socket:${connectionSeq}`,
      alive: true,
    };

    clients.set(socket, client);

    socket.on('pong', () => { client.alive = true; });

    socket.on('message', (raw) => {
      let message;
      try {
        message = JSON.parse(raw.toString());
      } catch {
        return; // not JSON; ignore rather than disconnect
      }
      if (!message || typeof message.type !== 'string') return;

      if (message.type === CLIENT.JOIN) handleJoin(socket, client, message);
      else if (client.token) handleCommand(socket, client, message);
    });

    socket.on('close', () => {
      clients.delete(socket);
      limiter.forget(client.key);

      const session = getSession();
      // Only mark absent if no other tab of theirs is still connected.
      if (session && client.token && !tokenStillConnected(client.token)) {
        session.disconnect(client.token);
        onChange();
        broadcast();
      }
    });

    socket.on('error', () => { /* close will follow */ });
  });

  function tokenStillConnected(token) {
    for (const client of clients.values()) if (client.token === token) return true;
    return false;
  }

  heartbeatTimer = setInterval(() => {
    for (const [socket, client] of clients) {
      if (!client.alive) {
        socket.terminate();
        continue;
      }
      client.alive = false;
      socket.ping();
    }
  }, HEARTBEAT_MS);

  // Node keeps running for an interval; this one should not hold the app open.
  heartbeatTimer.unref?.();

  return {
    broadcast,
    broadcastNow,

    /** Number of live sockets, which is not the same as participants. */
    get connectionCount() {
      return clients.size;
    },

    /** Drops everyone, for End session. */
    disconnectAll(reason = REJECT.CLOSED) {
      for (const socket of clients.keys()) {
        send(socket, SERVER.REJECTED, { reason });
        socket.close();
      }
      clients.clear();
    },

    close() {
      clearInterval(heartbeatTimer);
      if (broadcastTimer) clearTimeout(broadcastTimer);
      broadcastTimer = null;
    },
  };
}
