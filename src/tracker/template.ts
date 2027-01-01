import { writeFile } from "node:fs/promises";
import ExcelJS from "exceljs";
import { STATUSES } from "./parse.ts";

export const TRACKER_HEADER = ["Company", "Role", "Applied", "Status", "What happened / next step", "Date"];

/** The Triage tab's columns, as the JOB SEARCH chat writes them; list_triage finds them by these names. */
export const TRIAGE_COLUMNS = ["Date found", "Company", "Role", "Location", "Source", "Link", "Verdict", "Reason", "Evidence (JD read / title only)", "Closing date", "Status"];

/**
 * The rows of one tracker tab, as README "Expected sheet layout" describes. The Overview counts by whole column
 * (COUNTIF(D:D,...)) and Total adds the rows above it, so no formula names a row that an insert or delete can move:
 * exceljs does not rewrite formula references when rows shift.
 */
function trackerRows(title: string, today: string): (string | ExcelJS.CellFormulaValue)[][] {
  const overviewTop = 6; // row of the first status
  const status = TRACKER_HEADER.indexOf("Status");
  const col = String.fromCharCode(65 + status);
  return [
    [title],
    [`Created ${today} by job-tracker init`],
    [],
    ["Overview"],
    ["Total", { formula: `SUM(B${overviewTop}:B${overviewTop + STATUSES.length - 1})`, result: 0 }],
    ...STATUSES.map((s) => [s, { formula: `COUNTIF(${col}:${col},"${s}")`, result: 0 }]),
    [],
    TRACKER_HEADER,
    [], // the applications block: empty until the first add_application
    ["Not applied yet / watching"],
  ];
}

/** A new tracker workbook: "Full-time placement", "Part-time" and "Triage", ready for the tracker tools. */
export async function trackerTemplate(
  tabs: { "full-time": string; "part-time": string; triage: string },
  today: string
): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.creator = "job-tracker init";
  const titles = { "full-time": "Placement year - applications", "part-time": "Part-time jobs - applications" } as const;
  for (const key of ["full-time", "part-time"] as const) {
    const ws = wb.addWorksheet(tabs[key]);
    const rows = trackerRows(titles[key], today);
    rows.forEach((values, i) => {
      const row = ws.getRow(i + 1);
      values.forEach((v, j) => void (row.getCell(j + 1).value = v));
    });
    ws.getCell("A1").font = { bold: true, size: 14 };
    ws.getCell("A4").font = { bold: true };
    ws.getRow(rows.indexOf(TRACKER_HEADER) + 1).font = { bold: true };
    ws.columns = [24, 36, 12, 16, 48, 12].map((width) => ({ width }));
  }
  const triage = wb.addWorksheet(tabs.triage);
  triage.addRow(TRIAGE_COLUMNS).font = { bold: true };
  triage.columns = TRIAGE_COLUMNS.map(() => ({ width: 18 }));
  return Buffer.from(await wb.xlsx.writeBuffer());
}

/** Create the tracker file. Refuses to overwrite: an existing tracker is never replaced. */
export async function createTracker(file: string, tabs: Parameters<typeof trackerTemplate>[0], today: string): Promise<void> {
  const data = await trackerTemplate(tabs, today);
  try {
    await writeFile(file, data, { flag: "wx" });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "EEXIST") throw new Error(`${file} already exists. init never overwrites a tracker; choose another path.`);
    throw err;
  }
}
