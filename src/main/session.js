// Session lifecycle for the main process.
//
// Owns the one live Session, hands the hub a getter for it, and pushes the host
// projection to the window whenever anything changes. All the rules live in
// core; this file is wiring.

import { Session } from '../core/session.js';
import { projectForHost } from '../core/project.js';

export function createSessionHost({ onChange }) {
  /** @type {Session | null} */
  let session = null;

  /** Transient notices for the host window, cleared once shown. */
  let notice = null;

  const publish = () => onChange();

  function create(columns) {
    session = new Session({
      now: () => Date.now(),
      random: () => Math.random(),
      ...(columns?.length ? { columns } : {}),
    });
    notice = null;
    publish();
    return session;
  }

  return {
    get session() {
      return session;
    },

    getSession: () => session,

    create,

    /** Host projection plus anything the window needs that is not in core. */
    view() {
      if (!session) return null;
      return { ...projectForHost(session), notice };
    },

    clearNotice() {
      notice = null;
      publish();
    },

    /** Runs a core command and republishes. Returns the core result verbatim. */
    run(name, ...args) {
      if (!session) return { ok: false, error: 'no_session' };

      const command = session[name];
      if (typeof command !== 'function') return { ok: false, error: 'unknown_command' };

      const result = command.apply(session, args);

      // The empty-board warning is the one thing the host must be told about
      // that is not visible in the projection itself.
      if (result.ok && result.warning) notice = result.warning;

      if (result.ok) publish();
      return result;
    },

    end() {
      if (!session) return { ok: false, error: 'no_session' };
      const result = session.end();
      publish();
      return result;
    },

    discard() {
      session = null;
      notice = null;
      publish();
    },
  };
}
