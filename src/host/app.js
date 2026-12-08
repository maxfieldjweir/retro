// Host window.
//
// Remember this is on a projector: everything here is sized to be read from the
// back of a room, and nothing participants have written appears before reveal.

import { el, replaceChildren } from '/shared/dom.js';
import { formatDuration, plural } from '/shared/format.js';

const root = document.getElementById('root');

let state = null;
/** Column id currently being renamed, so a re-render does not cancel the edit. */
let editing = null;

const api = window.retro;

function render(next) {
  state = next;

  // The host UI rebuilds wholesale on every state push, which would tear the
  // note box out from under someone mid-sentence. Remember where the caret is
  // and put it back afterwards.
  const active = document.activeElement;
  const typingNote = active?.classList?.contains('note-input');
  const caret = typingNote
    ? { start: active.selectionStart, end: active.selectionEnd }
    : null;

  replaceChildren(root,
    joinPanel(state.network, state.session),
    state.session ? phasePanel(state.session) : null,
    state.session?.phase === 'setup' ? columnEditor(state.session) : null,
    state.session?.phase === 'collect' ? collectBoard(state.session) : null,
    state.session?.phase === 'vote' ? voteBoard(state.session) : null,
    state.session?.phase === 'discuss' ? discussBoard(state.session) : null,
    state.session ? sessionControls(state) : null,
    networkSettings(state.network));

  if (caret) {
    const box = root.querySelector('.note-input');
    if (box) {
      box.focus();
      box.setSelectionRange(caret.start, caret.end);
    }
  }

  restartCountdown();
}

// ------------------------------------------------------------- join details

function joinPanel(network, session) {
  if (network.status !== 'running') {
    return el('section.panel', {},
      el('p.milestone', {}, 'Retrospective'),
      el('div.status', {},
        el('span.dot', { class: network.status }),
        el('span', {}, network.status === 'failed' ? 'Server could not start' : 'Starting…')),
      network.error ? el('p.error', {}, network.error) : null,
      network.status === 'failed'
        ? el('button', { onclick: () => api.retry() }, 'Retry')
        : null);
  }

  return el('section.panel', {},
    el('p.milestone', {}, 'Join at'),

    el('div.joinbar', {},
      el('div.joinbit', {},
        el('div.join-url', {}, network.joinUrl)),
      el('div.joinbit', {},
        el('span.label', {}, 'Code'),
        el('div.join-code', {}, session?.code ?? '—'))),

    el('div.join-actions', {},
      el('button', { onclick: copyAddress }, 'Copy address'),
      el('button', { onclick: () => api.openJoinPage() }, 'Join as participant'),
      el('span.people', {}, people(session?.participants ?? 0))));
}

async function copyAddress(event) {
  await api.copyJoinUrl();
  const button = event.currentTarget;
  button.textContent = 'Copied';
  setTimeout(() => { button.textContent = 'Copy address'; }, 1400);
}

const people = (count) => `${plural(count, 'person', 'people')} here`;

// -------------------------------------------------------------------- phase

const NEXT_LABEL = {
  setup: 'Start collecting',
  collect: 'Open voting',
  vote: 'Close voting and discuss',
};

const PHASE_NAME = {
  setup: 'Setting up',
  collect: 'Collecting',
  vote: 'Voting',
  discuss: 'Discussing',
  ended: 'Ended',
};

function phasePanel(session) {
  const next = NEXT_LABEL[session.phase];

  return el('section.panel.phase', {},
    el('div.phase-now', {},
      el('span.label', {}, 'Phase'),
      el('strong', {}, PHASE_NAME[session.phase] ?? session.phase),
      session.phase !== 'setup'
        ? el('span.faint', {}, ` · ${plural(session.cardCount, 'card')}`)
        : null),

    next ? el('button.primary', { onclick: () => api.session.advance() }, next) : null,

    session.notice === 'no_cards'
      ? el('p.warn', { role: 'alert' },
          'Voting opened with an empty board — nobody wrote anything.',
          el('button.link', { onclick: () => api.session.clearNotice() }, 'Dismiss'))
      : null);
}

// ------------------------------------------------------------ collect view

/**
 * What the room watches while people write.
 *
 * By default, counts only: this window is on a projector and card text is
 * nobody's business until voting opens. The host can choose to share the cards
 * live, which shows them here *and* to every participant — the shared screen
 * never displays something the room cannot already see.
 */
