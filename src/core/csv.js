// CSV export. Pure text in, pure text out — the file writing lives in main/.

const HEADER = ['Column', 'Feedback', 'Votes', 'Created At', 'Notes'];

// A leading =, +, - or @ makes Excel and Sheets treat a cell as a formula.
// Only text cells are guarded; Votes is a plain count and stays numeric.
const RISKY_LEAD = /^[=+\-@\t\r]/;

function quote(value) {
  const text = String(value ?? '');
  // RFC 4180: double the quotes, wrap if the cell contains a delimiter.
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

const safeText = (value) => {
  const text = String(value ?? '');
  return quote(RISKY_LEAD.test(text) ? `'${text}` : text);
};

/**
 * @param {Array<{column: string, feedback: string, votes: number,
 *                createdAt: number, note?: string}>} rows
 */
export function toCsv(rows) {
  const lines = [HEADER.map(quote).join(',')];

  for (const row of rows) {
    lines.push([
      safeText(row.column),
      safeText(row.feedback),
      row.votes,
      // ISO 8601 UTC: unambiguous across timezones and lexically sortable.
      new Date(row.createdAt).toISOString(),
      safeText(row.note),
    ].join(','));
  }

  return lines.join('\r\n') + '\r\n';
}

export { HEADER as CSV_HEADER };
