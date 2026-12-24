/** A spreadsheet runs a cell that starts like a formula, so a bill title could do harm. A leading ' makes it plain text. */
const cell = (v: string | null | undefined) => {
  const s = (v ?? '').replace(/\r\n?/g, '\n');
  return '"' + (/^\s*[=+\-@\uFF1D\uFF0B\uFF0D\uFF20|]/.test(s) || /^[\t\n]/.test(s) ? "'" + s : s).replaceAll('"', '""') + '"';
};

/** The mark at the start tells Excel that the file is UTF-8, so ₹ and Indian names open correctly. */
export const toCsv = (rows: (string | null | undefined)[][]) => '\uFEFF' + rows.map(r => r.map(cell).join(',') + '\r\n').join('');
/** 10050 paise is "100.50", for adding up in a spreadsheet. */
export const csvAmount = (paise: number) => (paise / 100).toFixed(2);