function collectBoard(session) {
  const written = session.cardCount;

  return el('section.panel', {},
    el('div.tally', {},
      el('strong.tally-number', {}, String(written)),
      el('span.tally-label', {}, written === 1 ? 'card so far' : 'cards so far')),

    el('div.collect-columns', {}, session.columns.map((column) =>
      el('div.collect-column', {},
        el('span.column-name', {}, column.title),
        el('span.column-count', {}, String(column.cardCount))))),

    sharingToggle(session),

    session.cardsVisible
      ? cardWall(session)
      : el('p.hint', {}, 'Everyone can see only their own cards. Nothing written is shown here.'));
}

function sharingToggle(session) {
  const input = el('input', {
    type: 'checkbox',
    id: 'share-cards',
    checked: session.cardsVisible,
    onchange: (event) => api.session.setCardsVisible(event.currentTarget.checked),
  });

  return el('div.toggle', {},
    input,
    el('label', { htmlFor: 'share-cards' },
      el('strong', {}, 'Show everyone’s cards'),
      el('span.toggle-hint', {},
        session.cardsVisible
          ? 'Everyone can read every card as it is written. Nobody is told who wrote what.'
          : 'Turn this on to let the room read cards as they are written.')));
}

/** The cards themselves, once the host has chosen to share them. */
function cardWall(session) {
  const byColumn = new Map(session.columns.map((column) => [column.id, []]));
  for (const card of session.cards ?? []) byColumn.get(card.columnId)?.push(card);

  return el('div.wall', {}, session.columns.map((column) =>
    el('div.wall-column', {},
      el('h3.label', {}, column.title),
      el('ul.wall-cards', {}, (byColumn.get(column.id) ?? []).map((card) =>
        el('li.wall-card', {}, card.text))))));
}

// -------------------------------------------------------------------- vote

/**
 * Voting, on the shared screen. The cards are revealed to everyone, so they
 * belong here — the totals do not, and neither does who voted for what.
 */
function voteBoard(session) {
  const byColumn = new Map(session.columns.map((column) => [column.id, []]));
  for (const card of session.cards ?? []) byColumn.get(card.columnId)?.push(card);

  const done = session.votingComplete ?? 0;
  const here = session.participants;

  return el('section.panel', {},
    el('div.tally', {},
      el('strong.tally-number', {}, `${done}/${here}`),
      el('span.tally-label', {}, 'have spent all their votes')),

    el('p.hint', {}, 'Vote counts stay hidden until you close voting.'),

    el('div.wall', {}, session.columns.map((column) =>
      el('div.wall-column', {},
        el('h3.label', {}, column.title),
        el('ul.wall-cards', {}, (byColumn.get(column.id) ?? []).map((card) =>
          el('li.wall-card', {}, card.text)))))));
}

// ----------------------------------------------------------------- discuss

const votesLabel = (votes) => plural(votes, 'vote');

// ------------------------------------------------------------------- notes

const NOTE_LIMIT = 1000;
const NOTE_SAVE_DELAY = 400;

/**
 * What the host has typed but not yet sent.
 *
 * Saving is debounced, so for a few hundred milliseconds the box holds more
 * than the session does. Without this, a state push arriving in that window
 * would repaint the box from stale state and swallow the last few characters.
 */
let noteDraft = null;
let noteSaveHandle = null;

function noteValue(card) {
  return noteDraft?.cardId === card.id ? noteDraft.text : (card.note ?? '');
}

function saveNote(cardId, text) {
  clearTimeout(noteSaveHandle);
  noteSaveHandle = setTimeout(async () => {
    const result = await api.session.setNote(cardId, text);
    // Only drop the draft once the session has actually taken it.
    if (result?.ok && noteDraft?.cardId === cardId && noteDraft.text === text) {
      noteDraft = null;
    }
  }, NOTE_SAVE_DELAY);
}

/** The box the host types into while the room talks about a card. */
function noteBox(card) {
  const box = el('textarea.note-input', {
    rows: 3,
    maxLength: NOTE_LIMIT,
    placeholder: 'What did the room say about this?',
    'aria-label': 'Notes on the card being discussed',
  });

  box.value = noteValue(card);

  box.addEventListener('input', () => {
    noteDraft = { cardId: card.id, text: box.value };
    saveNote(card.id, box.value);
  });

  // Leaving the box should not cost the last few characters typed into it.
  box.addEventListener('blur', () => {
    clearTimeout(noteSaveHandle);
    if (noteDraft?.cardId === card.id) api.session.setNote(card.id, noteDraft.text);
  });

  return el('div.notes', {},
    el('span.label', {}, 'Notes'),
    box,
    el('p.hint', {}, 'Everyone can see these, and they go into the CSV export.'));
}

