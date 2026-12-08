// The reconciler exists for one reason: a card arriving from someone else must
// not disturb what this person is typing. These tests assert that property
// directly, not just that the list ends up with the right contents.

import assert from 'node:assert/strict';
import { before, describe, it } from 'node:test';

let el;
let reconcile;
let replaceChildren;
let swap;
let document;

before(async () => {
  // A DOM small enough to hold in your head, so the tests need no dependency.
  const dom = makeDom();
  document = dom.document;

  globalThis.document = document;
  // dom.js does `child instanceof Node` to tell elements from text.
  globalThis.Node = dom.Node;

  ({ el, reconcile, replaceChildren, swap } = await import('../src/shared/dom.js'));
});

/** Enough of the DOM for el() and reconcile(). */
function makeDom() {
  class Node {
    constructor(tag) {
      this.tagName = String(tag).toUpperCase();
      this.children = [];
      this.parentNode = null;
      this.dataset = {};
      this.listeners = {};
      this._text = '';
      this.className = '';
    }

    get childNodes() { return this.children; }

    get textContent() {
      return this.children.length
        ? this.children.map((child) => child.textContent).join('')
        : this._text;
    }

    set textContent(value) {
      this.children = [];
      this._text = String(value);
    }

    append(...nodes) {
      for (const node of nodes) {
        node.parentNode?.removeChild(node);
        node.parentNode = this;
        this.children.push(node);
      }
    }

    insertBefore(node, reference) {
      node.parentNode?.removeChild(node);
      node.parentNode = this;

      const at = reference ? this.children.indexOf(reference) : -1;
      if (at === -1) this.children.push(node);
      else this.children.splice(at, 0, node);
      return node;
    }

    removeChild(node) {
      const at = this.children.indexOf(node);
      if (at !== -1) this.children.splice(at, 1);
      node.parentNode = null;
      return node;
    }

    remove() { this.parentNode?.removeChild(this); }

    replaceChildren(...nodes) {
      for (const child of [...this.children]) child.parentNode = null;
      this.children = [];
      this.append(...nodes);
    }

    addEventListener(type, handler) {
      (this.listeners[type] ??= []).push(handler);
    }

    querySelector(selector) {
      const wanted = selector.replace(/^\./, '');
      for (const child of this.children) {
        if (child.className?.split(' ').includes(wanted)) return child;
        const found = child.querySelector?.(selector);
        if (found) return found;
      }
      return null;
    }

    setAttribute(name, value) { this[name] = value; }
  }

  class TextNode extends Node {
    constructor(text) {
      super('#text');
      this._text = String(text);
    }
  }

  return {
    document: {
      createElement: (tag) => new Node(tag),
      createTextNode: (text) => new TextNode(text),
    },
    Node,
  };
}

const keyed = (parent) => parent.children.map((child) => child.dataset.key);

describe('el', () => {
  it('splits classes off the tag', () => {
    const node = el('li.card.mine');
    assert.equal(node.tagName, 'LI');
    assert.equal(node.className, 'card mine');
  });

  it('puts text in as text nodes, never as markup', () => {
    const node = el('p', {}, '<script>alert(1)</script>');
    assert.equal(node.textContent, '<script>alert(1)</script>');
    assert.equal(node.children.length, 1);
    assert.equal(node.children[0].tagName, '#TEXT');
  });

  it('skips null and false children', () => {
    const node = el('div', {}, 'a', null, undefined, false, 'b');
    assert.equal(node.children.length, 2);
  });

  it('flattens arrays of children', () => {
    const node = el('ul', {}, [el('li'), el('li')], el('li'));
    assert.equal(node.children.length, 3);
  });
});

