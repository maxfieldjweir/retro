// Participant screens. Each returns a detached DOM node; app.js decides which
// one is on screen.
//
// Milestone (c) covers joining, onboarding and waiting. The board arrives in (d).

import { el } from '/shared/dom.js';
import { REJECT_TEXT } from '/shared/protocol.js';

/**
 * Code entry. Four boxes that behave like one field.
 *
 * Built once and updated in place: re-rendering on every connection-status
 * change would clear digits out from under someone mid-code.
 */
export function joinScreen({ onSubmit }) {
  const inputs = [];

  const digits = el('div.code', {},
    [0, 1, 2, 3].map((index) => {
      // No maxLength: it would silently drop the extra characters of a pasted
      // or autofilled code before the input handler could spread them out.
      const input = el('input.digit', {
        type: 'text',
        inputMode: 'numeric',
        autocomplete: index === 0 ? 'one-time-code' : 'off',
        'aria-label': `Digit ${index + 1} of the join code`,
        // Selecting on focus means typing into a filled box replaces the digit
        // instead of appending to it, so the input handler only ever sees the
        // one new character during ordinary typing.
        onfocus: (event) => event.currentTarget.select(),
      });

      input.addEventListener('input', () => {
        // More than one character can arrive at once — phone autofill of an
        // SMS-style code, or a fast paste — so spill the rest along the row
        // rather than letting maxLength silently swallow it.
        const digits = input.value.replace(/\D/g, '');
        fill(index, digits);
      });

      input.addEventListener('keydown', (event) => {
        if (event.key === 'Backspace' && !input.value && index > 0) {
          inputs[index - 1].focus();
          inputs[index - 1].value = '';
          event.preventDefault();
        }
        if (event.key === 'ArrowLeft' && index > 0) inputs[index - 1].focus();
        if (event.key === 'ArrowRight' && index < 3) inputs[index + 1].focus();
      });

      // Pasting the whole code into any box should just work.
      input.addEventListener('paste', (event) => {
        const text = (event.clipboardData?.getData('text') ?? '').replace(/\D/g, '');
        if (!text) return;
        event.preventDefault();
        fill(0, text);
      });

      inputs.push(input);
      return input;
    }));

  /** Writes `digits` one per box from `from` onward, then focuses and submits. */
  function fill(from, digits) {
    for (let i = from; i < inputs.length; i += 1) {
      inputs[i].value = digits[i - from] ?? inputs[i].value;
    }

    const firstEmpty = inputs.findIndex((box) => !box.value);
    inputs[firstEmpty === -1 ? inputs.length - 1 : firstEmpty].focus();

    submit();
  }

  function submit() {
    const code = inputs.map((box) => box.value).join('');
    if (code.length === 4) onSubmit(code);
  }

  const reason = el('span');
  const countdown = el('span.countdown');
  const message = el('p.rejection', { role: 'alert', hidden: true }, reason, countdown);

  const screen = el('section.screen.join', {},
    el('h1', {}, 'Join the retro'),
    el('p.lede', {}, 'Enter the four-digit code from the shared screen.'),
    digits,
    message,
    el('p.footnote', {}, 'No name, no sign-in. Nothing you write is linked to you.'));

  let shownRejection = null;
  let timer = null;

  const clearBoxes = () => {
    for (const box of inputs) box.value = '';
  };

  screen.update = ({ rejection, busy, retryUntil }) => {
    const locked = busy || retryUntil > Date.now();
    for (const box of inputs) box.disabled = locked;

    // A new refusal wipes the boxes so the next attempt starts clean.
    if (rejection !== shownRejection) {
      shownRejection = rejection;
      if (rejection) {
        clearBoxes();
        message.hidden = false;
        reason.textContent = REJECT_TEXT[rejection.reason] ?? 'That did not work.';
      } else {
        message.hidden = true;
      }
    }

    clearInterval(timer);
    timer = null;
    countdown.textContent = '';

    if (retryUntil > Date.now()) {
      const tick = () => {
        const left = Math.ceil((retryUntil - Date.now()) / 1000);
        if (left <= 0) {
          countdown.textContent = '';
          clearInterval(timer);
          return;
        }
        countdown.textContent = ` Try again in ${left}s.`;
      };
      timer = setInterval(tick, 250);
      tick();
    }

    if (!locked && !inputs.some((box) => box.value)) inputs[0].focus();
  };

  return screen;
}

/** Onboarding. Shown once per session, before anything else. */
export function splashScreen({ onDismiss, votesPerParticipant }) {
  const step = (name, text) =>
    el('li.step', {}, el('span.step-name', {}, name), el('span.step-text', {}, text));

  return el('section.screen.splash', {},
    el('h1', {}, 'How this works'),

    el('p.lede', {},
      'A retro is a short, honest look back at how the last stretch went — ',
      'what to keep, what to change.'),

    el('ol.steps', {},
      step('Collect', 'Everyone writes at the same time. By default only you can see your own cards.'),
      step('Vote', `All the cards appear at once, shuffled. You get ${votesPerParticipant} votes to give to the ones that matter.`),
      step('Discuss', 'Every card, column by column, the best supported first.')),

    el('h2.splash-heading', {}, 'It is anonymous'),
    el('p', {},
      'Nobody sees who wrote what — not the other people in the room, and not ',
      'the person running it. Say the thing you would otherwise not say.'),

    el('h2.splash-heading', {}, 'About voting'),
    el('p', {},
      'Votes are support only — there is no way to vote something down. One ',
      'vote per card, so you cannot pile them all onto a favourite. Take a vote ',
      'back and it is yours to use somewhere else. Counts stay hidden until ',
      'voting closes, so nobody follows the crowd.'),

    el('button.primary', { onclick: onDismiss }, 'Got it'));
}

/** Between joining and the host starting. */
export function waitingScreen({ participants }) {
  return el('section.screen.waiting', {},
    el('h1', {}, 'You are in'),
    el('p.lede', {}, 'Waiting for the retro to start.'),
    el('p.count', {}, peopleHere(participants)),
    el('p.footnote', {}, 'Keep this tab open.'));
}

/** Placeholder until milestone (d) builds the board. */
export function boardPlaceholder({ phase, participants }) {
  return el('section.screen.waiting', {},
    el('h1', {}, phase === 'collect' ? 'Collecting' : phase),
    el('p.lede', {}, 'The board arrives in the next milestone.'),
    el('p.count', {}, peopleHere(participants)));
}

/** When the retro is over, or this browser cannot take part. */
export function endedScreen({ reason }) {
  return el('section.screen.waiting', {},
    el('h1', {}, reason === 'closed' ? 'This retro has moved on' : 'That is the end'),
    el('p.lede', {},
      reason === 'closed'
        ? 'Voting has closed, so it is no longer taking new people.'
        : 'The session has finished and everything in it has been deleted.'));
}

const peopleHere = (count) =>
  count === 1 ? '1 person here' : `${count} people here`;

const STATUS_TEXT = {
  connecting: 'Connecting…',
  reconnecting: 'Reconnecting…',
  offline: 'Lost connection — trying again',
  online: '',
};

/** One node, updated in place, so it never disturbs what is above it. */
export function statusBar() {
  return el('div.status-bar', { role: 'status', hidden: true });
}

export function updateStatus(node, status) {
  const text = STATUS_TEXT[status] ?? '';
  node.hidden = !text;
  node.textContent = text;
}
