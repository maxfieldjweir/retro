# Retrospective: architecture and conventions

Retrospective is an Electron desktop app for running anonymous team
retrospectives. The host runs the app and shares their screen. Participants join
from a browser on the same LAN or VPN by typing a short address and a four-digit
code, with no install, account or name. Session state lives in memory and is
lost when the app closes.

## Two rules behind most decisions

1. Anonymity is built into the data flow. Nobody, including the host, can find
   out who wrote a card. Cards are shuffled when they are revealed, so the order
   they were written in can't hint at who wrote them.
2. The host window is a public screen. It is projected to the room, so it must
   never show anything participants aren't meant to see yet. During Vote it
   shows no vote totals. During Collect it shows no card text unless the host
   has turned sharing on for everyone.

When a UI decision is unclear, check which of these two rules it affects.

## Layout

```
src/core/      Session logic. No I/O, and no imports from outside core.
src/server/    HTTP and WebSocket server that participants connect to.
src/main/      Electron main process: window, app:// protocol, IPC, settings.
src/host/      Electron renderer for the host UI. Never reachable over the network.
src/public/    The participant client, served over HTTP.
src/shared/    Modules that both clients load from the same place on disk.
test/          node:test suites. No test framework dependency.
```

## Core has no side effects

`src/core/` doesn't depend on any transport and has no side effects:

- It has no `node:*` imports, no Electron and no DOM.
- It never calls `Date.now()` or `Math.random()`. The clock and the random
  number generator are passed in, which makes phase, timer and shuffle behaviour
  testable. It also means the logic could move to a cloud server later.
- Commands return `{ ok: true, ... }` or `{ ok: false, error }`. Ordinary
  rejections such as running out of votes, editing someone else's card or acting
  in the wrong phase are returned as errors and never thrown.

Code that needs a socket, a file or a window goes in `server/` or `main/`.

## Host commands use IPC

Host commands travel over Electron IPC and never over the WebSocket. The wire
protocol has no host message type at all, so participants cannot reach host
controls. This holds because of how the app is built, and doesn't depend on a
permission check that someone might forget to write. Keep it that way.

The host UI is served over a custom `app://retro` protocol. ES modules are
blocked by CORS on `file://` origins, so `file://` won't work. Everything lives
on the single origin `app://retro`, which keeps `/host/*` and `/shared/*` on the
same origin. `src/host/` is never mounted on the HTTP server.

## The anonymity boundary

One function decides what each client may see. Everything a participant
receives passes through it, and it has its own test suite.

| Phase               | Own cards | Others' cards           | Totals |
| ------------------- | --------- | ----------------------- | ------ |
| setup               | -         | -                       | -      |
| collect             | full text | left out of the payload | -      |
| collect, sharing on | full text | full text               | -      |
| vote                | full text | full text, shuffled     | hidden |
| discuss             | full text | full text               | shown  |

`authorToken` and `createdAt` are never sent to a participant, in any phase or
setting.

You always receive your own cards. The sharing toggle only controls other
people's cards.

Hidden cards are removed on the server. During a private Collect, `project.js`
drops other people's cards before building the snapshot, so the browser never
has them and can't reveal them by accident. There is no placeholder either.
`columns[].cardCount` counts the cards the reader can't see, which is how
participants can tell others are writing.

### The card-sharing toggle

`session.cardsVisible` is set by the host command `setCardsVisible` and is off
by default. The same switch controls the participants' boards and the host
window, so the shared screen can only show what the room can already read. From
Vote onwards it has no effect, because every card is revealed anyway.

With sharing on, cards appear as they are typed. Someone watching closely could
match a card to whoever just stopped typing, which is why sharing starts off.

## The discussion walkthrough

Discussion doesn't use a single combined ranking. `session.discussable()` goes
through the columns in the order the host arranged them. Within each column the
card with the most votes comes first. Ties go to the earlier card, then the
lower `seq`.

Every card is discussed. Votes set the order and never remove a card from the
list.

