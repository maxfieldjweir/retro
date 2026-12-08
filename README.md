# Retrospective

Anonymous team retrospectives, hosted from your desktop. You run the app; everyone
else joins from a browser on the same network. Nothing to install for them, no
accounts, no names, and nothing written to disk.

## Running it

```
npm install
npm start
```

If Electron reports a missing binary, its postinstall step was skipped — run
`node node_modules/electron/install.js` once.

```
npm test
```

## Building for Windows

```
npm run dist
```

Produces an installer and a zip in `dist/`. Both are **unsigned**, so Windows
shows a SmartScreen warning the first time someone runs them — *More info*, then
*Run anyway*. Signing is out of scope.

The app icon is generated from the same mark as the in-app one; run `npm run
icon` if you change it.

## Current state: milestone (f), a whole retro

All three phases run. The host sets up columns, starts collecting, opens voting
and then closes it to discuss.

During Collect everyone sees only their own cards by default — the column counts
show that others are writing without showing what. The host can flip **Show
everyone's cards** to share them live with the whole room, which also reveals
them on the host window; nobody is ever told who wrote what.

Opening voting reveals every card, shuffled, and gives each person five votes.
Votes are support only — there is no way to vote something down — and one per
card, so nobody can pile them all onto a favourite. Taking a vote back returns
it. Counts stay hidden until the host closes voting. Writing stays open
throughout, and a card added during voting is slipped in at a random position so
it does not stand out as late.

Closing voting produces the walkthrough: column by column in the order you
arranged them, the best supported card first within each. Every card is
discussed — votes decide the order, not whether a card makes the cut. The host
steps through with Previous and Next or the arrow keys, and the card under
discussion is highlighted on everyone's screen at once.

Under each card the host has a note box for writing down what the room decided.
Those notes appear on everyone's screen as they are typed, and go out with the
CSV export.

The host can put an optional countdown on Collect or Vote, visible to everyone
and corrected for each device's clock; when it runs out the host is told and the
taskbar flashes, but the retro does not move on by itself. From Vote onwards the
cards and scores can be exported to CSV. Ending the session deletes everything,
so the warning offers the export first, and closing the app mid-retro asks before
it takes the cards with it. The machine is kept awake while a retro is running.

The interface is deliberately plain: one typeface, a near-monochrome palette and
a single accent used only for whatever is live at that moment. It follows your
system light or dark setting. The typeface — iA Writer Quattro, SIL Open Font
License — is bundled rather than loaded from the internet, because participants
may be on a network with no route out.

Every milestone is done.

A standalone network diagnostic lives at `/test` on the same address — it checks
page load, an HTTP probe and a WebSocket, which is useful when a device cannot
connect and you want to know how far it gets.

Architecture and conventions are in [CLAUDE.md](CLAUDE.md).

## Credits

The interface is set in **iA Writer Quattro S** by Information Architects, used
under the SIL Open Font License 1.1. The font files and the licence are in
`src/shared/fonts/`.
