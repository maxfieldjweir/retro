// Keeping the machine awake while a retro is running.
//
// A retro has long quiet stretches — people thinking, someone talking — with
// nobody touching the host's keyboard. Letting the display sleep mid-session
// would drop the screen-share and take the join address with it.

import { powerSaveBlocker } from 'electron';

export function createPowerKeeper() {
  let id = null;

  return {
    /** Idempotent: safe to call on every state change. */
    keepAwake() {
      if (id !== null && powerSaveBlocker.isStarted(id)) return;
      // 'prevent-display-sleep' also prevents suspend, which is what we want;
      // 'prevent-app-suspension' would let the screen go dark.
      id = powerSaveBlocker.start('prevent-display-sleep');
    },

    release() {
      if (id === null) return;
      if (powerSaveBlocker.isStarted(id)) powerSaveBlocker.stop(id);
      id = null;
    },

    get active() {
      return id !== null && powerSaveBlocker.isStarted(id);
    },
  };
}