So a card with 2 votes in the third column still comes after a card with 0 votes
in the second column.

`discussIndex` is an index into `discussable()`, not into `cards`. `ranked()`
returns the same cards in a single overall order, and the CSV export uses it.

## Voting

A vote can only show support. There are no downvotes, so a card can't have a
negative score. `setVote` takes `1` or `0`. `0` takes a vote back and refunds
it, and any other value is rejected with `bad_value`.

`session.votes` is a `Map<token, Set<cardId>>`. A Set fits because nothing is
stored per vote, and it makes a downvote or a double vote impossible to
represent. Voting again on a card you already voted for does nothing.

`tally(cardId)` returns a plain number: how many people support the card. There
is no up, down or net breakdown anywhere, including the export.

Each participant gets `VOTES_PER_PARTICIPANT` (5) votes. Someone who joins late
still gets all five.

## Phase rules

Phases only move forward, `setup → collect → vote → discuss → ended`, with no
confirmation step. People can still add cards during Vote. A card added then is
inserted at a random position so it looks the same as an early one. Cards can
only be edited during Collect. An author can delete their card during Collect or
Vote, and only while it has no votes.

New participants can join during `setup`, `collect` and `vote`, but not during
`discuss` or `ended`. Someone who is already in the room can always reconnect,
including during Discuss. The server checks for a known token before it checks
the phase, so a participant whose laptop went to sleep isn't locked out of their
own retro.

## Participant client constraints

Participants connect over plain HTTP on a LAN, which browsers don't treat as a
secure context. The client must avoid APIs that only work in secure contexts:

- Use `crypto.getRandomValues`. `crypto.randomUUID` isn't available.
- Don't use `navigator.clipboard` without an `execCommand('copy')` fallback. The
  participant client doesn't copy anything today. The host's *Copy link* button
  uses Electron's `clipboard` in the main process.
- Don't use service workers.

User text is rendered with `textContent` or text nodes. Nothing a participant
typed is ever put into `innerHTML`. See `el()` in `src/shared/dom.js`.

## Conventions

- ES modules are used everywhere except `src/main/preload.cjs`. Preload scripts
  run sandboxed, outside the ESM loader, so that file has to be CommonJS.
- There is no build step. Both clients run the files on disk as they are.
- `ws` is the only runtime dependency. `electron` and `electron-builder` are
  used for development and packaging. A new dependency needs a reason.
- Comments explain why the code does something, especially where a line looks
  arbitrary but prevents a real failure. The `noServer` routing note in
  `httpServer.js` is an example.
- Tests use `node:test` with `node:assert/strict` and run with `npm test`.
- Anonymity tests check the serialised JSON instead of the object. A field can
  hide behind a getter or inside a nested object and still be sent.
- `test/purity.test.js` checks the core rules above automatically. It strips
  comments before checking, so a comment may mention "window" even though the
  code may not use it.

## Visual design

The interface is plain and typographic: plenty of whitespace, one typeface, an
almost monochrome palette, hairline rules and no shadows. Light and dark themes
follow the system setting through `prefers-color-scheme`, and both have been
tested.

There is one accent colour, used sparingly. `--accent` marks only what is live
right now: the card being discussed, a vote you have cast, a running countdown
and focus rings. If it starts appearing on ordinary elements, it stops meaning
anything.

The typeface is bundled with the app. iA Writer Quattro S (SIL OFL 1.1) is in
`src/shared/fonts/`, about 130 KB of woff2 plus the licence. Loading it from a
CDN would fail for participants on a LAN with no internet access, and their
browsers would quietly fall back to a system font. `theme.css` links to the font
files with relative URLs, which lets one stylesheet serve both clients. The URLs
resolve against the stylesheet, so `app://retro/shared/` and `/shared/` each
find their own copy.

Quattro is a duospace font, with some proportional letters, so it gets
`font-kerning: normal`. Don't treat it as a monospace code font.

