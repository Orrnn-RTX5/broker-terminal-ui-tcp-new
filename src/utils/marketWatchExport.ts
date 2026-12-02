export interface MarketWatchExportResult {
  destination: 'clipboard' | 'download' | 'failed';
  symbolCount: number;
  columnCount: number;
  fileName: string;
  csv: string;
}

/**
 * Neutralizes spreadsheet formula injection (CWE-1236) on untrusted cell values
 * starting with optional leading whitespace followed by `=`, `+`, `-`, `@`,
 * `\t`, or `\r` (or leading `\t`/`\r`), while preserving nullish values, numeric
 * values (including negative numbers such as `-12.34`), pure negative numeric
 * strings (such as `"-0.42"`), and lone `-` placeholders.
 */
export const neutralizeSpreadsheetFormula = (value: unknown): string => {
  if (value === null || value === undefined) return '';
  if (typeof value === 'number') {
    return String(value);
  }
  const text = String(value);
  if (/^ *- *$/u.test(text)) return text;
  if (/^-\d+(?:\.\d+)?$/u.test(text)) return text;
  return /^\s*[=+\-@\t\r]/u.test(text) ? `'${text}` : text;
};

/**
 * Neutralizes spreadsheet formula injection and applies RFC-4180 CSV quoting.
 */
export const escapeCsvCell = (value: unknown): string => {
  const text = neutralizeSpreadsheetFormula(value);
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
};

/**
 * Collapses embedded tab/CR/LF delimiters into single spaces, trims, and
 * neutralizes spreadsheet formula injection for clipboard TSV cells.
 */
export const escapeTsvCell = (value: unknown): string => neutralizeSpreadsheetFormula(
  String(value ?? '')
    .replace(/[\t\r\n]+/g, ' ')
    .trim(),
);

/**
 * Starts a browser CSV download and releases its temporary DOM and object-URL
 * resources whether the click succeeds or throws.
 */
export const downloadMarketWatchCsv = (csv: string, fileName: string): void => {
  let anchor: HTMLAnchorElement | null = null;
  let url: string | null = null;
  let clickCompleted = false;

  try {
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    url = URL.createObjectURL(blob);
    anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = fileName;
    document.body.appendChild(anchor);
    anchor.click();
    clickCompleted = true;
  } finally {
    anchor?.remove();
    if (url) {
      const objectUrl = url;
      if (clickCompleted) {
        // Revoke on the next task so the browser can consume the click first.
        window.setTimeout(() => URL.revokeObjectURL(objectUrl), 0);
      } else {
        URL.revokeObjectURL(objectUrl);
      }
    }
  }
};
