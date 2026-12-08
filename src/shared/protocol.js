// Message names, shared by the server and the participant client.
//
// Note what is absent: there is no host command here, and there never should
// be. Host actions travel over Electron IPC, so "participants cannot gain host
// controls" holds because the wire has no vocabulary for it.

export const CLIENT = {
  JOIN: 'join',
  CARD_ADD: 'card:add',
  CARD_EDIT: 'card:edit',
  CARD_DELETE: 'card:delete',
  VOTE_SET: 'vote:set',
};

export const SERVER = {
  WELCOME: 'welcome',
  SNAPSHOT: 'snapshot',
  REJECTED: 'rejected',
  ERROR: 'error',
};

/** Why a join was refused. Anything else is a per-command ERROR. */
export const REJECT = {
  BAD_CODE: 'bad_code',
  RATE_LIMITED: 'rate_limited',
  FULL: 'full',
  CLOSED: 'closed',
  NO_SESSION: 'no_session',
  MALFORMED: 'malformed',
};

/** Wording the participant client shows for each refusal. */
export const REJECT_TEXT = {
  [REJECT.BAD_CODE]: 'That code is not right.',
  [REJECT.RATE_LIMITED]: 'Too many tries. Wait a moment.',
  [REJECT.FULL]: 'This session is full — it holds 50 people.',
  [REJECT.CLOSED]: 'This retro has moved on and is no longer taking people.',
  [REJECT.NO_SESSION]: 'There is no retro running yet.',
  [REJECT.MALFORMED]: 'Something went wrong. Reload the page.',
};
