// The whole retro, as a pure state machine.
//
// No I/O, no clock, no randomness of its own: now() and random() are injected,
// which is what makes phases, shuffles and timers testable — and what would let
// this module run unchanged on a cloud server later.
//
// Commands return { ok: true, ... } or { ok: false, error }. They do not throw
// for ordinary rejections; a participant sending a stale card id is routine.

import {
  DEFAULT_COLUMNS,
  MAX_CARD_LENGTH,
  MAX_COLUMN_TITLE,
  MAX_NOTE_LENGTH,
  MAX_COLUMNS,
  MAX_PARTICIPANTS,
  VOTES_PER_PARTICIPANT,
} from './constants.js';
import { generateCode } from './codes.js';
import { uniqueId } from './ids.js';
import { rankCards, shuffle } from './ranking.js';

const PHASE_ORDER = ['setup', 'collect', 'vote', 'discuss', 'ended'];

// Joining is open until cards are revealed for discussion; arriving late still
// earns a full vote budget.
const JOINABLE = new Set(['setup', 'collect', 'vote']);

// Collecting deliberately stays open through Vote.
const CAN_ADD = new Set(['collect', 'vote']);

const fail = (error, extra) => ({ ok: false, error, ...extra });
const done = (extra) => ({ ok: true, ...extra });

export class Session {
  constructor({ now, random, columns = DEFAULT_COLUMNS, code, limits } = {}) {
    if (typeof now !== 'function') throw new Error('Session requires now() to be injected');
    if (typeof random !== 'function') throw new Error('Session requires random() to be injected');

    this.now = now;
    this.random = random;

    this.limits = {
      maxParticipants: MAX_PARTICIPANTS,
      votesPerParticipant: VOTES_PER_PARTICIPANT,
      maxCardLength: MAX_CARD_LENGTH,
      maxColumns: MAX_COLUMNS,
      ...limits,
    };

    this.id = uniqueId(random, () => false, 12);
    this.code = code ?? generateCode(random);
    this.createdAt = now();

    this.phase = 'setup';
    this.columns = [];
    this.cards = [];

    /**
     * Who has voted for what.
     *
     * A Set rather than a Map of values: votes are support only, so there is
     * no value to store, and a card cannot be voted down or voted for twice.
     *
     * @type {Map<string, Set<string>>} token -> the cards they support
     */
    this.votes = new Map();
    /** @type {Map<string, {joinedAt: number, connected: boolean, lastSeenAt: number}>} */
    this.participants = new Map();
    /** Card order per column, fixed once at reveal so it survives reconnects. */
    this.revealOrder = new Map();

    this.revealTotals = false;
    this.discussIndex = 0;
    this.timer = null;

    // Host-controlled: during Collect, may everyone read everyone's cards?
    // Off by default, because writing in private is what makes people honest.
    // Turning it on is a deliberate choice the host makes for the room.
    this.cardsVisible = false;

    this.seq = 0;

    for (const title of columns) this.pushColumn(title);
  }

  // ---------------------------------------------------------------- columns

  /** @private */
  pushColumn(title) {
    const clean = String(title ?? '').trim().slice(0, MAX_COLUMN_TITLE);
    if (!clean) return null;

    const column = { id: uniqueId(this.random, (id) => this.columnById(id)), title: clean };
    this.columns.push(column);
    return column;
  }

  columnById(id) {
    return this.columns.find((column) => column.id === id) ?? null;
  }

  addColumn(title) {
    if (this.phase !== 'setup') return fail('columns_locked');
    if (this.columns.length >= this.limits.maxColumns) return fail('too_many_columns');

    const column = this.pushColumn(title);
    return column ? done({ column }) : fail('empty_title');
  }

  renameColumn(id, title) {
    if (this.phase !== 'setup') return fail('columns_locked');

    const column = this.columnById(id);
    if (!column) return fail('unknown_column');

    const clean = String(title ?? '').trim().slice(0, MAX_COLUMN_TITLE);
    if (!clean) return fail('empty_title');

    column.title = clean;
    return done({ column });
  }

  removeColumn(id) {
    if (this.phase !== 'setup') return fail('columns_locked');
    if (this.columns.length <= 1) return fail('last_column');

    const index = this.columns.findIndex((column) => column.id === id);
    if (index === -1) return fail('unknown_column');

    this.columns.splice(index, 1);
    this.cards = this.cards.filter((card) => card.columnId !== id);
    return done();
  }

  moveColumn(id, toIndex) {
    if (this.phase !== 'setup') return fail('columns_locked');

    const from = this.columns.findIndex((column) => column.id === id);
    if (from === -1) return fail('unknown_column');

    const to = Math.max(0, Math.min(this.columns.length - 1, Math.trunc(toIndex)));
    const [column] = this.columns.splice(from, 1);
    this.columns.splice(to, 0, column);
    return done({ index: to });
  }

  // ----------------------------------------------------------- participants

