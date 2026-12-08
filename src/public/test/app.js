// Participant connection test — milestone (a).
//
// Checks the two things the real client depends on: that this page loaded over
// plain HTTP, and that a WebSocket stays up. Deliberately uses nothing that
// requires a secure context, because participants arrive over http:// on a LAN.
//
// Kept at /test as a standalone network diagnostic.

import { el, replaceChildren } from '/shared/dom.js';

const root = document.getElementById('root');

const checks = {
  page: { name: 'Page loaded over HTTP', state: 'ok', detail: location.host },
  probe: { name: 'Server reachable', state: 'pending', detail: 'checking…' },
  socket: { name: 'Live connection (WebSocket)', state: 'pending', detail: 'connecting…' },
};

const facts = { 'Your address': '—', 'Server time': '—', 'Round trip': '—' };

const MARKS = { ok: '\u2713', bad: '\u2715', pending: '\u00b7' };

function render() {
  replaceChildren(root,
    el('h1', {}, 'Connection test'),

    el('ul.checks', {}, Object.values(checks).map((check) =>
      el(`li.check.${check.state}`, {},
        el('span.check-mark', {}, MARKS[check.state]),
        el('span.check-name', {}, check.name),
        el('span.check-detail', {}, check.detail)))),

    el('dl', {}, Object.entries(facts).flatMap(([term, value]) =>
      [el('dt', {}, term), el('dd', {}, value)])),

    el('p.note', {},
      'If every line above is ticked, this device can take part in the retro.'));
}

function set(key, state, detail) {
  checks[key] = { ...checks[key], state, detail };
  render();
}

async function probe() {
  try {
    const response = await fetch('/_probe', { cache: 'no-store' });
    const body = await response.json();

    facts['Your address'] = body.yourAddress;
    facts['Server time'] = new Date(body.serverTime).toLocaleTimeString();
    set('probe', 'ok', 'responded');
  } catch (err) {
    set('probe', 'bad', 'no response');
  }
}

function connect() {
  const url = `ws://${location.host}/echo`;
  let socket;

  try {
    socket = new WebSocket(url);
  } catch {
    return set('socket', 'bad', 'blocked');
  }

  let timer = null;

  socket.addEventListener('open', () => {
    set('socket', 'ok', 'connected');

    const beat = () => socket.readyState === WebSocket.OPEN
      && socket.send(JSON.stringify({ type: 'ping', clientTime: Date.now() }));

    beat();
    timer = setInterval(beat, 3000);
  });

  socket.addEventListener('message', (event) => {
    let msg;
    try {
      msg = JSON.parse(event.data);
    } catch {
      return;
    }

    if (msg.type === 'pong') {
      facts['Round trip'] = `${Date.now() - msg.clientTime} ms`;
      facts['Server time'] = new Date(msg.serverTime).toLocaleTimeString();
      render();
    }
  });

  socket.addEventListener('close', () => {
    clearInterval(timer);
    set('socket', 'bad', 'disconnected — retrying');
    // Reconnecting is how the real client behaves too; see milestone (c).
    setTimeout(connect, 2000);
  });

  socket.addEventListener('error', () => set('socket', 'bad', 'blocked or refused'));
}

render();
probe();
connect();
