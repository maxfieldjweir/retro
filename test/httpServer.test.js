import assert from 'node:assert/strict';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { close, createServer, listen, resolveStatic } from '../src/server/httpServer.js';

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../src');
const PUBLIC_DIR = path.join(SRC, 'public');
const SHARED_DIR = path.join(SRC, 'shared');

const mounts = [['/shared/', SHARED_DIR], ['/', PUBLIC_DIR]];

describe('resolveStatic', () => {
  it('serves index.html for a directory path', () => {
    assert.equal(resolveStatic(mounts, '/').filePath, path.join(PUBLIC_DIR, 'index.html'));
  });

  it('routes /shared/ to the shared directory, not public', () => {
    assert.equal(resolveStatic(mounts, '/shared/dom.js').filePath, path.join(SHARED_DIR, 'dom.js'));
  });

  it('keeps a traversal attempt inside the public root', () => {
    // URL parsing collapses a literal "../" before we see it, so this lands
    // harmlessly inside public/ (and 404s) rather than escaping.
    const resolved = resolveStatic(mounts, '/../main/main.js');
    assert.ok(resolved.filePath.startsWith(path.resolve(PUBLIC_DIR) + path.sep));
    assert.equal(resolveStatic(mounts, '/shared/../main/preload.cjs'), null);
  });

  it('refuses traversal that survives URL normalisation', () => {
    // URL treats %2e as a dot-segment and collapses it, so that form lands
    // inside public/. %2f is NOT decoded to a separator, so it reaches our
    // resolve-then-verify guard, which is what actually stops the escape.
    assert.ok(resolveStatic(mounts, '/%2e%2e/main/main.js')
      .filePath.startsWith(path.resolve(PUBLIC_DIR) + path.sep));
    assert.equal(resolveStatic(mounts, '/..%2fmain%2fmain.js'), null);
    assert.equal(resolveStatic(mounts, '/shared/..%2f..%2fmain%2fmain.js'), null);
  });

  it('refuses extensions that are not on the allowlist', () => {
    assert.equal(resolveStatic(mounts, '/settings.json.bak'), null);
    assert.equal(resolveStatic(mounts, '/app.cjs'), null);
  });

  it('ignores the query string when resolving', () => {
    assert.equal(resolveStatic(mounts, '/app.js?v=2').filePath, path.join(PUBLIC_DIR, 'app.js'));
  });

  it('returns null for malformed encoding rather than throwing', () => {
    assert.equal(resolveStatic(mounts, '/%E0%A4%A'), null);
  });
});

describe('server', () => {
  let created;
  let origin;
  const seen = [];

  before(async () => {
    created = createServer({
      publicDir: PUBLIC_DIR,
      sharedDir: SHARED_DIR,
      onVisitor: (info) => seen.push(info),
    });
    // Port 0: let the OS pick, so the suite never collides with a running app.
    const port = await listen({ server: created.server, port: 0, host: '127.0.0.1' });
    origin = `http://127.0.0.1:${port}`;
  });

  after(async () => {
    created.wss.close();
    created.echo.close();
    await close(created.server);
  });

  it('serves the participant client at the root', async () => {
    const response = await fetch(`${origin}/`);
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type'), /text\/html/);
    assert.match(await response.text(), /src="\/app\.js"/);
  });

  it('still serves the standalone connectivity check at /test', async () => {
    const response = await fetch(`${origin}/test/`);
    assert.equal(response.status, 200);
    assert.match(await response.text(), /connection test/i);
  });

  it('never lets a participant cache the client', async () => {
    const response = await fetch(`${origin}/app.js`);
    assert.equal(response.headers.get('cache-control'), 'no-store');
  });

  it('serves shared modules to participants', async () => {
    const response = await fetch(`${origin}/shared/dom.js`);
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type'), /javascript/);
  });

  it('answers the probe with the caller address', async () => {
    const body = await (await fetch(`${origin}/_probe`)).json();
    assert.equal(body.ok, true);
    assert.equal(body.yourAddress, '127.0.0.1');
    assert.ok(Number.isInteger(body.serverTime));
  });

  it('does not expose the main process or host UI over the network', async () => {
    for (const target of ['/../main/main.js', '/main/main.js', '/host/app.js', '/../package.json']) {
      assert.equal((await fetch(`${origin}${target}`)).status, 404, target);
    }
  });

  it('rejects non-GET methods', async () => {
    assert.equal((await fetch(`${origin}/`, { method: 'POST' })).status, 405);
  });

  it('reports visitors to the host', () => {
    assert.ok(seen.some((v) => v.kind === 'page'));
    assert.ok(seen.some((v) => v.kind === 'probe'));
    assert.ok(seen.every((v) => v.address === '127.0.0.1'));
  });

  it('accepts a WebSocket on /echo and answers a ping', async () => {
    const { WebSocket } = await import('ws');
    const socket = new WebSocket(`${origin.replace('http', 'ws')}/echo`);

    const messages = [];
    const done = new Promise((resolve, reject) => {
      socket.on('message', (raw) => {
        const msg = JSON.parse(raw.toString());
        messages.push(msg);
        if (msg.type === 'hello') socket.send(JSON.stringify({ type: 'ping', clientTime: 123 }));
        if (msg.type === 'pong') resolve();
      });
      socket.on('error', reject);
    });

    await done;
    socket.close();

    assert.equal(messages[0].type, 'hello');
    assert.equal(messages[1].clientTime, 123);
  });
});

describe('websocket routing', () => {
  it('serves both socket paths from one HTTP server', async () => {
    // Regression: two WebSocketServers attached to the same http server each
    // add an 'upgrade' listener, and the first to see a request aborts the
    // handshake for the other's path.
    const { WebSocket } = await import('ws');

    const created = createServer({ publicDir: PUBLIC_DIR, sharedDir: SHARED_DIR });
    const port = await listen({ server: created.server, port: 0, host: '127.0.0.1' });
    const base = `ws://127.0.0.1:${port}`;

    created.wss.on('connection', (socket) => socket.send('{"type":"retro"}'));

    const firstReply = (url) => new Promise((resolve, reject) => {
      const socket = new WebSocket(url);
      socket.on('message', (raw) => {
        socket.close();
        resolve(JSON.parse(raw.toString()).type);
      });
      socket.on('error', reject);
    });

    assert.equal(await firstReply(`${base}/ws`), 'retro');
    assert.equal(await firstReply(`${base}/echo`), 'hello');
    await assert.rejects(() => firstReply(`${base}/nope`), 'unknown paths are dropped');

    created.wss.close();
    created.echo.close();
    await close(created.server);
  });
});

describe('listen', () => {
  it('explains a port clash in words the host can act on', async () => {
    const first = createServer({ publicDir: PUBLIC_DIR, sharedDir: SHARED_DIR });
    const port = await listen({ server: first.server, port: 0, host: '127.0.0.1' });

    const second = createServer({ publicDir: PUBLIC_DIR, sharedDir: SHARED_DIR });
    await assert.rejects(
      () => listen({ server: second.server, port, host: '127.0.0.1' }),
      (err) => {
        assert.equal(err.code, 'EADDRINUSE');
        assert.match(err.message, /already in use/);
        return true;
      });

    second.wss.close();
    second.echo.close();
    first.wss.close();
    first.echo.close();
    await close(first.server);
  });
});