  join(token) {
    if (!token || typeof token !== 'string') return fail('bad_token');

    // Checked before the phase gate on purpose. Someone already in the room may
    // always come back: a slept laptop or a reloaded tab during Discuss must
    // not throw them out of their own retro. A reconnect also never consumes a
    // second slot, even at the cap.
    const existing = this.participants.get(token);
    if (existing) {
      existing.connected = true;
      existing.lastSeenAt = this.now();
      return done({ rejoined: true });
    }

    // Only newcomers are turned away once the cards are up for discussion.
    if (!JOINABLE.has(this.phase)) return fail('closed');
    if (this.participants.size >= this.limits.maxParticipants) return fail('full');

    this.participants.set(token, { joinedAt: this.now(), connected: true, lastSeenAt: this.now() });
    return done({ rejoined: false });
  }

  disconnect(token) {
    const participant = this.participants.get(token);
    if (!participant) return fail('unknown_participant');

    participant.connected = false;
    participant.lastSeenAt = this.now();
    return done();
  }

  /** What the host counter shows: people in the room now, not ever. */
  connectedCount() {
    let count = 0;
    for (const participant of this.participants.values()) if (participant.connected) count += 1;
    return count;
  }

  // ------------------------------------------------------------------ cards

  cardById(id) {
    return this.cards.find((card) => card.id === id) ?? null;
  }

  addCard(token, columnId, text) {
    if (!this.participants.has(token)) return fail('not_joined');
    if (!CAN_ADD.has(this.phase)) return fail('wrong_phase');
    if (!this.columnById(columnId)) return fail('unknown_column');

    const clean = String(text ?? '').trim();
    if (!clean) return fail('empty');
    if (clean.length > this.limits.maxCardLength) return fail('too_long');

    this.seq += 1;
    const card = {
      id: uniqueId(this.random, (id) => this.cardById(id)),
      columnId,
      authorToken: token,
      text: clean,
      // What the host wrote down while the room talked about this card.
      // Host-authored, so it says nothing about who wrote the card.
      note: '',
      createdAt: this.now(),
      seq: this.seq,
    };

    this.cards.push(card);

    // Added during Vote: splice in at a random index rather than appending, so
    // a late card is indistinguishable from one written during Collect.
    const order = this.revealOrder.get(columnId);
    if (order) {
      const at = Math.min(order.length, Math.floor(this.random() * (order.length + 1)));
      order.splice(at, 0, card.id);
    }

    return done({ card });
  }

  editCard(token, cardId, text) {
    const card = this.cardById(cardId);
    if (!card) return fail('unknown_card');
    if (card.authorToken !== token) return fail('not_yours');
    // Once revealed, the text everyone is voting on is fixed.
    if (this.phase !== 'collect') return fail('locked');

    const clean = String(text ?? '').trim();
    if (!clean) return fail('empty');
    if (clean.length > this.limits.maxCardLength) return fail('too_long');

    card.text = clean;
    return done({ card });
  }

  deleteCard(token, cardId) {
    const card = this.cardById(cardId);
    if (!card) return fail('unknown_card');
    if (card.authorToken !== token) return fail('not_yours');
    if (!CAN_ADD.has(this.phase)) return fail('wrong_phase');
    // Pulling a card out from under people who have already spent votes on it
    // would silently refund them mid-round.
    if (this.tally(cardId) > 0) return fail('has_votes');

    this.cards = this.cards.filter((entry) => entry.id !== cardId);

    const order = this.revealOrder.get(card.columnId);
    if (order) {
      const at = order.indexOf(cardId);
      if (at !== -1) order.splice(at, 1);
    }

    return done();
  }

  // ------------------------------------------------------------------ votes

  votesUsed(token) {
    return this.votes.get(token)?.size ?? 0;
  }

  votesRemaining(token) {
    return this.limits.votesPerParticipant - this.votesUsed(token);
  }

  /** 1 if this person supports the card, 0 if not. */
  voteOf(token, cardId) {
    return this.votes.get(token)?.has(cardId) ? 1 : 0;
  }

  /** value: 1 to support the card, 0 to take that support back and refund it. */
  setVote(token, cardId, value) {
    if (!this.participants.has(token)) return fail('not_joined');
    if (this.phase !== 'vote') return fail('wrong_phase');
    if (value !== 1 && value !== 0) return fail('bad_value');
    if (!this.cardById(cardId)) return fail('unknown_card');

    let cast = this.votes.get(token);
    if (!cast) {
      cast = new Set();
      this.votes.set(token, cast);
    }

    if (value === 0) {
      cast.delete(cardId);
      return done({ remaining: this.votesRemaining(token) });
    }

    // Already supporting it: a no-op, not a second vote on the same card.
    if (cast.has(cardId)) return done({ remaining: this.votesRemaining(token) });

    if (this.votesRemaining(token) <= 0) return fail('no_votes_left', { remaining: 0 });

    cast.add(cardId);
    return done({ remaining: this.votesRemaining(token) });
  }

  /** How many people support a card. This is its whole score. */
  tally(cardId) {
    let votes = 0;
    for (const cast of this.votes.values()) if (cast.has(cardId)) votes += 1;
    return votes;
  }

