# Retrospective — architecture and conventions

An Electron desktop app for running anonymous team retrospectives. The host runs
the app and screen-shares it; participants join from any browser on the same LAN
or VPN by typing a short address and a four-digit code. No installs, no accounts,
no names. Session state lives in memory and dies with the app.

## Two properties that shape everything

1. **Anonymity is structural, not cosmetic.** Nobody — including the host — ever
   learns who wrote a card. Cards are shuffled at reveal so creation order cannot
   hint at authorship.
2. **The host window is a public screen.** It is being projected to the room, so
   it must never render anything participants aren't meant to see yet: no vote
   totals during Vote, and no card text during Collect unless the host has
   deliberately turned sharing on for everyone.

When in doubt about a UI decision, ask which of these it touches.

## Layout

```
src/core/      Pure session logic. No I/O, no imports outside core.
src/server/    HTTP + WebSocket server the participants reach.
src/main/      Electron main process: window, app:// protocol, IPC, settings.
src/host/      Electron renderer — the host UI. Never reachable over the network.
src/public/    The participant client, served over HTTP.
src/shared/    Modules loaded by BOTH clients from one place on disk.
test/          node:test suites. No test framework dependency.
```

## Core is pure

`src/core/` is transport-agnostic and side-effect free:

- no `node:*` imports, no Electron, no DOM;
- no `Date.now()` and no `Math.random()` — the clock and RNG are **injected**,
  which is what makes phase, timer and shuffle behaviour testable and keeps the
  door open to moving this to a cloud server later;
- commands return `{ ok: true, ... }` or `{ ok: false, error }`. They do not
  throw for ordinary rejections (out of votes, not your card, wrong phase).

Anything that needs a socket, a file or a window belongs in `server/` or `main/`.

## The host is privileged by construction

Host commands travel over **Electron IPC**, never over the WebSocket. There is no
host message type on the wire at all, so "participants can never gain host
controls" is a property of the architecture rather than a check somebody could
forget to write. Keep it that way.

The host UI is served over a custom `app://retro` protocol rather than `file://`,
because ES modules are blocked by CORS on `file://` origins. Everything is on the
single origin `app://retro` so that `/host/*` and `/shared/*` are same-origin.
`src/host/` is never mounted on the HTTP server.

## The anonymity boundary

One function decides what each client is allowed to see. Everything a participant
receives goes through it, and it gets its own test suite.

| Phase              | Own cards | Others' cards       | Totals |
| ------------------ | --------- | ------------------- | ------ |
| setup              | —         | —                   | —      |
| collect            | full text | **absent entirely** | —      |
| collect, sharing on| full text | full text           | —      |
| vote               | full text | full text, shuffled | hidden |
| discuss            | full text | full text           | shown  |

`authorToken` and `createdAt` never cross the wire to a participant, in any phase,
whatever the host has chosen.

**Your own cards always reach you.** The sharing toggle governs other people's
cards only; it never hides your own from you.

**Hidden means absent, not filtered client-side.** During a private Collect,
other people's cards are dropped in `project.js` and never enter the snapshot, so
there is nothing in the browser to reveal by accident. There is no placeholder:
activity shows through `columns[].cardCount`, which counts cards the reader
cannot see.

### The card-sharing toggle

`session.cardsVisible` is a host command (`setCardsVisible`), off by default. One
switch governs both the participants' boards and the host window, so the shared
screen can never show something the room cannot already read. It is meaningless
from Vote onwards, where everything is revealed regardless.

Trade-off worth remembering: with sharing on, cards appear as they are typed, so
someone watching closely can associate a card with whoever just stopped typing.
Off is the default for that reason.

## The discussion walkthrough

Discussion does **not** use one combined ranking. `session.discussable()` walks
column by column in the order the host arranged them, best supported first
within each column, ties to the earlier card then the lower `seq`.

**Every card is discussed.** Votes rank them; they do not filter them.