/**
 * Discussion, on the shared screen.
 *
 * This is the view people read from across a room while someone talks, so the
 * card in hand is set large and everything else is kept quiet beneath it.
 */
function discussBoard(session) {
  const ranked = session.ranked ?? [];

  if (!ranked.length) {
    return el('section.panel', {},
      el('p.hint', {}, 'There is nothing to discuss — no cards were written.'));
  }

  const index = Math.min(session.discussIndex ?? 0, ranked.length - 1);
  const current = ranked[index];

  return el('section.panel', {},
    el('div.discuss-bar', {},
      el('span.label', {}, `Card ${index + 1} of ${ranked.length}`),
      el('div.discuss-nav', {},
        el('button', { onclick: () => api.session.discussPrev(), disabled: index === 0 }, 'Previous'),
        el('button.primary', {
          onclick: () => api.session.discussNext(),
          disabled: index === ranked.length - 1,
        }, 'Next'))),

    el('div.current-card', {},
      el('div.current-meta', {},
        el('span.current-column', {}, current.column),
        el('span.current-score', {}, votesLabel(current.votes))),
      el('p.current-text', {}, current.text)),

    noteBox(current),

    // An overview of what is coming, not a control: the host moves with
    // Previous and Next. The list arrives already grouped, so a heading starts
    // wherever the column changes.
    el('div.upcoming', {}, ranked.flatMap((entry, position) => {
      const opensColumn = position === 0 || ranked[position - 1].columnId !== entry.columnId;

      return [
        opensColumn ? el('h3.upcoming-column', {}, entry.column) : null,
        el(`div.upcoming-card${position === index ? '.current' : ''}`, {},
          el('span.rank', {}, String(position + 1)),
          el('span.upcoming-text', {}, entry.text),
          // A quiet mark, so the host can see at a glance which cards have
          // already been written up.
          el('span.upcoming-noted', { title: entry.note ? 'Has notes' : '' },
            entry.note ? '●' : ''),
          el('span.upcoming-score', {}, String(entry.votes))),
      ];
    })),

    el('p.hint', {}, 'Use the arrow keys to step through.'));
}

// ----------------------------------------------------------- column editing

function columnEditor(session) {
  const rows = session.columns.map((column, index) => columnRow(column, index, session.columns.length));

  return el('section.panel', {},
    el('h2.label', {}, 'Columns'),
    el('p.hint', {}, 'Rename, reorder or remove these before you start. They are fixed once collecting begins.'),
    el('ul.columns', {}, rows),
    el('form.add-column', { onsubmit: addColumn },
      el('input', { name: 'title', placeholder: 'Add a column', maxLength: 60, 'aria-label': 'New column title' }),
      el('button', { type: 'submit' }, 'Add')));
}

function columnRow(column, index, total) {
  if (editing === column.id) {
    return el('li.column.editing', {},
      el('form.rename', { onsubmit: (event) => commitRename(event, column.id) },
        el('input', {
          name: 'title',
          value: column.title,
          maxLength: 60,
          'aria-label': `Rename ${column.title}`,
          onblur: (event) => commitRename(event, column.id),
          onkeydown(event) {
            if (event.key === 'Escape') {
              editing = null;
              render(state);
            }
          },
          ref: true,
        }),
        el('button', { type: 'submit' }, 'Save')));
  }

  return el('li.column', {},
    el('button.column-title', {
      onclick() { editing = column.id; render(state); },
      title: 'Rename',
    }, column.title),

    el('div.column-actions', {},
      el('button', { onclick: () => api.session.moveColumn(column.id, index - 1), disabled: index === 0, 'aria-label': 'Move left' }, '←'),
      el('button', { onclick: () => api.session.moveColumn(column.id, index + 1), disabled: index === total - 1, 'aria-label': 'Move right' }, '→'),
      el('button', { onclick: () => api.session.removeColumn(column.id), disabled: total <= 1, 'aria-label': 'Remove' }, '×')));
}

async function commitRename(event, id) {
  event.preventDefault?.();

  const input = event.currentTarget.tagName === 'INPUT'
    ? event.currentTarget
    : event.currentTarget.querySelector('input');

  const title = input.value.trim();
  editing = null;

  if (title) await api.session.renameColumn(id, title);
  else render(state);
}