The host window has no menu bar (`Menu.setApplicationMenu(null)`). The window
is screen-shared, and every item in a default File/Edit/View menu is either
clutter or a way to break a running retro. DevTools still open with F12 and
Ctrl+Shift+I through `before-input-event`, so you don't have to restart the app
in the middle of a retro to get them.

## Notes on a card

During Discuss the host types into a note box under the current card. The host
writes the notes, the whole room sees them, and they go into the CSV. Everyone
should be able to see what is being written down on their behalf.

- `setNote` is a host command. It only works during Discuss and is capped at
  `MAX_NOTE_LENGTH`. The text isn't trimmed, because the host is often in the
  middle of a sentence.
- Notes don't reveal who wrote the card, so they can cross the anonymity
  boundary. The projection still drops `authorToken` as usual.
- Participants only receive notes during Discuss, and a card without a note has
  no note field.
- `csvRows()` includes the note. The Notes column is added after `Created At`,
  so the earlier columns keep their positions.
- Saving is debounced. `noteDraft` in `host/app.js` holds text that has been
  typed but not yet sent, and `render()` puts the focus and caret back
  afterwards. The host UI is rebuilt on every state update, so without this the
  textarea would be replaced while the host is typing in it.

## Host controls

The timer, the export and the end-of-session warning are in `src/main/`. Each
needs something core isn't allowed to use: a real clock, the filesystem or a
native dialog.

- The timer is scheduled in `main.js`. Core records an absolute `endsAt` and an
  `expired` flag. Main sets the `setTimeout` that calls `expireTimer()`,
  broadcasts the change and flashes the taskbar. When the timer runs out, the
  phase stays the same until the host moves on.
- `endsAt` is an absolute time, and each client corrects it using the clock
  offset measured when it joined. Sending the seconds remaining would drift, and
  a late snapshot would visibly reset the room's countdown.
- Export is available from Vote onwards (`canExport`). The file starts with a
  UTF-8 BOM so Excel reads the encoding correctly, and it includes every card.
- Ending the session and quitting the app both offer the export first.
  Cancelling the save cancels the end or quit as well. Ending destroys the only
  copy of the retro, so the warning has to be able to stop it.
- The quit warning is attached to the window's `close` event as well as
  `before-quit`. By the time `before-quit` fires the window has been destroyed,
  and the dialog has nothing to attach to.
- `powerSaveBlocker` only keeps the machine awake while a retro is running. It
  stays off during setup, because the app may sit open all morning before anyone
  joins.

## Known pitfalls

These problems have already been hit and fixed:

- `ws` re-emits the HTTP server's `error` event on any `WebSocketServer`
  attached to it. With no listener there, a port clash becomes an unhandled
  error and kills the process. Both servers now use `noServer` (see the next
  item), so this no longer happens. Keep it in mind before attaching a
  `WebSocketServer` directly to the HTTP server again.
- Two WebSocketServers can't share one HTTP server. Each adds its own `upgrade`
  listener, and the first one to see a request aborts the handshake for any path
  it doesn't handle. Both are created with `noServer`, and `httpServer.js` routes
  upgrades by pathname. This also avoids the error re-emission above.
- `server.close()` waits for idle keep-alive sockets. `close()` calls
  `closeAllConnections()` first, or ending a session hangs for several seconds.
- The WHATWG `URL` parser collapses `%2e%2e` as a dot-segment but leaves `%2f`
  encoded. The static file resolver therefore decodes the path after parsing the
  URL, then checks that the resolved path is still inside its root folder.
- A socket in the CONNECTING state can't send yet, and opening a second socket
  leaves the first one orphaned with its handlers still running.
  `connection.js` waits for the first one instead.
- The client only remembers a code the server accepted. When it remembered the
  last code typed, a typo was retried on every reload and used up rate-limit
  attempts.
- Removing a DOM node loses its focus, caret and selection, even if the node is
  put straight back in the same tick. `render()` must leave a screen's node alone
  when nothing in it has changed, which is what `swap()` in `shared/dom.js` is
  for. That is why the board and the join screen are built once and then updated
  in place.
