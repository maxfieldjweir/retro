// Participant client.
//
// Holds one object of local state, re-renders the current screen from it, and
// leaves every rule to the server. The client is a view, not an authority: if
// it lets you press something the server disagrees with, the server wins.

import { swap } from '/shared/dom.js';
import { CLIENT } from '/shared/protocol.js';
import { createBoard } from '/board.js';
import { createDiscuss } from '/discuss.js';
import { createConnection } from '/connection.js';
import { confirmIdentity, identityFor, lastCode, resetIdentity } from '/token.js';
import {
  boardPlaceholder,
  endedScreen,
  joinScreen,
  splashScreen,
  statusBar,
  updateStatus,
  waitingScreen,
} from '/views.js';

const root = document.getElementById('root');

const state = {
  stage: 'join',        // join | splash | waiting | board | ended
  status: 'connecting', // socket status
  snapshot: null,
  code: null,
  token: null,
  rejection: null,
  retryUntil: 0,
  busy: false,
  endedReason: null,
};

// Onboarding is per session, not per browser: a new retro explains itself again.
const seenSplashKey = (sessionId) => `retro:splash:${sessionId}`;

function hasSeenSplash(sessionId) {
  try {
    return sessionStorage.getItem(seenSplashKey(sessionId)) === '1';
  } catch {
    return false;
  }
}

function rememberSplash(sessionId) {
  try {
    sessionStorage.setItem(seenSplashKey(sessionId), '1');
  } catch {
    // Not worth failing over; they see it once more on reload at worst.
  }
}

const connection = createConnection({
  onWelcome(message) {
    confirmIdentity(state.code);
    state.rejection = null;
    state.busy = false;
    state.retryUntil = 0;

    state.stage = hasSeenSplash(message.sessionId) ? 'waiting' : 'splash';
    render();
  },

  onSnapshot(snapshot) {
    // A different session on the same code means the host restarted: the old
    // identity is meaningless, so take a fresh one.
    if (state.snapshot && state.snapshot.sessionId !== snapshot.sessionId) {
      state.token = resetIdentity(state.code);
    }

    state.snapshot = snapshot;

    if (snapshot.phase === 'ended') {
      state.stage = 'ended';
      state.endedReason = 'ended';
    } else if (state.stage === 'waiting' || state.stage === 'board') {
      state.stage = snapshot.phase === 'setup' ? 'waiting' : 'board';
    }

    render();
  },

  onRejected(message) {
    state.busy = false;

    if (message.reason === 'closed' || message.reason === 'ended') {
      state.stage = 'ended';
      state.endedReason = message.reason;
      connection.clearCredentials();
      render();
      return;
    }

    // Stop the socket retrying a code we already know is wrong.
    connection.clearCredentials();

    state.stage = 'join';
    state.rejection = message;
    state.retryUntil = message.retryAfterMs ? Date.now() + message.retryAfterMs : 0;

    render();
    if (state.retryUntil) scheduleUnblock();
  },

  onError(message) {
    // Card and vote rejections belong to the board, which shows them in place.
    board?.showError(message.code);
  },

  onStatus(status) {
    state.status = status;
    render();
  },
});

let unblockTimer = null;

function scheduleUnblock() {
  clearTimeout(unblockTimer);
  unblockTimer = setTimeout(() => {
    state.rejection = null;
    state.retryUntil = 0;
    render();
  }, Math.max(0, state.retryUntil - Date.now()) + 50);
}

function attemptJoin(code) {
  if (state.retryUntil > Date.now()) return;

  state.code = code;
  state.token = identityFor(code);
  state.busy = true;
  state.rejection = null;

  render();
  connection.join(code, state.token);
}

// Screens that hold something the person is part-way through — a typed code, a
// half-written card — are built once and updated in place. Detaching a node,
// even to re-attach it immediately, drops focus and selection, so `render`
// swaps nodes only when the stage actually changes.
let board = null;
let discuss = null;
let join = null;

const status = statusBar();
root.append(status);

let mounted = null;

function boardScreen(snapshot) {
  board ??= createBoard({
    maxLength: snapshot.limits.maxCardLength,
    onAdd: (columnId, text) => connection.send({ type: CLIENT.CARD_ADD, columnId, text }),
    onEdit: (cardId, text) => connection.send({ type: CLIENT.CARD_EDIT, cardId, text }),
    onDelete: (cardId) => connection.send({ type: CLIENT.CARD_DELETE, cardId }),
    onVote: (cardId, value) => connection.send({ type: CLIENT.VOTE_SET, cardId, value }),
    serverNow: () => connection.serverNow(),
  });

  board.update(snapshot);
  return board.node;
}

function discussScreen(snapshot) {
  discuss ??= createDiscuss();
  discuss.update(snapshot);
  return discuss.node;
}

function joinScreenNode() {
  join ??= joinScreen({ onSubmit: attemptJoin });

  join.update({
    rejection: state.rejection,
    retryUntil: state.retryUntil,
    busy: state.busy,
  });

  return join;
}

function currentScreen() {
  const snapshot = state.snapshot;
  const participants = snapshot?.participants ?? 0;
  const votesPerParticipant = snapshot?.limits?.votesPerParticipant ?? 10;

  switch (state.stage) {
    case 'splash':
      return splashScreen({
        votesPerParticipant,
        onDismiss() {
          if (snapshot?.sessionId) rememberSplash(snapshot.sessionId);
          state.stage = snapshot && snapshot.phase !== 'setup' ? 'board' : 'waiting';
          render();
        },
      });

    case 'waiting':
      return waitingScreen({ participants });

    case 'board':
      if (snapshot?.phase === 'collect' || snapshot?.phase === 'vote') {
        return boardScreen(snapshot);
      }
      if (snapshot?.phase === 'discuss') return discussScreen(snapshot);
      return boardPlaceholder({ phase: snapshot?.phase, participants });

    case 'ended':
      return endedScreen({ reason: state.endedReason });

    default:
      return joinScreenNode();
  }
}

function render() {
  const next = currentScreen();

  mounted = swap(root, mounted, next, status);

  updateStatus(status, state.status);
}

render();
connection.start();

// A reload during a live session should not make people retype the code.
const remembered = lastCode();
if (remembered) attemptJoin(remembered);
