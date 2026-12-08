# Retrospective

A desktop app for running anonymous team retrospectives.

The host runs the app and shares their screen. Participants join from a browser
on the same network or VPN by typing a short address and a four-digit code.
They don't need to install anything or create an account. The retro is kept in
memory and is never saved to disk.

## Features

- Cards are anonymous. The app doesn't record who wrote a card in any form the
  host or participants can see, and cards are shuffled when revealed so their
  order gives nothing away.
- A retro runs in three phases: Collect, Vote and Discuss. The host decides when
  to move on.
- During Collect, each person sees only their own cards. The host can switch on
  "Show everyone's cards" to share them live.
- Each person gets five votes and can give a card at most one. Votes can be
  taken back. Totals stay hidden until voting closes.
- In Discuss, the host steps through every card, column by column, starting
  with the most-voted card in each. The current card is highlighted on every
  screen.
- The host can type notes under each card, and participants see them as they
  are typed.
- Collect and Vote can have a countdown. It is corrected for each device's clock
  and never ends the phase by itself.
- Cards, votes and notes can be exported to CSV.
- The host window is safe to screen-share: it only shows what participants can
  already see.
- Fonts and other assets are bundled, so the app works on networks without
  internet access.
- The light or dark theme follows your system setting.

## How a retro runs

1. Start the app and set up the columns. The defaults are "What went well",
   "What didn't go well", "Areas to improve" and "What to watch out for". You
   can have up to 8.
2. Participants open the address shown in the app and enter the code. Up to 50
   people can join.
3. Everyone writes cards (up to 280 characters each).
4. Open voting. All cards are revealed in a shuffled order and each person
   places their votes. People can still add cards, and a late card goes in at a
   random position so it doesn't stand out.
5. Close voting to start the discussion. Use Previous and Next, or the arrow
   keys, to move through the cards and add notes as you go.
6. Export to CSV, then end the session. Ending it deletes everything.

## Download

Windows builds are on the [Releases](../../releases) page. They are unsigned,
so Windows SmartScreen shows a warning the first time you run one. Click
**More info**, then **Run anyway**.

## Development

You need [Node.js](https://nodejs.org/) 22 or newer.

```powershell
npm install
npm start
```

If Electron reports a missing binary, its install step was skipped. Run this
once:

```powershell
node node_modules/electron/install.js
```

Run the tests:

```powershell
npm test
```

### Building for Windows

```powershell
npm run dist
```

This creates an NSIS installer and a zip in `dist/`. `npm run dist:dir` makes an
unpacked build without the installer. The app icon comes from `npm run icon`;
run it again if you change the mark.

### Project layout

```
src/core/     Session logic, with no I/O
src/server/   HTTP and WebSocket server that participants connect to
src/main/     Electron main process: window, IPC, settings
src/host/     Host interface (not reachable over the network)
src/public/   Participant web client
src/shared/   Code and assets used by both clients
test/         node:test suites
tools/        Build helpers
```

Architecture and conventions are described in [DESIGN.md](DESIGN.md).

## Troubleshooting

If a device can't connect, check that it is on the same network or VPN and that
Windows Firewall allows the app. To see how far a device gets, open `/test` at
the same address. That page checks whether pages load and whether HTTP and
WebSocket connections get through.

If the port is already in use, choose a different one on the host screen. The
default is 4000.

## Credits

The interface uses iA Writer Quattro S by Information Architects, under the SIL
Open Font License 1.1. The font files and the licence are in
`src/shared/fonts/`.
