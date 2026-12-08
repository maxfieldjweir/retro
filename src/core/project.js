// The anonymity boundary.
//
// Everything a client is allowed to see passes through here. If a field is not
// added by one of these functions, no client can ever learn it — which is why
// authorToken, createdAt and seq are absent from every projection below.
//
// Pure, like the rest of core: it reads a Session and returns plain data.

/**
 * Card shape during Collect.
 *
 * Your own cards always come back in full. Everyone else's come back only if
 * the host has turned card sharing on; otherwise they are not in the snapshot
 * at all, so there is nothing for a client to reveal by accident.
 */
function collectCard(session, card, token) {
  const mine = card.authorToken === token;

  if (mine) {
    return { id: card.id, columnId: card.columnId, mine: true, text: card.text };
  }

  // Authorship still never travels, even when the text does.
  return { id: card.id, columnId: card.columnId, mine: false, text: card.text };
}

/** Card shape after reveal: full text for everyone, authorship for nobody. */
function revealedCard(session, card, token) {
  const mine = card.authorToken === token;

  const projected = {
    id: card.id,
    columnId: card.columnId,
    mine,
    text: card.text,
    yourVote: session.voteOf(token, card.id),
  };

  // Deleting your own card stays possible until someone spends a vote on it.
  if (mine) projected.canDelete = session.tally(card.id) === 0;

  // The count stays hidden until the host closes voting.
  if (session.revealTotals) projected.votes = session.tally(card.id);

  // The host's notes are written during Discuss and shown to the whole room:
  // everyone should see what is being taken down on their behalf.
  if (session.phase === 'discuss' && card.note) projected.note = card.note;

  return projected;
}

/** Cards for one column, in the order this phase should present them. */
function cardsForColumn(session, columnId, token) {
  if (session.phase === 'collect') {
    return session.cards
      .filter((card) => card.columnId === columnId)
      // Other people's cards are dropped here, not hidden in the client. A
      // card that is not in the snapshot cannot be read out of it.
      .filter((card) => session.cardsVisible || card.authorToken === token)
      .map((card) => collectCard(session, card, token));
  }

  const order = session.revealOrder.get(columnId) ?? [];
  return order
    .map((id) => session.cardById(id))
    .filter(Boolean)
    .map((card) => revealedCard(session, card, token));
}

/** Cards per column, counting every card regardless of who may read it. */
function columnCounts(session) {
  const counts = new Map(session.columns.map((column) => [column.id, 0]));
  for (const card of session.cards) {
    counts.set(card.columnId, (counts.get(card.columnId) ?? 0) + 1);
  }
  return counts;
}

function projectTimer(session) {
  if (!session.timer) return null;

  return {
    phase: session.timer.phase,
    // endsAt is absolute so clients can count down against their own clock,
    // corrected by the offset they measured at join.
    endsAt: session.timer.endsAt,
    durationMs: session.timer.durationMs,
    expired: session.timer.expired,
  };
}

/**
 * What a participant sees. `token` identifies them to the server only; it is
 * never echoed back to anyone, including themselves.
 */
export function projectForParticipant(session, token) {
  const counts = columnCounts(session);

  const base = {
    sessionId: session.id,
    phase: session.phase,
    // The count covers every card in the column, including ones this person
    // cannot read. It is what tells the room that people are writing, now that
    // hidden cards leave no placeholder behind.
    columns: session.columns.map((column) => ({
      id: column.id,
      title: column.title,
      cardCount: counts.get(column.id) ?? 0,
    })),
    participants: session.connectedCount(),
    cardsVisible: session.cardsVisible,
    timer: projectTimer(session),
    limits: {
      maxCardLength: session.limits.maxCardLength,
      votesPerParticipant: session.limits.votesPerParticipant,
    },
  };

  if (session.phase === 'setup' || session.phase === 'ended') {
    return { ...base, cards: [], you: { votesRemaining: session.limits.votesPerParticipant } };
  }

  const cards = session.columns.flatMap((column) => cardsForColumn(session, column.id, token));

  const projected = {
    ...base,
    cards,
    you: {
      votesRemaining: session.votesRemaining(token),
      canAdd: session.phase === 'collect' || session.phase === 'vote',
    },
  };

  if (session.phase === 'discuss') {
    projected.discuss = {
      // Column by column, best first within each, nothing below zero.
      order: session.discussable().map((entry) => entry.card.id),
      index: session.discussIndex,
    };
  }

  return projected;
}

/**
 * What the host sees. Deliberately *more* restricted than a participant view
 * during Collect: this window is being projected to the room, so it shows how
 * much has been written without showing any of it.
 */
export function projectForHost(session) {
  const counts = columnCounts(session);

  const base = {
    sessionId: session.id,
    code: session.code,
    phase: session.phase,
    participants: session.connectedCount(),
    cardCount: session.cards.length,
    cardsVisible: session.cardsVisible,
    timer: projectTimer(session),
    columns: session.columns.map((column) => ({
      id: column.id,
      title: column.title,
      cardCount: counts.get(column.id) ?? 0,
    })),
  };

  if (session.phase === 'setup' || session.phase === 'ended') return base;

  if (session.phase === 'collect') {
    // The host screen shows card text during Collect only when the host has
    // turned sharing on — in which case the room can already read them anyway.
    // The shared screen never shows something the participants cannot see.
    if (!session.cardsVisible) return base;

    return {
      ...base,
      cards: session.cards.map((card) => ({
        id: card.id,
        columnId: card.columnId,
        text: card.text,
      })),
    };
  }

  const byId = new Map(session.columns.map((column) => [column.id, column.title]));

  if (session.phase === 'vote') {
    // Cards are revealed to the room, but totals are not, and neither is who
    // voted for what. Progress is the only signal the host needs.
    let finished = 0;
    for (const [token, participant] of session.participants) {
      if (participant.connected && session.votesRemaining(token) === 0) finished += 1;
    }

    return {
      ...base,
      votingComplete: finished,
      cards: session.columns.flatMap((column) =>
        (session.revealOrder.get(column.id) ?? [])
          .map((id) => session.cardById(id))
          .filter(Boolean)
          .map((card) => ({ id: card.id, columnId: card.columnId, text: card.text }))),
    };
  }

  return {
    ...base,
    discussIndex: session.discussIndex,
    // Already in stepping order, so the window can start a new heading
    // wherever the column changes.
    ranked: session.discussable().map(({ card, votes }) => ({
      id: card.id,
      columnId: card.columnId,
      column: byId.get(card.columnId) ?? '',
      text: card.text,
      note: card.note ?? '',
      votes,
    })),
  };
}
