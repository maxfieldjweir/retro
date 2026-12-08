// Writing the retro out to a file.
//
// The CSV itself is built in core; this only decides where it lands.

import fsp from 'node:fs/promises';

import { dialog } from 'electron';

import { toCsv } from '../core/csv.js';

/** retrospective-2026-09-22-1430.csv */
function defaultName(now = new Date()) {
  const pad = (value) => String(value).padStart(2, '0');

  return [
    'retrospective-',
    now.getFullYear(), '-', pad(now.getMonth() + 1), '-', pad(now.getDate()),
    '-', pad(now.getHours()), pad(now.getMinutes()),
    '.csv',
  ].join('');
}

/** Nothing worth exporting before the cards have been revealed and voted on. */
export const canExport = (session) =>
  Boolean(session) && ['vote', 'discuss'].includes(session.phase);

/**
 * Asks where to save, then writes the file.
 *
 * @returns {Promise<{ok: true, filePath: string} | {ok: false, error: string}>}
 */
export async function exportCsv(window, session) {
  if (!canExport(session)) return { ok: false, error: 'too_early' };

  const { canceled, filePath } = await dialog.showSaveDialog(window, {
    title: 'Export retrospective',
    defaultPath: defaultName(),
    filters: [{ name: 'CSV', extensions: ['csv'] }],
  });

  if (canceled || !filePath) return { ok: false, error: 'cancelled' };

  try {
    // A BOM, so Excel reads it as UTF-8 rather than guessing the codepage and
    // mangling anything that isn't ASCII.
    await fsp.writeFile(filePath, `﻿${toCsv(session.csvRows())}`, 'utf8');
    return { ok: true, filePath };
  } catch (err) {
    return { ok: false, error: 'write_failed', message: err.message };
  }
}
