// Electron main process.
//
// Owns: the window, the app:// protocol that serves the host UI, the HTTP/WS
// server participants connect to, the live Session, and the IPC surface the
// host window uses.
//
// The host UI is served over app:// rather than file:// because ES modules are
// blocked by CORS on file:// origins — and unlike the participant client, it is
// never reachable over the network.
//
// Host commands arrive here over IPC and never over the WebSocket, which is why
// a participant cannot reach them.

import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
  app, BrowserWindow, clipboard, dialog, ipcMain, Menu,
  nativeTheme, net as electronNet, protocol, shell,
} from 'electron';

import { close, createServer, listen } from '../server/httpServer.js';
import { detectInterfaces, joinUrl, pickAddress } from '../server/net.js';
import { createHub } from '../server/wsHub.js';
import { canExport, exportCsv } from './exportCsv.js';
import { createPowerKeeper } from './power.js';
import { createSessionHost } from './session.js';
import { createSettings } from './settings.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const SRC = path.resolve(here, '..');

const HOST_DIR = path.join(SRC, 'host');
const PUBLIC_DIR = path.join(SRC, 'public');
const SHARED_DIR = path.join(SRC, 'shared');

// Everything is served from the single origin app://retro, so the host UI and
// src/shared/ are same-origin — cross-origin ES module imports fail CORS.
const APP_ORIGIN = 'retro';
const APP_ROOTS = { host: HOST_DIR, shared: SHARED_DIR };

// Must run before 'ready' for app:// to count as a standard, secure origin.
protocol.registerSchemesAsPrivileged([
  { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true } },
]);

const settings = createSettings(app.getPath('userData'));

let window = null;
let http = null;
let hub = null;

const network = {
  status: 'starting', // starting | running | failed
  error: null,
  port: null,
  address: null,
  joinUrl: null,
  interfaces: [],
};

const power = createPowerKeeper();

const sessionHost = createSessionHost({ onChange: onSessionChanged });

/** Timer expiry is a real clock event, so it lives here rather than in core. */
let expiryHandle = null;

function onSessionChanged() {
  scheduleExpiry();
  updatePowerBlocker();
  publish();
}

function publish() {
  window?.webContents.send('host:state', snapshot());
}

function snapshot() {
  return { network, session: sessionHost.view(), canExport: canExport(sessionHost.session) };
}

/**
 * A retro is "running" from the moment people start writing until it ends.
 * Setup does not count: the host may leave the app sitting open all morning.
 */
function retroIsRunning() {
  const session = sessionHost.session;
  return Boolean(session) && ['collect', 'vote', 'discuss'].includes(session.phase);
}

function updatePowerBlocker() {
  if (retroIsRunning()) power.keepAwake();
  else power.release();
}

function scheduleExpiry() {
  clearTimeout(expiryHandle);
  expiryHandle = null;

  const remaining = sessionHost.session?.timerRemaining();
  if (remaining === null || remaining === undefined) return;
  if (sessionHost.session.timer?.expired) return;

  expiryHandle = setTimeout(() => {
    expiryHandle = null;

    // Deliberately does not advance the phase — the host decides when to move
    // on. This only rings the bell.
    if (!sessionHost.run('expireTimer').ok) return;

    hub?.broadcastNow();
    // Flashing the taskbar is the only way a host looking at their notes
    // notices while the window is behind something else.
    if (window && !window.isFocused()) window.flashFrame(true);
  }, remaining);
}

async function startServer() {
  network.status = 'starting';
  network.error = null;
  publish();

  const prefs = settings.get();
  const interfaces = detectInterfaces();
  const address = pickAddress(interfaces, prefs.address);

  network.interfaces = interfaces;
  network.address = address;
  network.port = prefs.port;

  const created = createServer({ publicDir: PUBLIC_DIR, sharedDir: SHARED_DIR });

  try {
    const port = await listen({ server: created.server, port: prefs.port });

    http = created;
    hub = createHub({
      wss: created.wss,
      getSession: sessionHost.getSession,
      now: () => Date.now(),
      onChange: publish,
    });

    network.status = 'running';
    network.port = port;
    network.joinUrl = joinUrl(address, port);
  } catch (err) {
    created.server.close();
    http = null;
    hub = null;

    network.status = 'failed';
    network.error = err.message;
    network.joinUrl = null;
  }

  publish();
}