- Event handlers must capture ids instead of card objects. `refreshVote`
  repaints the vote buttons without rebuilding them, so a handler that closed
  over `card` kept the vote value it was created with. Clicking a cast vote sent
  it again instead of taking it back, and the vote was never refunded.
  `currentVote()` in `board.js` reads the live snapshot at the moment of the
  click.
- `broadcastNow()` must cancel the pending coalesced timer. Otherwise the timer
  fires afterwards and everyone receives a duplicate snapshot.
- An open card editor needs its node to keep `editing="true"` until the next
  paint restores it. Clearing the flag when the editor closes leaves the
  textarea on screen permanently.
- A CSS `display` rule overrides the browser's default style for `[hidden]`. An
  element with `display: flex` and `hidden` set stays visible, and this once
  left a frozen countdown on screen after the timer was cleared. Both clients
  hide elements by setting `.hidden = true`, so `theme.css` forces
  `[hidden] { display: none !important }`.
- Electron's postinstall step may be skipped in restricted environments,
  leaving `node_modules/electron` without a binary. Run
  `node node_modules/electron/install.js` to fix it.

## Packaging

`npm run dist` creates an NSIS installer and a zip in `dist/`. Neither is code
signed, so Windows SmartScreen warns on first run. Code signing is out of scope.

Before changing the packaging, note the following:

- The app reads `src/` from disk at runtime, and packaging puts `src/` inside
  `app.asar`. Both code paths that read it work from inside the archive and have
  been checked against a real build: `fsp.readFile` in `httpServer.js`, and
  `net.fetch(pathToFileURL(...))` in the `app://` handler. If either stops
  working inside the archive, add the files to `asarUnpack`. Don't turn asar
  off.
- `files` in the build config is an allowlist. `test/` and `tools/` are left out
  because they aren't listed. You can confirm this with
  `npx asar list dist/win-unpacked/resources/app.asar`.

The icon is generated. `tools/make-icon.mjs` draws the same mark as
`src/shared/icon.svg` and writes `build/icon.ico` using only `node:zlib`. Run
`npm run icon` if the mark changes. The script only runs at build time, so it
doesn't count as a runtime dependency.

## Where each rule is tested

| Rule | Suite |
| --- | --- |
| Core uses no clock, random number generator or outside import | `test/purity.test.js` |
| Nothing leaks across the anonymity boundary | `test/project.test.js` |
| Phases, columns, participant cap, timer | `test/session.test.js` |
| Adding, editing and deleting cards; reveal order | `test/cards.test.js` |
| Vote budget, refunds, one vote per card, ranking | `test/votes.test.js` |
| Export format and sort order | `test/csv.test.js` |
| Static file resolution, path traversal, upgrade routing, port errors | `test/httpServer.test.js` |
| Network interface ranking and the join address | `test/net.test.js` |
| Join handshake, participant cap and code guessing, over a real socket | `test/join.test.js` |
| Backoff after wrong codes | `test/rateLimit.test.js` |
| Collect over the wire, with two participants at once | `test/collect.test.js` |
| Keyed reconcile, and mounting without detaching | `test/dom.test.js` |
| Reveal, vote budget, hidden totals, late cards | `test/vote.test.js` |
| Ranked order, synced position, reconnecting | `test/discuss.test.js` |
| Countdown, export contents, what ending deletes | `test/hostControls.test.js` |
| Host notes: rules, who sees them, and the export | `test/notes.test.js` |

## Scope: version 1 is same-network only

Private addresses (`192.168.x`, `10.x`, `172.16–31.x`) can't be reached from
outside the LAN, so a participant on a different network can't connect to the
host. That is how IP addressing works and isn't a bug. Version 1 is therefore
for people on the same wifi or office network. Joining from another network is
planned for version 2. The network picker already lists VPN adapters when one is
connected, and because `src/core/` has no side effects, a cloud-hosted version
remains possible.
