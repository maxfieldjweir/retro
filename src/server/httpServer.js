// Static file server for the participant client, plus the connectivity probe
// and a WebSocket echo used by milestone (a) to prove the network allows both.
//
// Knows nothing about sessions. Milestone (c) adds the real WebSocket hub
// alongside this; the static/serving half does not change.

import http from 'node:http';
import path from 'node:path';
import fsp from 'node:fs/promises';
import { WebSocketServer } from 'ws';

import { normaliseRemote } from './net.js';

const CONTENT_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
};

// Fonts are content-addressed by name and never change within a release.
const IMMUTABLE = new Set(['.woff2', '.png', '.ico']);

/**
 * Map a URL path to a file on disk, refusing anything that escapes its root.
 * `mounts` is an ordered list of [urlPrefix, directory]; longest prefix wins.
 */
export function resolveStatic(mounts, urlPath) {
  let pathname;
  try {
    pathname = decodeURIComponent(new URL(urlPath, 'http://x').pathname);
  } catch {
    return null; // malformed percent-encoding
  }

  if (pathname.endsWith('/')) pathname += 'index.html';

  for (const [prefix, dir] of mounts) {
    if (!pathname.startsWith(prefix)) continue;

    const root = path.resolve(dir);
    const relative = pathname.slice(prefix.length);

    // path.resolve collapses "..", so comparing against the root afterwards
    // catches traversal regardless of how it was encoded.
    const filePath = path.resolve(root, '.' + path.sep + relative);
    if (filePath !== root && !filePath.startsWith(root + path.sep)) return null;

    const ext = path.extname(filePath).toLowerCase();
    if (!CONTENT_TYPES[ext]) return null; // extension allowlist

    return { filePath, ext };
  }

  return null;
}

function json(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': CONTENT_TYPES['.json'],
    'Content-Length': Buffer.byteLength(payload),
    'Cache-Control': 'no-store',
  });
  res.end(payload);
}

function text(res, status, body) {
  res.writeHead(status, { 'Content-Type': CONTENT_TYPES['.txt'], 'Cache-Control': 'no-store' });
  res.end(body);
}

/**
 * @param {object} options
 * @param {string} options.publicDir  participant client
 * @param {string} options.sharedDir  modules shared with the host window
 * @param {(info: {address: string, at: number, kind: string}) => void} [options.onVisitor]
 */
export function createServer({ publicDir, sharedDir, onVisitor = () => {} }) {
  const mounts = [
    ['/shared/', sharedDir],
    ['/', publicDir],
  ];

  const server = http.createServer(async (req, res) => {
    const from = normaliseRemote(req.socket.remoteAddress);

    if (req.method !== 'GET' && req.method !== 'HEAD') {
      return text(res, 405, 'Method not allowed');
    }

    if (req.url === '/_probe') {
      onVisitor({ address: from, at: Date.now(), kind: 'probe' });
      return json(res, 200, {
        ok: true,
        serverTime: Date.now(),
        yourAddress: from,
        host: req.headers.host ?? null,
      });
    }

    const target = resolveStatic(mounts, req.url ?? '/');
    if (!target) return text(res, 404, 'Not found');

    let body;
    try {
      body = await fsp.readFile(target.filePath);
    } catch {
      return text(res, 404, 'Not found');
    }

    if (target.ext === '.html') onVisitor({ address: from, at: Date.now(), kind: 'page' });

    res.writeHead(200, {
      'Content-Type': CONTENT_TYPES[target.ext],
      'Content-Length': body.length,
      // Participants must never run a stale client against a fresh session.
      'Cache-Control': IMMUTABLE.has(target.ext)
        ? 'public, max-age=31536000, immutable'
        : 'no-store',
      'X-Content-Type-Options': 'nosniff',
    });
    res.end(req.method === 'HEAD' ? undefined : body);
  });

  // Two WebSocketServers cannot both attach to one HTTP server: each adds its
  // own 'upgrade' listener, and the first to see a request aborts the handshake
  // for any path it does not itself handle. So both are noServer and we route
  // upgrades ourselves. This also sidesteps ws re-emitting server errors.
  const wss = new WebSocketServer({ noServer: true });   // the retro, see wsHub.js
  const echo = new WebSocketServer({ noServer: true });  // the /test diagnostic

  const ROUTES = { '/ws': wss, '/echo': echo };

  server.on('upgrade', (req, socket, head) => {
    let pathname;
    try {
      pathname = new URL(req.url ?? '/', 'http://x').pathname;
    } catch {
      return socket.destroy();
    }

    const target = ROUTES[pathname];
    if (!target) return socket.destroy();

    target.handleUpgrade(req, socket, head, (ws) => target.emit('connection', ws, req));
  });

  echo.on('connection', (socket, req) => {
    onVisitor({ address: normaliseRemote(req.socket.remoteAddress), at: Date.now(), kind: 'ws' });
    socket.send(JSON.stringify({ type: 'hello', serverTime: Date.now() }));

    socket.on('message', (raw) => {
      let msg;
      try {
        msg = JSON.parse(raw.toString());
      } catch {
        return;
      }
      if (msg?.type === 'ping') {
        socket.send(JSON.stringify({ type: 'pong', clientTime: msg.clientTime, serverTime: Date.now() }));
      }
    });
  });

  return { server, wss, echo };
}

const BIND_ERRORS = {
  EADDRINUSE: (port) =>
    `Port ${port} is already in use on this machine. Pick a different port and try again.`,
  EACCES: (port) =>
    `Windows refused to open port ${port}. Ports below 1024 usually need administrator rights — try a port above 1024.`,
  EADDRNOTAVAIL: () =>
    `That network address is no longer available. Reconnect to the network, or choose a different address.`,
};

/**
 * Resolves once listening; rejects with a message already fit to show the host.
 */
export function listen({ server, port, host = '0.0.0.0' }) {
  return new Promise((resolve, reject) => {
    const onError = (err) => {
      server.removeListener('listening', onListening);
      const describe = BIND_ERRORS[err.code];
      const error = new Error(describe ? describe(port) : `Could not start the server: ${err.message}`);
      error.code = err.code;
      reject(error);
    };

    const onListening = () => {
      server.removeListener('error', onError);
      resolve(server.address().port);
    };

    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(port, host);
  });
}

export function close(server) {
  return new Promise((resolve) => {
    server.close(() => resolve());
    // Without this, close() waits on idle keep-alive sockets and can hang for
    // as long as the browser holds them. Ending a session must be immediate.
    server.closeAllConnections();
  });
}