  /** Every card, best supported first. Used by the CSV export. */
  ranked() {
    return rankCards(this.cards, (cardId) => this.tally(cardId));
  }

  /**
   * The cards to talk through, in the order they are talked through: column by
   * column in the order the host arranged them, best supported first within
   * each.
   *
   * Every card is discussed. Votes rank them; they do not filter them.
   *
   * This is what `discussIndex` indexes into.
   */
  discussable() {
    return this.columns.flatMap((column) => {
      const cards = this.cards.filter((card) => card.columnId === column.id);
      return rankCards(cards, (cardId) => this.tally(cardId));
    });
  }


  // ----------------------------------------------------------------- phases

  /** @private */
  revealCards() {
    for (const column of this.columns) {
      const ids = this.cards.filter((card) => card.columnId === column.id).map((card) => card.id);
      // Shuffled once and kept, so the order survives reconnects and re-renders.
      this.revealOrder.set(column.id, shuffle(ids, this.random));
    }
  }

  /**
   * Show or hide everyone's cards during Collect. A host command: there is no
   * participant message that reaches it.
   *
   * Once cards are revealed for voting this has no further effect — from Vote
   * onwards everyone sees everything by definition.
   */
  setCardsVisible(visible) {
    this.cardsVisible = Boolean(visible);
    return done({ cardsVisible: this.cardsVisible });
  }

  /**
   * Record what the room said about a card.
   *
   * A host command — there is no participant message that reaches it — and
   * only during Discuss, which is the only time there is anything to record.
   */
  setNote(cardId, text) {
    if (this.phase !== 'discuss') return fail('wrong_phase');

    const card = this.cardById(cardId);
    if (!card) return fail('unknown_card');

    // Not trimmed at the end while typing: the host may be mid-sentence. Only
    // the length is enforced.
    const clean = String(text ?? '');
    if (clean.length > MAX_NOTE_LENGTH) return fail('too_long');

    card.note = clean;
    return done({ cardId, note: card.note });
  }

  /** Phases move forward only, one step at a time, with no confirmation. */
  advance() {
    const next = PHASE_ORDER[PHASE_ORDER.indexOf(this.phase) + 1];
    if (!next || next === 'ended') return fail('cannot_advance');

    this.phase = next;
    this.timer = null; // a timer belongs to the phase that started it

    const result = done({ phase: next });

    if (next === 'vote') {
      this.revealCards();
      // Not an error: the host may well be demonstrating an empty board.
      if (this.cards.length === 0) result.warning = 'no_cards';
    }

    if (next === 'discuss') {
      this.revealTotals = true;
      this.discussIndex = 0;
    }

    return result;
  }

  /** Ends the retro and drops everything that was said in it. */
  end() {
    this.phase = 'ended';
    this.cards = [];
    this.votes.clear();
    this.participants.clear();
    this.revealOrder.clear();
    this.timer = null;
    return done({ phase: 'ended' });
  }

  // --------------------------------------------------------------- discuss

  discussStep(delta) {
    if (this.phase !== 'discuss') return fail('wrong_phase');

    // Counted over what is actually being discussed, not every card written.
    const total = this.discussable().length;
    if (total === 0) return fail('no_cards');

    this.discussIndex = Math.max(0, Math.min(total - 1, this.discussIndex + delta));
    return done({ index: this.discussIndex });
  }

  discussNext() { return this.discussStep(1); }
  discussPrev() { return this.discussStep(-1); }

  // ----------------------------------------------------------------- timer

  startTimer(durationMs) {
    if (this.phase !== 'collect' && this.phase !== 'vote') return fail('wrong_phase');

    const duration = Math.trunc(durationMs);
    if (!Number.isFinite(duration) || duration <= 0) return fail('bad_duration');

    const startedAt = this.now();
    this.timer = {
      phase: this.phase,
      startedAt,
      durationMs: duration,
      endsAt: startedAt + duration,
      expired: false,
    };
    return done({ timer: this.timer });
  }

  clearTimer() {
    this.timer = null;
    return done();
  }

  /** Marks the timer expired. Deliberately does NOT advance the phase. */
  expireTimer() {
    if (!this.timer || this.timer.expired) return fail('no_timer');

    this.timer.expired = true;
    return done({ timer: this.timer });
  }

  timerRemaining() {
    if (!this.timer) return null;
    return Math.max(0, this.timer.endsAt - this.now());
  }

  // ------------------------------------------------------------------- csv

  /** Rows for the CSV export, already in the order the file should have. */
  csvRows() {
    const byId = new Map(this.columns.map((column) => [column.id, column.title]));

    return this.ranked().map(({ card, votes }) => ({
      column: byId.get(card.columnId) ?? '',
      feedback: card.text,
      votes,
      createdAt: card.createdAt,
      // Whatever the host took down while the room talked about it. The
      // export is the only thing that outlives the session.
      note: card.note ?? '',
    }));
  }
}

export { PHASE_ORDER };