describe('reconcile', () => {
  const options = {
    key: (item) => item.id,
    create: (item) => el('li', {}, item.text),
    update: (node, item) => { node.textContent = item.text; },
  };

  it('builds a list from nothing', () => {
    const parent = el('ul');
    reconcile(parent, [{ id: 'a', text: 'A' }, { id: 'b', text: 'B' }], options);

    assert.deepEqual(keyed(parent), ['a', 'b']);
  });

  it('keeps the same node when an item survives', () => {
    const parent = el('ul');
    reconcile(parent, [{ id: 'a', text: 'A' }], options);
    const first = parent.children[0];

    reconcile(parent, [{ id: 'a', text: 'A changed' }, { id: 'b', text: 'B' }], options);

    assert.equal(parent.children[0], first, 'same node object, not a replacement');
    assert.equal(first.textContent, 'A changed');
  });

  it('removes items that have gone', () => {
    const parent = el('ul');
    reconcile(parent, [{ id: 'a' }, { id: 'b' }, { id: 'c' }], options);
    reconcile(parent, [{ id: 'a' }, { id: 'c' }], options);

    assert.deepEqual(keyed(parent), ['a', 'c']);
  });

  it('reorders without rebuilding', () => {
    const parent = el('ul');
    reconcile(parent, [{ id: 'a' }, { id: 'b' }, { id: 'c' }], options);
    const nodes = Object.fromEntries(parent.children.map((child) => [child.dataset.key, child]));

    reconcile(parent, [{ id: 'c' }, { id: 'a' }, { id: 'b' }], options);

    assert.deepEqual(keyed(parent), ['c', 'a', 'b']);
    for (const key of ['a', 'b', 'c']) {
      assert.equal(parent.children.find((child) => child.dataset.key === key), nodes[key]);
    }
  });

  it('inserts into the middle in the right place', () => {
    const parent = el('ul');
    reconcile(parent, [{ id: 'a' }, { id: 'c' }], options);
    reconcile(parent, [{ id: 'a' }, { id: 'b' }, { id: 'c' }], options);

    assert.deepEqual(keyed(parent), ['a', 'b', 'c']);
  });

  it('survives a complete turnover', () => {
    const parent = el('ul');
    reconcile(parent, [{ id: 'a' }, { id: 'b' }], options);
    reconcile(parent, [{ id: 'x' }, { id: 'y' }], options);

    assert.deepEqual(keyed(parent), ['x', 'y']);
  });

  it('empties the list when everything goes', () => {
    const parent = el('ul');
    reconcile(parent, [{ id: 'a' }], options);
    reconcile(parent, [], options);

    assert.deepEqual(keyed(parent), []);
  });

  it('leaves unkeyed children of the parent alone', () => {
    const parent = el('div');
    const composer = el('form');
    parent.append(composer);

    // The composer has no data-key, so reconcile must not adopt or remove it.
    reconcile(parent, [{ id: 'a' }], options);

    assert.ok(parent.children.includes(composer));
  });

  it('does not touch a node it is only reordering around', () => {
    // The point of the whole exercise: the node holding a half-typed card
    // must come through untouched when another card appears above it.
    const parent = el('ul');
    reconcile(parent, [{ id: 'mine' }], options);

    const mine = parent.children[0];
    mine.focusedValue = 'half a thought';

    reconcile(parent, [{ id: 'theirs' }, { id: 'mine' }], options);

    assert.equal(parent.children[1], mine);
    assert.equal(parent.children[1].focusedValue, 'half a thought');
  });
});

describe('swap', () => {
  it('leaves a node that is staying completely untouched', () => {
    // The bug this guards: render() detached and re-attached the board on
    // every snapshot. The node object survived, but the browser dropped focus
    // and the caret, eating whatever was half-typed in the composer.
    const parent = el('div');
    const anchor = el('div');
    parent.append(anchor);

    const screen = el('section');
    swap(parent, null, screen, anchor);

    let detached = 0;
    screen.remove = () => { detached += 1; };

    swap(parent, screen, screen, anchor);

    assert.equal(detached, 0, 'never detached');
    assert.equal(parent.children[0], screen);
  });

  it('replaces a node that has changed', () => {
    const parent = el('div');
    const anchor = el('div');
    parent.append(anchor);

    const first = el('section');
    swap(parent, null, first, anchor);

    const second = el('article');
    const returned = swap(parent, first, second, anchor);

    assert.equal(returned, second);
    assert.deepEqual(parent.children.map((c) => c.tagName), ['ARTICLE', 'DIV']);
    assert.equal(first.parentNode, null);
  });

  it('keeps the anchor last', () => {
    const parent = el('div');
    const anchor = el('div');
    parent.append(anchor);

    swap(parent, null, el('section'), anchor);
    assert.equal(parent.children[1], anchor, 'the status bar stays at the end');
  });
});

describe('replaceChildren', () => {
  it('clears and refills', () => {
    const parent = el('div', {}, el('span'), el('span'));
    replaceChildren(parent, el('p'));

    assert.equal(parent.children.length, 1);
    assert.equal(parent.children[0].tagName, 'P');
  });
});
