// Host preferences only — port and chosen network address.
// Session data is never written to disk, in any phase, by design.

import fsp from 'node:fs/promises';
import path from 'node:path';

import { DEFAULT_PORT } from '../core/constants.js';

const DEFAULTS = { port: DEFAULT_PORT, address: null };

export function createSettings(userDataDir) {
  const file = path.join(userDataDir, 'settings.json');
  let cache = { ...DEFAULTS };

  async function load() {
    try {
      const raw = await fsp.readFile(file, 'utf8');
      const parsed = JSON.parse(raw);
      cache = {
        port: Number.isInteger(parsed.port) && parsed.port > 0 && parsed.port < 65536
          ? parsed.port
          : DEFAULTS.port,
        address: typeof parsed.address === 'string' ? parsed.address : null,
      };
    } catch {
      cache = { ...DEFAULTS }; // missing or corrupt: fall back silently
    }
    return cache;
  }

  async function save(patch) {
    cache = { ...cache, ...patch };
    try {
      await fsp.writeFile(file, JSON.stringify(cache, null, 2), 'utf8');
    } catch {
      // A read-only profile shouldn't stop a retro from running.
    }
    return cache;
  }

  return { load, save, get: () => ({ ...cache }) };
}
