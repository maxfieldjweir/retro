// Ranking for the Discuss phase and the CSV export.
//
// Most votes first; ties go to the earlier card; identical timestamps fall back
// to insertion order, which makes the sort total and therefore stable across
// machines and re-renders.

export function compareRanked(a, b) {
  return b.votes - a.votes
    || a.card.createdAt - b.card.createdAt
    || a.card.seq - b.card.seq;
}

export function rankCards(cards, tallyOf) {
  return cards
    .map((card) => ({ card, votes: tallyOf(card.id) }))
    .sort(compareRanked);
}

// Fisher-Yates, drawing from the injected RNG. Returns a new array.
export function shuffle(items, random) {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = Math.min(i, Math.floor(random() * (i + 1)));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}