async function stopServer() {
  hub?.close();
  hub = null;

  if (!http) return;
  http.wss.clients.forEach((socket) => socket.terminate());
  http.echo.clients.forEach((socket) => socket.terminate());
  http.wss.close();
  http.echo.close();

  await close(http.server);
  http = null;
}

function serveAppProtocol() {
  protocol.handle('app', async (request) => {
    const url = new URL(request.url);
    if (url.hostname !== APP_ORIGIN) return new Response('Not found', { status: 404 });

    const [, top, ...rest] = decodeURIComponent(url.pathname).split('/');

    const root = APP_ROOTS[top];
    if (!root) return new Response('Not found', { status: 404 });

    const filePath = path.resolve(root, '.' + path.sep + rest.join(path.sep));

    // Same traversal guard as the HTTP server: resolve first, then verify.
    if (filePath !== root && !filePath.startsWith(root + path.sep)) {
      return new Response('Not found', { status: 404 });
    }

    return electronNet.fetch(pathToFileURL(filePath).toString());
  });
}

/**
 * Devtools stay reachable without a menu bar, because debugging a retro that
 * is already running is not the moment to restart the app.
 */
function bindDevtools(target) {
  target.webContents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown') return;

    const toggle = input.key === 'F12'
      || (input.control && input.shift && input.key.toLowerCase() === 'i');

    if (toggle) {
      target.webContents.toggleDevTools();
      event.preventDefault();
    }
  });
}

function createWindow() {
  window = new BrowserWindow({
    width: 1100,
    height: 800,
    minWidth: 680,
    minHeight: 560,
    // Matches --paper in theme.css, so launching in dark mode does not flash
    // a white rectangle across a shared screen.
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#16161a' : '#fbfbf9',
    title: 'Retrospective',
    show: false,
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(here, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  bindDevtools(window);
  window.once('ready-to-show', () => window.show());
  window.on('closed', () => { window = null; });

  // Guarded here rather than only on 'before-quit': by the time that fires the
  // window is already destroyed, and the warning would have nothing to attach
  // to — or would arrive after the retro was gone.
  window.on('close', (event) => {
    if (quitConfirmed || !hasUnsavedWork()) return;

    event.preventDefault();
    confirmQuit();
  });

  window.on('focus', () => window.flashFrame(false));

  window.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url);
    return { action: 'deny' };
  });

  window.loadURL('app://retro/host/index.html');
}

// --------------------------------------------------------------------- IPC

ipcMain.handle('host:getState', () => snapshot());

ipcMain.handle('host:applyNetwork', async (_event, patch) => {
  const port = Number(patch?.port);
  const next = {};

  if (Number.isInteger(port) && port >= 1024 && port <= 65535) next.port = port;
  if (typeof patch?.address === 'string') next.address = patch.address;

  await settings.save(next);
  await stopServer();
  await startServer();
  return snapshot();
});

ipcMain.handle('host:retry', async () => {
  await stopServer();
  await startServer();
  return snapshot();
});

ipcMain.handle('host:openJoinPage', () => {
  if (network.joinUrl) shell.openExternal(network.joinUrl);
});

ipcMain.handle('host:copyJoinUrl', () => {
  if (network.joinUrl) clipboard.writeText(network.joinUrl);
  return network.joinUrl;
});

// Session commands. Each maps to one core method and returns its result.
const SESSION_COMMANDS = {
  'session:addColumn': 'addColumn',
  'session:renameColumn': 'renameColumn',
  'session:removeColumn': 'removeColumn',
  'session:moveColumn': 'moveColumn',
  'session:advance': 'advance',
  'session:setCardsVisible': 'setCardsVisible',
  'session:setNote': 'setNote',
  'session:discussNext': 'discussNext',
  'session:discussPrev': 'discussPrev',
  'session:startTimer': 'startTimer',
  'session:clearTimer': 'clearTimer',
};