So a 2-vote card in the third column still comes after a 0-vote card in the
second: columns are walked in order, votes rank within them.

`discussIndex` indexes into `discussable()`, not `cards`. `ranked()` is the same
set ordered globally rather than per column, which is what the CSV uses.

## Voting

Votes are **support only**. There is no downvote and no score to be negative:
`setVote` takes `1` or `0`, where `0` takes a vote back and refunds it, and
anything else is `bad_value`.

`session.votes` is a `Map<token, Set<cardId>>` rather than a map of values. That
is deliberate: with nothing to store per vote, a Set makes "voted down" and
"voted twice" unrepresentable rather than merely unused. Pressing an existing
vote again is a no-op, not a second vote.

`tally(cardId)` returns a **plain number** — how many people support the card.
There is no up/down/net breakdown anywhere, including the export.

Each participant gets `VOTES_PER_PARTICIPANT` (5). A late joiner gets the full
five however late they arrive.

## Rules of the phases

Phases move **forward only**: `setup → collect → vote → discuss → ended`, with no
confirmation step. Collecting stays open during Vote; a card added then is spliced
in at a *random* index so it is indistinguishable from an early one. Editing is
Collect-only. A card can be deleted by its author only while it has zero votes.
**Newcomers** may join in `setup`, `collect` and `vote`, never in `discuss` or
`ended`. Someone **already in the room may always reconnect**, including during
Discuss — the known-token check deliberately runs before the phase gate, or a
slept laptop would eject a participant from their own retro.

## Participant client constraints

Participants arrive over **plain HTTP on a LAN**, which is not a secure context.
The client must therefore avoid secure-context-only APIs:

- `crypto.getRandomValues`, **not** `crypto.randomUUID`;
- `navigator.clipboard` only with an `execCommand('copy')` fallback;
- no service workers.

User text is rendered with `textContent` / text nodes. `innerHTML` is never used
on anything a participant typed — see `el()` in `src/shared/dom.js`.

## Conventions

- ES modules everywhere. The one exception is `src/main/preload.cjs`, which must
  be CommonJS because preload scripts run sandboxed, outside the ESM loader.
- No build step. What is on disk is what runs, in both clients.
- Dependencies stay minimal: `ws` at runtime, `electron` for development.
  Adding a third needs a reason.
- Comments explain *why*, especially where something looks arbitrary but is
  guarding a real failure (see the `wss.on('error')` note in `httpServer.js`).
- Tests use `node:test` + `node:assert/strict`, run with `npm test`.
- Anonymity tests assert on the **serialised JSON**, not the object, because a
  field can hide behind a getter or a nested object and still reach the wire.
- `test/purity.test.js` enforces the core rules above mechanically. It strips
  comments first, so prose may say "window" where code may not.

## Design

Pared back and typographic: generous whitespace, one typeface, a near-monochrome
palette, hairline rules, **no shadows anywhere**. Light and dark follow the
system setting via `prefers-color-scheme`; both are tested, not assumed.

**One accent, spent sparingly.** `--accent` marks only what is live right now:
the card under discussion, a vote you have cast, a running countdown, focus
rings. If it starts appearing on ordinary furniture, it has stopped meaning
anything.

**The typeface is vendored, not fetched.** iA Writer Quattro S (SIL OFL 1.1) in
`src/shared/fonts/`, ~136 KB of woff2 plus the licence. A CDN would silently
fall back to a system font for participants on a LAN with no route out, which
would quietly undo the whole design. `theme.css` references the files
**relatively**, which is what lets one stylesheet serve both clients: the URLs
resolve against the stylesheet, so `app://retro/shared/` and `/shared/` each
find their own copy.

Quattro is *duospace*, not monospace — some letters are proportional — so it
gets `font-kerning: normal` rather than being treated as a code face.

