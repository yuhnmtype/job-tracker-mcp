/**
 * Minimal storage interface the tools depend on.
 * The real implementation talks to Google Sheets; tests use an in-memory fake.
 */
export type Grid = string[][];

export interface SheetsPort {
  /** Read a whole tab. With formulas=true, formula cells come back as "=..." text. */
  getValues(tab: string, opts?: { formulas?: boolean }): Promise<Grid>;

  /**
   * Insert one blank row directly AFTER the given 1-based row.
   * The new blank row therefore has number afterRow + 1.
   */
  insertRowAfter(tab: string, afterRow: number): Promise<void>;

  /** Delete one row (1-based). Rows below shift up. */
  deleteRow(tab: string, row: number): Promise<void>;

  /** Write values starting at an A1 cell (e.g. "A18"), inside the given tab. */
  updateRange(tab: string, startCell: string, values: Grid): Promise<void>;
}

/** Quote a tab name for A1 notation, e.g. Full-time placement -> 'Full-time placement'. */
export function quoteTab(tab: string): string {
  return `'${tab.replace(/'/g, "''")}'`;
}

/** Stop a typed value from being interpreted as a formula by USER_ENTERED writes. */
export function sanitizeCell(value: string): string {
  return /^[=+\-@]/.test(value) ? `'${value}` : value;
}