for (const [channel, method] of Object.entries(SESSION_COMMANDS)) {
  ipcMain.handle(channel, (_event, ...args) => {
    const result = sessionHost.run(method, ...args);
    if (result.ok) hub?.broadcast();
    return result;
  });
}

ipcMain.handle('session:clearNotice', () => sessionHost.clearNotice());

ipcMain.handle('session:reset', () => {
  sessionHost.create();
  hub?.disconnectAll();
  return snapshot();
});

ipcMain.handle('session:exportCsv', async () => {
  const result = await exportCsv(window, sessionHost.session);
  return result;
});

/**
 * Ending deletes everything, so the host is warned plainly and offered the
 * export in the same breath — afterwards there is nothing left to export.
 */
ipcMain.handle('session:end', async () => {
  const session = sessionHost.session;
  if (!session) return { ok: false, error: 'no_session' };

  const offerExport = canExport(session);

  const buttons = offerExport
    ? ['Export CSV, then end', 'End without exporting', 'Cancel']
    : ['End session', 'Cancel'];

  const { response } = await dialog.showMessageBox(window, {
    type: 'warning',
    buttons,
    defaultId: buttons.length - 1,
    cancelId: buttons.length - 1,
    title: 'End this retro?',
    message: 'Everything written in this retro will be deleted.',
    detail: 'The cards, the votes and the scores are held in memory only. '
      + 'Once this session ends they are gone for good, and nothing can bring them back.',
  });

  if (response === buttons.length - 1) return { ok: false, error: 'cancelled' };

  if (offerExport && response === 0) {
    const exported = await exportCsv(window, session);
    // A cancelled or failed save aborts the whole thing rather than ending
    // the session and losing the cards anyway.
    if (!exported.ok) return exported;
  }

  sessionHost.end();
  hub?.disconnectAll('ended');

  return { ok: true };
});

// ------------------------------------------------------------------- start

app.whenReady().then(async () => {
  // The host window is screen-shared. A File/Edit/View menu bar across the top
  // is chrome the room does not need to see, and every item in it is either
  // irrelevant or a way to break the running retro.
  Menu.setApplicationMenu(null);

  serveAppProtocol();
  await settings.load();

  // A session exists from launch so the code is live while the host sets up
  // columns — people can join and wait rather than being turned away.
  sessionHost.create();

  createWindow();
  await startServer();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

// ------------------------------------------------------------------ quitting

/** Set once the host has confirmed, so the guard does not ask twice. */
let quitConfirmed = false;

/** There is something to lose only once people have written something. */
const hasUnsavedWork = () =>
  retroIsRunning() && (sessionHost.session?.cards.length ?? 0) > 0;

async function confirmQuit() {
  const session = sessionHost.session;
  const offerExport = canExport(session);

  const buttons = offerExport
    ? ['Export CSV, then quit', 'Quit without exporting', 'Cancel']
    : ['Quit anyway', 'Cancel'];

  const { response } = await dialog.showMessageBox(window, {
    type: 'warning',
    buttons,
    defaultId: buttons.length - 1,
    cancelId: buttons.length - 1,
    title: 'A retro is still running',
    message: 'Closing the app deletes this retro.',
    detail: offerExport
      ? 'Nothing is saved to disk. Export the cards and scores first if you want to keep them.'
      : 'Nothing is saved to disk, and voting has not opened yet, so there is nothing to export.',
  });

  if (response === buttons.length - 1) return;

  if (offerExport && response === 0) {
    const exported = await exportCsv(window, session);
    if (!exported.ok) return; // a cancelled save cancels the quit
  }

  quitConfirmed = true;
  app.quit();
}

app.on('before-quit', (event) => {
  if (quitConfirmed || !hasUnsavedWork()) return;

  event.preventDefault();
  confirmQuit();
});

app.on('window-all-closed', async () => {
  power.release();
  clearTimeout(expiryHandle);
  await stopServer();
  app.quit();
});
