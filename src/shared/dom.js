// Minimal DOM helpers shared by the host window and the participant client.
//
// `reconcile` exists because the board re-renders whenever anyone in the room
// adds a card, and replacing the DOM wholesale would throw away whatever the
// person at this keyboard was in the middle of typing.

/**
 * el('div.card', { onclick }, 'text', childNode)
 * Tag may carry classes: 'span.dot.running'.
 */
export function el(spec, props = {}, ...children) {
  const [tag, ...classes] = spec.split('.');
  const node = document.createElement(tag || 'div');

  if (classes.length) node.className = classes.join(' ');

  for (const [key, value] of Object.entries(props)) {
    if (value === null || value === undefined || value === false) continue;

    if (key.startsWith('on') && typeof value === 'function') {
      node.addEventListener(key.slice(2), value);
    } else if (key === 'class') {
      node.className = node.className ? `${node.className} ${value}` : value;
    } else if (key in node && key !== 'list') {
      node[key] = value;
    } else {
      node.setAttribute(key, value);
    }
  }

  append(node, children);
  return node;
}

function append(node, children) {
  for (const child of children) {
    if (child === null || child === undefined || child === false) continue;
    if (Array.isArray(child)) append(node, child);
    // Strings go in as text nodes — user content never touches innerHTML.
    else node.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
}

export function replaceChildren(node, ...children) {
  node.replaceChildren();
  append(node, children);
  return node;
}

/**
 * Put `next` where `current` was, inside `parent` and before `anchor`.
 *
 * When they are the same node, nothing is touched at all. That matters more
 * than it looks: detaching an element drops focus and selection even if it is
 * re-attached in the same tick, which is enough to eat a half-typed card.
 */
export function swap(parent, current, next, anchor = null) {
  if (current === next) return next;

  current?.remove();
  parent.insertBefore(next, anchor);
  return next;
}

/**
 * Patch `parent`'s children to match `items`, reusing nodes by key.
 *
 * Nodes that survive keep their identity, so focus, selection and scroll
 * position inside them survive too.
 *
 * @param {Element} parent
 * @param {Array} items
 * @param {object} handlers
 * @param {(item: any) => string} handlers.key      stable identity per item
 * @param {(item: any) => Element} handlers.create  build a fresh node
 * @param {(node: Element, item: any) => void} [handlers.update]
 */
export function reconcile(parent, items, { key, create, update }) {
  const existing = new Map();
  for (const node of parent.children) {
    if (node.dataset?.key !== undefined) existing.set(node.dataset.key, node);
  }

  const seen = new Set();

  items.forEach((item, index) => {
    const id = String(key(item));
    seen.add(id);

    let node = existing.get(id);
    if (!node) {
      node = create(item);
      node.dataset.key = id;
    }

    update?.(node, item);

    // parent.children is live, so walking in order puts each node in place
    // with at most one move.
    if (parent.children[index] !== node) {
      parent.insertBefore(node, parent.children[index] ?? null);
    }
  });

  for (const [id, node] of existing) {
    if (!seen.has(id)) node.remove();
  }

  return parent;
}
