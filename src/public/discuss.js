// The Discuss list.
//
// Walked column by column in the order the host arranged them, best supported
// card first within each, with the card being talked about marked. Every card
// is discussed: votes rank them, they do not filter them.
//
// Participants only watch here; there is nothing to click. It still updates in
// place rather than re-rendering, so following along does not fight with
// scrolling back over the list.

import { el, reconcile } from '/shared/dom.js';

export function createDiscuss() {
  const listNode = el('div.ranked');
  const position = el('p.position');

  const node = el('section.screen.discuss-screen', {},
    el('header.board-head', {},
      el('h1', {}, 'Discuss'),
      el('p.lede', {}, 'Column by column, best supported first. The highlighted card is the one being talked about.'),
      position),
    listNode);

  let snapshot = null;
  let lastIndex = -1;

  /**
   * The walkthrough, flattened into headers and cards. The server already sends
   * the order grouped by column, so a heading starts wherever the column
   * changes.
   */
  function items() {
    if (!snapshot?.discuss) return [];

    const byId = new Map(snapshot.cards.map((card) => [card.id, card]));
    const titles = new Map(snapshot.columns.map((column) => [column.id, column.title]));

    const out = [];
    let openColumn = null;

    snapshot.discuss.order.forEach((id, rank) => {
      const card = byId.get(id);
      if (!card) return;

      if (card.columnId !== openColumn) {
        openColumn = card.columnId;
        out.push({
          kind: 'header',
          key: `column:${card.columnId}`,
          title: titles.get(card.columnId) ?? '',
        });
      }

      out.push({ kind: 'card', key: card.id, card, rank });
    });

    return out;
  }

  function build(item) {
    if (item.kind === 'header') return el('h2.ranked-column');

    return el('div.ranked-card', {},
      el('span.rank'),
      el('div.ranked-body', {},
        el('p.ranked-text'),
        el('p.ranked-note', { hidden: true })),
      el('span.ranked-score'));
  }

  function update(node, item) {
    if (item.kind === 'header') {
      node.textContent = item.title;
      return;
    }

    const { card } = item;

    node.querySelector('.rank').textContent = String(item.rank + 1);
    node.querySelector('.ranked-text').textContent = card.text;
    node.querySelector('.ranked-score').textContent = String(card.votes ?? 0);

    // What the host has taken down about this card, shown to the whole room so
    // everyone can see what is being recorded on their behalf.
    const note = node.querySelector('.ranked-note');
    note.hidden = !card.note;
    note.textContent = card.note ?? '';

    const current = item.rank === snapshot.discuss.index;
    node.classList.toggle('current', current);

    // aria-current is what tells a screen reader which one is live.
    if (current) node.setAttribute('aria-current', 'true');
    else node.removeAttribute('aria-current');
  }

  function paint() {
    const list = items();
    const total = snapshot?.discuss?.order?.length ?? 0;
    const index = snapshot?.discuss?.index ?? 0;

    position.textContent = total
      ? `Card ${Math.min(index + 1, total)} of ${total}`
      : 'Nothing was written, so there is nothing to talk through.';

    reconcile(listNode, list, { key: (item) => item.key, create: build, update });

    // Follow the host, but only when they actually move — otherwise every
    // unrelated snapshot would yank the page back.
    if (index !== lastIndex) {
      lastIndex = index;
      listNode.querySelector('.current')?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    }
  }

  return {
    node,

    update(next) {
      snapshot = next;
      paint();
    },

    // The board's interface, so app.js can treat the two the same way.
    showError() {},
  };
}
