import { join } from "node:path";
import ExcelJS from "exceljs";
import type { Grid } from "../../src/sheets/port.ts";

let n = 0;

/** A new .xlsx file in `folder` holding these grids as plain text cells. */
export async function xlsxFile(folder: string, tabs: Record<string, Grid>): Promise<string> {
  const wb = new ExcelJS.Workbook();
  for (const [name, grid] of Object.entries(tabs)) {
    const ws = wb.addWorksheet(name);
    grid.forEach((row, i) => row.forEach((v, j) => void (v !== "" && (ws.getCell(i + 1, j + 1).value = v))));
  }
  const file = join(folder, `tracker-${++n}.xlsx`);
  await wb.xlsx.writeFile(file);
  return file;
}
