import type { Grid, SheetsPort } from "./port.ts";

/** In-memory SheetsPort used by tests. Mimics how Sheets reads (trimmed) and shifts rows on insert. */
export class MemorySheetsPort implements SheetsPort {
  private tabs = new Map<string, Grid>();

  constructor(initial: Record<string, Grid>) {
    for (const [name, grid] of Object.entries(initial)) {
      this.tabs.set(name, grid.map((r) => [...r]));
    }
  }

  private tab(name: string): Grid {
    const t = this.tabs.get(name);
    if (!t) throw new Error(`Tab "${name}" not found`);
    return t;
  }

  /** Like the Sheets API, leaves out empty cells at the end of a row and empty rows at the end of the tab. */
  async getValues(tab: string): Promise<Grid> {
    const grid = this.tab(tab).map((r) => {
      const row = [...r];
      while (row.length > 0 && row.at(-1) === "") row.pop();
      return row;
    });
    while (grid.length > 0 && grid.at(-1)!.length === 0) grid.pop();
    return grid;
  }

  async insertRowAfter(tab: string, afterRow: number): Promise<void> {
    this.tab(tab).splice(afterRow, 0, []);
  }

  async deleteRow(tab: string, row: number): Promise<void> {
    this.tab(tab).splice(row - 1, 1);
  }

  async updateRange(tab: string, startCell: string, values: Grid): Promise<void> {
    const m = /^([A-Z]+)(\d+)$/.exec(startCell);
    if (!m) throw new Error(`Bad start cell: ${startCell}`);
    const col0 = colToIndex(m[1]!);
    const row0 = Number(m[2]) - 1;
    const grid = this.tab(tab);
    values.forEach((vals, i) => {
      while (grid.length <= row0 + i) grid.push([]);
      const row = grid[row0 + i]!;
      vals.forEach((v, j) => {
        while (row.length <= col0 + j) row.push("");
        row[col0 + j] = v;
      });
    });
  }
}

export function colToIndex(col: string): number {
  let n = 0;
  for (const ch of col) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}
