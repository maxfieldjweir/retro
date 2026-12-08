// Tunables shared by every layer. Kept in core so the server, the Electron main
// process and both clients agree without importing each other.

export const DEFAULT_PORT = 4000;

export const MAX_PARTICIPANTS = 50;
export const VOTES_PER_PARTICIPANT = 5;
export const MAX_CARD_LENGTH = 280;
export const MAX_COLUMN_TITLE = 60;
// Notes capture what the room said about a card, so they get more room than a
// card does — but still a bound, because they travel in every snapshot.
export const MAX_NOTE_LENGTH = 1000;
export const MAX_COLUMNS = 8;

export const DEFAULT_COLUMNS = [
  'What went well',
  "What didn't go well",
  'Areas to improve',
  'What to watch out for',
];

export const PHASES = ['setup', 'collect', 'vote', 'discuss', 'ended'];
