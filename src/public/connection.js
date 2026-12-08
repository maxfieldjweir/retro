// The participant's socket: joining, reconnecting, and clock offset.
//
// Reconnection matters more here than it looks. Laptops sleep, wifi drops, and
// a participant who loses their cards because a socket blinked would be a real
// failure of the retro, not a technical detail.

import { CLIENT, SERVER } from '/shared/protocol.js';

const RECONNECT_MIN_MS = 500;
const RECONNECT_MAX_MS = 5000;

export function createConnection({ onSnapshot, onWelcome, onRejected, onError, onStatus }) {
  let socket = null;
  let code = null;
  let token = null;
  let attempt = 0;
  let closed = false;

  // Server clock minus ours, so a shared countdown agrees across devices whose
  // clocks do not.
  let clockOffset = 0;

  function url() {
    const scheme = location.protocol === 'https:' ? 'wss:' : 'ws:';
    return `${scheme}//${location.host}/ws`;
  }

  function open() {
    if (closed) return;
    // A socket that is still CONNECTING is not ready to send on, but opening a
    // second one would leave the first orphaned with live handlers. Wait.
    if (socket && socket.readyState !== WebSocket.CLOSED) return;

    onStatus(attempt === 0 ? 'connecting' : 'reconnecting');

    try {
      socket = new WebSocket(url());
    } catch {
      return retry();
    }

    socket.addEventListener('open', () => {
      attempt = 0;
      onStatus('online');
      if (code && token) sendJoin();
    });

    socket.addEventListener('message', (event) => {
      let message;
      try {
        message = JSON.parse(event.data);
      } catch {
        return;
      }

      switch (message.type) {
        case SERVER.WELCOME:
          if (typeof message.clientTime === 'number') {
            clockOffset = message.serverTime - message.clientTime;
          }
          onWelcome(message);
          break;
        case SERVER.SNAPSHOT:
          onSnapshot(message);
          break;
        case SERVER.REJECTED:
          onRejected(message);
          break;
        case SERVER.ERROR:
          onError(message);
          break;
        default:
          break;
      }
    });

    socket.addEventListener('close', () => {
      socket = null;
      if (!closed) retry();
    });

    socket.addEventListener('error', () => {
      // 'close' always follows; retrying here too would double the backoff.
    });
  }

  function retry() {
    onStatus('offline');
    attempt += 1;
    const wait = Math.min(RECONNECT_MIN_MS * 2 ** (attempt - 1), RECONNECT_MAX_MS);
    setTimeout(open, wait);
  }

  function sendJoin() {
    send({ type: CLIENT.JOIN, code, token, clientTime: Date.now() });
  }

  function send(message) {
    if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message));
  }

  return {
    start() {
      closed = false;
      open();
    },

    /** Attempt a join. Safe to call repeatedly with different codes. */
    join(nextCode, nextToken) {
      code = nextCode;
      token = nextToken;

      if (socket?.readyState === WebSocket.OPEN) sendJoin();
      else open();
    },

    /** Forget the credentials so a reconnect does not retry a bad code. */
    clearCredentials() {
      code = null;
      token = null;
    },

    send,

    serverNow() {
      return Date.now() + clockOffset;
    },

    stop() {
      closed = true;
      socket?.close();
      socket = null;
    },
  };
}