async function addColumn(event) {
  event.preventDefault();
  const input = event.currentTarget.querySelector('input');
  const title = input.value.trim();
  if (!title) return;

  const result = await api.session.addColumn(title);
  if (result.ok) input.value = '';
}

// ------------------------------------------------------------------- timer

/**
 * The countdown ticks locally between snapshots.
 *
 * The server sends an absolute `endsAt`, not a remaining figure, so the display
 * stays honest even if a snapshot is late or two arrive at once.
 */
let countdownHandle = null;

function restartCountdown() {
  clearInterval(countdownHandle);
  countdownHandle = null;

  const label = root.querySelector('.countdown-value');
  const timer = state?.session?.timer;
  if (!label || !timer) return;

  const tick = () => {
    label.textContent = formatDuration(timer.endsAt - Date.now());
  };

  tick();
  countdownHandle = setInterval(tick, 250);
}

const TIMER_CHOICES = [3, 5, 10, 15];

function timerControls(session) {
  if (session.phase !== 'collect' && session.phase !== 'vote') return null;

  if (session.timer) {
    return el('div.timer', {},
      el('span.label', {}, session.timer.expired ? 'Time is up' : 'Time left'),
      el(`span.countdown-value${session.timer.expired ? '.expired' : ''}`, {}, '—'),
      el('button', { onclick: () => api.session.clearTimer() }, 'Stop timer'));
  }

  return el('div.timer', {},
    el('span.label', {}, 'Timer'),
    el('div.timer-choices', {}, TIMER_CHOICES.map((minutes) =>
      el('button', {
        onclick: () => api.session.startTimer(minutes * 60_000),
      }, `${minutes} min`))));
}

// ---------------------------------------------------------------- session

function sessionControls(state) {
  const session = state.session;
  if (session.phase === 'ended') {
    return el('section.panel.controls', {},
      el('p.hint', {}, 'This retro has ended and everything in it has been deleted.'),
      el('button', { onclick: () => api.session.reset() }, 'Start a new retro'));
  }

  return el('section.panel.controls', {},
    timerControls(session),

    el('div.control-row', {},
      el('button', {
        onclick: onExport,
        disabled: !state.canExport,
        title: state.canExport ? '' : 'Available once voting has opened',
      }, 'Export CSV'),

      el('button.danger', { onclick: () => api.session.end() }, 'End session')));
}

async function onExport(event) {
  const button = event.currentTarget;
  const was = button.textContent;

  button.disabled = true;
  button.textContent = 'Saving…';

  const result = await api.session.exportCsv();

  button.disabled = false;
  button.textContent = result.ok ? 'Saved' : was;

  if (result.ok) setTimeout(() => { button.textContent = was; }, 1600);
}

// ----------------------------------------------------------------- settings

function networkSettings(network) {
  const options = network.interfaces.map((iface) =>
    el('option', { value: iface.address, selected: iface.address === network.address },
      `${iface.name} — ${iface.address}${iface.kind === 'lan' ? '' : ` (${iface.kind})`}`));

  if (!options.length) options.push(el('option', { value: '127.0.0.1' }, 'No network detected'));

  const port = el('input', { type: 'number', min: '1024', max: '65535', value: network.port ?? '', id: 'port' });
  const address = el('select', { id: 'address' }, options);

  return el('details.settings', {},
    el('summary', {}, 'Network'),
    el('div.settings-body', {},
      el('div.field', {}, el('label.label', { htmlFor: 'port' }, 'Port'), port),
      el('div.field', {}, el('label.label', { htmlFor: 'address' }, 'Address'), address),
      el('button', {
        onclick: () => api.applyNetwork({ port: Number(port.value), address: address.value }),
      }, 'Apply')));
}

// -------------------------------------------------------------------- boot

// Stepping through the cards while talking should not mean hunting for a
// button, so the arrow keys work too — but only when the host is not typing
// into something.
document.addEventListener('keydown', (event) => {
  if (state?.session?.phase !== 'discuss') return;
  if (event.metaKey || event.ctrlKey || event.altKey) return;

  const tag = event.target?.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;

  if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
    event.preventDefault();
    api.session.discussNext();
  }

  if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
    event.preventDefault();
    api.session.discussPrev();
  }
});

api.onState(render);
api.getState().then(render);
