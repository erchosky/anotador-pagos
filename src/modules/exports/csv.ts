/**
 * One CSV cell, safe to open in a spreadsheet.
 *
 * Text that begins with `=`, `+`, `-`, `@`, a tab or a carriage return is what
 * Excel, Numbers and LibreOffice evaluate as a formula — `=HYPERLINK(…)` in a
 * payment reference would run when the OWNER opened the file. Such text is
 * prefixed with an apostrophe, which spreadsheets read as "this is text", and
 * quoted. Numbers are formatted from numbers and never pass through that
 * branch, so a negative amount stays a negative amount. `undefined` and `null`
 * are empty cells, never the word "undefined".
 */
export function csvCell(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'number') return value.toString().replace('.', ',');
  const text = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return /[";\n\r\t']/.test(text) || text !== value ? `"${text.replace(/"/g, '""')}"` : text;
}

export function buildCsvText(headers: string[], rows: Array<Array<string | number | null | undefined>>): string {
  const lines = [headers.map(csvCell).join(';'), ...rows.map((row) => row.map(csvCell).join(';'))];
  return `\ufeff${lines.join('\r\n')}\r\n`;
}
