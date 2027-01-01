import { createHash, randomBytes } from "node:crypto";
import { access, readFile, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import ExcelJS from "exceljs";
import { LOCKED_CODES, replaceFile } from "../fsutil.ts";
import { colToIndex } from "./memorySheets.ts";
import type { Grid, SheetsPort } from "./port.ts";

const sha = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");

/** One cell as the Google store's FORMATTED_VALUE / FORMULA reads would give it, as text. */
function cellText(cell: ExcelJS.Cell, formulas: boolean): string {
  if (cell.isMerged && cell.master !== cell) return ""; // Sheets shows a merged value once, in its top-left cell
  if (cell.type === ExcelJS.ValueType.Formula) return formulas ? `=${cell.formula}` : valueText(cell.result);
  return valueText(cell.value);
}

function valueText(v: unknown): string {
  if (v === null || v === undefined) return "";
  if (v instanceof Date) return v.toISOString().slice(0, 10); // a date typed in Excel; the tracker reads ISO dates
  if (typeof v === "boolean") return v ? "TRUE" : "FALSE";
  if (typeof v !== "object") return String(v);
  const o = v as { richText?: { text: string }[]; text?: unknown; error?: string; result?: unknown };
  if (o.richText) return o.richText.map((r) => r.text).join("");
  if (o.error) return o.error;
  if ("result" in o) return valueText(o.result);
  return valueText(o.text);
}

/** A value written as USER_ENTERED would store it: "=..." a formula, "'..." plain text, a plain number a number. */
function cellValue(v: string): ExcelJS.CellValue {
  if (v === "") return null;
  if (v.startsWith("=")) return { formula: v.slice(1) } as ExcelJS.CellFormulaValue;
  if (v.startsWith("'")) return v.slice(1);
  return /^-?\d+(\.\d+)?$/.test(v) && String(Number(v)) === v ? Number(v) : v;
}

/**
 * SheetsPort over a local .xlsx workbook (exceljs), so the tracker needs no account: keep the file in a synced folder
 * for phone access. Same semantics as the Google store (1-based rows, USER_ENTERED-style writes, "=..." formula text).
 *
 * Every write reads the file again, refuses if its bytes changed since this port last read or wrote it (edited elsewhere,
 * or a sync still running), writes a temp file beside it and renames it over, so a failure never leaves half a file.
 * shortcut: the guard is per port, not per tool call; two tool calls writing at the same moment in one server are not
 * serialised. MCP clients run tools one at a time in practice; add a queue if that changes.
 */
export class XlsxSheetsPort implements SheetsPort {
  /** Hash of the bytes this port last read or wrote; null until the first read. */
  private seen: string | null = null;

  constructor(
    readonly file: string,
    /** Injectable for tests: how the temp file is moved over the tracker. */
    private readonly move: typeof rename = rename
  ) {}

  private async load(): Promise<{ wb: ExcelJS.Workbook; hash: string }> {
    let bytes: Buffer;
    try {
      bytes = await readFile(this.file);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === "ENOENT") {
        throw new Error(`No tracker file at ${this.file}. Create one with \`node dist/cli.mjs init --data "${this.file}"\`, or correct JOB_TRACKER_DATA.`);
      }
      if (LOCKED_CODES.has(code ?? "")) throw new Error(`The tracker file ${this.file} is locked by another program. Close it in Excel and try again.`);
      throw err;
    }
    const wb = new ExcelJS.Workbook();
    try {
      await wb.xlsx.load(bytes as unknown as ExcelJS.Buffer);
    } catch (err) {
      throw new Error(`${this.file} could not be read as an .xlsx workbook: ${(err as Error).message}`);
    }
    return { wb, hash: sha(bytes) };
  }

  private sheet(wb: ExcelJS.Workbook, tab: string): ExcelJS.Worksheet {
    const ws = wb.getWorksheet(tab);
    if (!ws) {
      const known = wb.worksheets.map((w) => w.name).join(", ") || "none";
      throw new Error(`Tab "${tab}" not found in ${this.file}. Tabs found: ${known}.`);
    }
    return ws;
  }

  /** Excel keeps "~$<name>" beside a workbook it has open. On macOS and Linux it holds no lock, so this is the only sign. */
  private async openInExcel(): Promise<boolean> {
    return access(join(dirname(this.file), `~$${basename(this.file)}`)).then(
      () => true,
      () => false
    );
  }

  private async change(tab: string, edit: (ws: ExcelJS.Worksheet) => void): Promise<void> {
    const locked = `The tracker file ${this.file} is open in Excel (or another program). Close it and try again; nothing was written.`;
    if (await this.openInExcel()) {
      throw new Error(`${locked} (If Excel is already closed, delete the leftover "~$${basename(this.file)}" file beside it.)`);
    }
    const { wb, hash } = await this.load();
    if (this.seen !== null && hash !== this.seen) {
      throw new Error(`The tracker changed since it was read (edited elsewhere, or still syncing): nothing was written. Read it again and repeat the change.`);
    }
    edit(this.sheet(wb, tab));
    wb.calcProperties.fullCalcOnLoad = true; // exceljs does not calculate; Excel and Sheets recalculate on open
    const data = Buffer.from(await wb.xlsx.writeBuffer());
    const tmp = join(dirname(this.file), `.${basename(this.file)}.${process.pid}-${randomBytes(4).toString("hex")}.tmp`);
    await writeFile(tmp, data, { flag: "wx" });
    try {
      await replaceFile(tmp, this.file, this.move);
    } catch (err) {
      await rm(tmp, { force: true });
      if (LOCKED_CODES.has((err as NodeJS.ErrnoException).code ?? "")) throw new Error(locked);
      throw err;
    }
    this.seen = sha(data);
  }

  async getValues(tab: string, opts: { formulas?: boolean } = {}): Promise<Grid> {
    const { wb, hash } = await this.load();
    const ws = this.sheet(wb, tab);
    this.seen = hash;
    const grid: Grid = [];
    for (let r = 1; r <= ws.rowCount; r++) {
      const row = ws.getRow(r);
      const cells: string[] = [];
      for (let c = 1; c <= row.cellCount; c++) cells.push(cellText(row.getCell(c), opts.formulas === true));
      while (cells.length > 0 && cells.at(-1) === "") cells.pop(); // Sheets trims empty cells at the end of a row
      grid.push(cells);
    }
    while (grid.length > 0 && grid.at(-1)!.length === 0) grid.pop();
    return grid;
  }

  async insertRowAfter(tab: string, afterRow: number): Promise<void> {
    // No inherited style: after the header row that would make the first application bold.
    await this.change(tab, (ws) => void ws.insertRow(afterRow + 1, [], "n"));
  }

  async deleteRow(tab: string, row: number): Promise<void> {
    await this.change(tab, (ws) => void ws.spliceRows(row, 1));
  }

  async updateRange(tab: string, startCell: string, values: Grid): Promise<void> {
    const m = /^([A-Z]+)(\d+)$/.exec(startCell);
    if (!m) throw new Error(`Bad start cell: ${startCell}`);
    const col0 = colToIndex(m[1]!) + 1;
    const row0 = Number(m[2]);
    await this.change(tab, (ws) =>
      values.forEach((vals, i) => vals.forEach((v, j) => void (ws.getCell(row0 + i, col0 + j).value = cellValue(v))))
    );
  }
}