**No menu bar on the host window.** `Menu.setApplicationMenu(null)`: the window
is screen-shared, and every item in a default File/Edit/View menu is either
noise or a way to break a running retro. Devtools stay on F12 and
Ctrl+Shift+I through `before-input-event`, because a retro that is already
running is not the moment to restart the app.

## Notes on a card

During Discuss the host types into a note box under the card in hand. Notes are
**host-authored and shown to the whole room** — everyone should see what is
being taken down on their behalf — and they go into the CSV.

- `setNote` is a host command, Discuss-only, capped at `MAX_NOTE_LENGTH`. Text
  is **not** trimmed: the host is often mid-sentence.
- Notes say nothing about who wrote the card, so they cross the anonymity
  boundary safely. The projection still drops `authorToken` as always.
- A note reaches a participant only in Discuss, and the field is left off a card
  that has none.
- `csvRows()` carries the note and **Notes is appended** to the CSV, after
  `Created At`, so the earlier columns keep their positions.
- Saving is debounced. `noteDraft` in `host/app.js` holds what has been typed
  but not yet sent, and `render()` restores focus and caret afterwards —
  otherwise the host's own keystroke tears the textarea out from under them,
  because the host UI rebuilds wholesale on every state push.

## Host controls

The timer, the export and the end-of-session warning live in `src/main/`,
because each needs something core is not allowed to touch: a real clock, the
filesystem, a native dialog.

- **The timer is scheduled in `main.js`, not core.** Core records an absolute
  `endsAt` and an `expired` flag; main sets the `setTimeout` that fires
  `expireTimer()`, broadcasts, and flashes the taskbar. Expiring never advances
  the phase — the host decides when to move on.
- **`endsAt` is absolute, and every client corrects it** against the clock
  offset measured at join. Sending "seconds remaining" would drift, and a late
  snapshot would visibly reset the room's countdown.
- **Export is offered from Vote onwards** (`canExport`), writes a UTF-8 BOM so
  Excel does not guess the codepage, and includes every card.
- **End and Quit both offer the export first, and a cancelled save cancels the
  action.** Ending destroys the only copy of the retro, so the warning must not
  be a formality.
- **The quit guard hangs off the window's `close` event**, not only
  `before-quit`: by the time that fires the window is destroyed and the warning
  has nothing to attach to.
- **`powerSaveBlocker` runs only while a retro is running**, not during setup —
  the app may sit open all morning before anyone joins.

## Gotchas already paid for

- **`ws` re-emits the HTTP server's `error` event on the `WebSocketServer`.**
  Without a listener there, a port clash becomes an unhandled error and kills the
  process. `createServer` attaches a deliberate no-op handler.
- **`server.close()` waits on idle keep-alive sockets.** `close()` calls
  `closeAllConnections()` first, or ending a session hangs for seconds.
- **WHATWG `URL` collapses `%2e%2e` as a dot-segment but leaves `%2f` encoded.**
  The static resolver therefore decodes *after* URL parsing and then verifies the
  resolved path is still inside its root.
- **Two WebSocketServers cannot share one HTTP server.** Each adds its own
  `upgrade` listener, and the first to see a request aborts the handshake for
  any path it does not handle itself. Both are `noServer` and `httpServer.js`
  routes upgrades by pathname. This also removes the ws error re-emission above.
- **A socket that is CONNECTING is not ready to send on**, but opening a second
  one orphans the first with its handlers still live. `connection.js` waits.
- **The client remembers only a code the server accepted.** Remembering the last
  code *typed* meant a typo was retried on every reload, burning rate-limit
  attempts.
- **Detaching a DOM node drops focus, caret and selection** even if it goes
  straight back in the same tick. `render()` must therefore leave a screen node
  alone when it has not changed — hence `swap()` in `shared/dom.js`. This is why
  the board and the join screen are built once and updated in place.
