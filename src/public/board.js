// The board, in Collect and in Vote.
//
// It owns its DOM and updates in place. A snapshot arrives every time anyone in
// the room writes or votes, and rebuilding would take the composer — and
// whatever was half-typed in it — with it.
//
// What a participant may see is decided by the server; this file only draws it.
// During Collect other people's cards are not in the snapshot at all unless the
// host has turned sharing on, so there is nothing here to leak.

import { el, reconcile, replaceChildren } from '/shared/dom.js';
import { formatDuration } from '/shared/format.js';

const ERROR_TEXT = {
  too_long: 'That is longer than the limit.',
  empty: 'Write something first.',
  not_yours: 'That card is not yours.',
  unknown_card: 'That card has gone.',
  has_votes: 'Someone has voted on that card, so it has to stay.',
  wrong_phase: 'Too late — the retro has moved on.',
  locked: 'Cards are locked now that voting has opened.',
  no_votes_left: 'You have spent all your votes. Take one back to move it.',
};

const HEADINGS = {
  collect: {
    title: 'Collect',
    lede: 'Write what you want to talk about.',
  },
  vote: {
    title: 'Vote',
    lede: 'Everything the room wrote, shuffled. Vote for what matters most — take a vote back to move it somewhere else.',
  },
};

export function createBoard({
  onAdd, onEdit, onDelete, onVote,
  maxLength = 280,
  // The server's clock, corrected for this device's. A countdown shown against
  // a laptop with a wrong clock would disagree with the rest of the room.
  serverNow = () => Date.now(),
}) {
  const columnsNode = el('div.board');
  const errorNode = el('p.board-error', { role: 'alert', hidden: true });

  const title = el('h1');
  const lede = el('p.lede');
  const budget = el('p.budget', { hidden: true });

  // The countdown ticks locally between snapshots, against the absolute
  // endsAt the server sent, corrected for this device's clock.
  const timerValue = el('span.timer-value');
  const timerLine = el('p.timer-line', { hidden: true }, timerValue, el('span.timer-label'));

  const node = el('section.screen.board-screen', {},
    el('header.board-head', {}, title, lede, budget, timerLine),
    errorNode,
    columnsNode);

  let countdown = null;

  /** Card currently open for editing, so a snapshot cannot yank it away. */
  let editingId = null;
  let snapshot = null;

  const phase = () => snapshot?.phase ?? 'collect';

  function showError(code) {
    errorNode.hidden = false;
    errorNode.textContent = ERROR_TEXT[code] ?? 'That did not work.';
    clearTimeout(showError.timer);
    showError.timer = setTimeout(() => { errorNode.hidden = true; }, 4000);
  }

  // ------------------------------------------------------------- composer

  function buildComposer(columnId) {
    const input = el('textarea.composer-input', {
      rows: 2,
      placeholder: 'Add a card',
      'aria-label': 'Add a card to this column',
    });

    const counter = el('span.counter');
    const submit = el('button.composer-add', { type: 'submit', disabled: true }, 'Add');

    const refresh = () => {
      const length = input.value.trim().length;
      const left = maxLength - input.value.length;

      counter.textContent = left <= 40 ? String(left) : '';
      counter.classList.toggle('over', left < 0);
      submit.disabled = length === 0 || left < 0;
    };

    input.addEventListener('input', refresh);

    input.addEventListener('keydown', (event) => {
      // Cards are a sentence, not an essay: Enter sends, Shift+Enter breaks.
      if (event.key === 'Enter' && !event.shiftKey) {
        event.preventDefault();
        form.requestSubmit();
      }
    });

    const form = el('form.composer', {
      onsubmit(event) {
        event.preventDefault();
        const text = input.value.trim();
        if (!text) return;

        onAdd(columnId, text);
        input.value = '';
        refresh();
        input.focus();
      },
    }, input, el('div.composer-foot', {}, counter, submit));

    return form;
  }

  // ---------------------------------------------------------------- cards

  /**
   * How a card is drawn depends on the phase and on whose it is. Recorded on
   * the node so that a phase change rebuilds its contents rather than leaving
   * Collect's buttons on a Vote card.
   */
  const shapeOf = (card) => `${phase()}:${card.mine ? 'mine' : 'theirs'}`;

  function cardBody(card) {
    if (phase() === 'vote') return voteBody(card);
    return card.mine ? ownCollectBody(card) : readOnlyBody(card);
  }

  function ownCollectBody(card) {
    return [
      el('p.card-text', {}, card.text),
      el('div.card-actions', {},
        el('button.card-action', { type: 'button', onclick: () => startEdit(card.id) }, 'Edit'),
        el('button.card-action', { type: 'button', onclick: () => onDelete(card.id) }, 'Delete')),
    ];
  }

  /** Someone else's card while the host is sharing them live. */
  function readOnlyBody(card) {
    return [el('p.card-text', {}, card.text)];
  }

  /**
   * The vote this person currently holds on a card, read from the live
   * snapshot rather than captured.
   *
   * A handler that closed over `card` would go stale the moment the vote
   * changed — refreshVote only repaints the buttons, it does not rebuild them —
   * and clicking a cast vote would re-send it instead of taking it back.
   */
  const currentVote = (cardId) =>
    snapshot?.cards.find((entry) => entry.id === cardId)?.yourVote ?? 0;

  function voteBody(card) {
    const { id } = card;

    // One button: pressing it supports the card, pressing it again takes that
    // support back. There is no way to vote against anything.
    const up = el('button.vote.up', {
      type: 'button',
      'aria-label': card.yourVote === 1 ? 'Take your vote back' : 'Vote for this',
      onclick: () => onVote(id, currentVote(id) === 1 ? 0 : 1),
    }, 'Vote');

    up.classList.toggle('cast', card.yourVote === 1);

    return [
      el('p.card-text', {}, card.text),
      el('div.card-actions', {},
        up,
        // Your own card can still be withdrawn, but only while nobody has
        // spent a vote on it.
        card.mine && card.canDelete
          ? el('button.card-action', { type: 'button', onclick: () => onDelete(card.id) }, 'Delete')
          : null),
    ];
  }

  function buildCard(card) {
    const node = el(`li.card${card.mine ? '.mine' : ''}`);
    node.dataset.shape = shapeOf(card);
    replaceChildren(node, cardBody(card));
    return node;
  }

  function updateCard(node, card) {
    // Leave an open editor alone; the person is using it.
    if (editingId === card.id) return;

    const shape = shapeOf(card);
    const stale = node.dataset.shape !== shape;

    // An editor that has just been closed still holds a textarea, so it needs
    // rebuilding even when the shape is unchanged.
    if (stale || node.dataset.editing === 'true') {
      node.dataset.shape = shape;
      node.dataset.editing = 'false';
      node.classList.toggle('mine', Boolean(card.mine));
      replaceChildren(node, cardBody(card));
      return;
    }

    const text = node.querySelector('.card-text');
    if (text && text.textContent !== card.text) text.textContent = card.text;

    if (phase() === 'vote') refreshVote(node, card);
  }

  function refreshVote(node, card) {
    const up = node.querySelector('.up');
    if (!up) return;

    const cast = card.yourVote === 1;
    up.classList.toggle('cast', cast);
    up.setAttribute('aria-label', cast ? 'Take your vote back' : 'Vote for this');

    // The delete affordance comes and goes as people vote on your card.
    const hasDelete = Boolean(node.querySelector('.card-action'));
    if (Boolean(card.mine && card.canDelete) !== hasDelete) {
      replaceChildren(node, cardBody(card));
    }
  }

  function startEdit(cardId) {
    editingId = cardId;
    paint();

    const node = columnsNode.querySelector(`[data-key="${cardId}"]`);
    const card = snapshot?.cards.find((entry) => entry.id === cardId);
    if (node && card) openEditor(node, card);
  }

  function openEditor(node, card) {
    node.dataset.editing = 'true';

    const input = el('textarea.card-edit', { rows: 3, 'aria-label': 'Edit your card' });
    input.value = card.text;

    const finish = (save) => {
      const text = input.value.trim();

      // Only `editingId` is cleared here. The node keeps `editing="true"` so
      // that the next paint knows it still holds an editor and puts the normal
      // card back — otherwise the textarea stays on screen for good.
      editingId = null;

      if (save && text && text !== card.text) onEdit(card.id, text);
      paint();
    };

    input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' && !event.shiftKey) {
        event.preventDefault();
        finish(true);
      }
      if (event.key === 'Escape') finish(false);
    });

    replaceChildren(node,
      input,
      el('div.card-actions', {},
        el('button.card-action', { type: 'button', onclick: () => finish(true) }, 'Save'),
        el('button.card-action', { type: 'button', onclick: () => finish(false) }, 'Cancel')));

    input.focus();
    input.setSelectionRange(input.value.length, input.value.length);
  }

  // -------------------------------------------------------------- columns

  function buildColumn(column) {
    // The composer sits directly under the heading, above the cards. Below
    // them it drifted further down the page with every card written, so people
    // had to scroll back to the bottom of a column to add a second thought.
    return el('section.column', {},
      el('h2.column-head', {},
        el('span.column-name'),
        el('span.column-count')),
      buildComposer(column.id),
      el('ul.cards'));
  }

  function updateColumn(node, column) {
    const cards = (snapshot?.cards ?? []).filter((card) => card.columnId === column.id);

    node.querySelector('.column-name').textContent = column.title;

    // The count is every card in the column, including any this person cannot
    // read — it is what shows the room is working during a private Collect.
    node.querySelector('.column-count').textContent = column.cardCount || '';

    reconcile(node.querySelector('.cards'), cards, {
      key: (card) => card.id,
      create: buildCard,
      update: updateCard,
    });

    const composer = node.querySelector('.composer');
    if (composer) composer.hidden = !snapshot?.you?.canAdd;
  }

  /** Redraws the countdown once, and keeps it ticking between snapshots. */
  function paintTimer() {
    clearInterval(countdown);
    countdown = null;

    const timer = snapshot?.timer;
    timerLine.hidden = !timer;
    if (!timer) return;

    const label = timerLine.querySelector('.timer-label');

    const tick = () => {
      const left = timer.endsAt - serverNow();
      const done = timer.expired || left <= 0;

      timerValue.textContent = formatDuration(left);
      label.textContent = done ? 'time is up' : 'left';
      timerLine.classList.toggle('expired', done);

      if (done) {
        clearInterval(countdown);
        countdown = null;
      }
    };

    tick();
    countdown = setInterval(tick, 250);
  }

  function paint() {
    const heading = HEADINGS[phase()] ?? HEADINGS.collect;
    title.textContent = heading.title;

    lede.textContent = phase() === 'collect' && !snapshot?.cardsVisible
      ? `${heading.lede} Only you can see yours until voting opens.`
      : heading.lede;

    const left = snapshot?.you?.votesRemaining;
    budget.hidden = phase() !== 'vote';
    if (phase() === 'vote') {
      budget.textContent = left === 1 ? '1 vote left' : `${left} votes left`;
      budget.classList.toggle('spent', left === 0);
    }

    reconcile(columnsNode, snapshot?.columns ?? [], {
      key: (column) => column.id,
      create: buildColumn,
      update: updateColumn,
    });

    paintTimer();
  }

  return {
    node,

    update(next) {
      snapshot = next;
      paint();
    },

    showError,
  };
}