- **Event handlers must capture ids, not card objects.** `refreshVote` repaints
  the vote buttons without rebuilding them, so a handler closed over `card`
  keeps the vote value it was built with. Clicking a cast vote then re-sent it
  instead of taking it back, and the refund never happened. See `currentVote()`
  in `board.js`: read the live snapshot at click time.
- **`broadcastNow()` must cancel the pending coalesced timer**, or it fires
  afterwards and sends everyone a duplicate snapshot.
- **An open card editor needs the node to stay marked `editing="true"`** until
  the next paint restores it. Clearing that flag when the editor closes leaves
  the textarea on screen for good.
- **A CSS `display` rule beats the browser's default for `[hidden]`.** A
  `display: flex` element with `hidden` set stays on screen — a cleared timer
  left a frozen countdown visible. `theme.css` forces `[hidden] { display: none
  !important }` because both clients hide things by setting `.hidden = true`.
- **Electron's postinstall may be skipped** in restricted environments, leaving
  `node_modules/electron` without a binary. Fix with
  `node node_modules/electron/install.js`.

## Packaging

`npm run dist` produces an NSIS installer and a zip in `dist/`, both unsigned —
code signing is out of scope, so Windows SmartScreen will warn on first run.

Two things about packaging are worth knowing before changing anything here:

- **The app reads `src/` from disk at runtime**, and packaging puts it inside
  `app.asar`. Both paths through it work and are verified against a real build:
  `fsp.readFile` in `httpServer.js`, and `net.fetch(pathToFileURL(...))` in the
  `app://` handler. If either ever stops resolving inside the archive, the fix
  is `asarUnpack` rather than turning asar off.
- **`files` in the build config is an allowlist.** `test/` and `tools/` are
  excluded by not being listed; confirm with
  `npx asar list dist/win-unpacked/resources/app.asar`.

The icon is generated, not committed blind: `tools/make-icon.mjs` draws the same
mark as `src/shared/icon.svg` and writes `build/icon.ico` using only `node:zlib`.
Run `npm run icon` if the mark changes. It is a build-time asset, so it does not
count against the two-runtime-dependency budget.

## Where the invariants are tested

| Promise | Suite |
| --- | --- |
| Core takes no clock, RNG or outside import | `test/purity.test.js` |
| Nothing leaks across the anonymity boundary | `test/project.test.js` |
| Phases, columns, cap, timer | `test/session.test.js` |
| Add / edit / delete rules and reveal ordering | `test/cards.test.js` |
| Vote budget, refunds, one-per-card, ranking | `test/votes.test.js` |
| Export format and sort order | `test/csv.test.js` |
| Join handshake, cap and code guessing, over a real socket | `test/join.test.js` |
| Backoff after wrong codes | `test/rateLimit.test.js` |
| Collect over the wire, two participants at once | `test/collect.test.js` |
| Keyed reconcile and mount-without-detaching | `test/dom.test.js` |
| Reveal, budget, hidden totals, late cards | `test/vote.test.js` |
| Ranked order, synced position, reconnecting | `test/discuss.test.js` |
| Countdown, export contents, what ending destroys | `test/hostControls.test.js` |
| Host notes: rules, who sees them, and the export | `test/notes.test.js` |

## Milestones

(a) connectivity test ✅ · (b) core logic + tests ✅ · (c) join + onboarding ✅ ·
(d) Collect ✅ · (e) Vote ✅ · (f) Discuss ✅ · (g) host controls ✅ · (h) design polish ✅ ·
(i) Windows build ✅

All nine are done. Each one ran before the next began.

## Scope decision: v1 is same-network only

Private addresses (`192.168.x`, `10.x`, `172.16–31.x`) are not routable beyond
the LAN, so a participant on a different network cannot reach the host — this is
how IP works, not a bug to fix. v1 therefore targets people on the same wifi or
office network. Cross-network joining is deferred to v2; the interface picker
already surfaces VPN adapters if one is connected, and the purity of `src/core/`
is what keeps a cloud-hosted option open.
