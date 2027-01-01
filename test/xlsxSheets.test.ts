import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import ExcelJS from "exceljs";
import { runCli } from "../src/cli.ts";
import { XlsxSheetsPort } from "../src/sheets/xlsxSheets.ts";
import { runAddApplication } from "../src/tools/addApplication.ts";
import { parseTab } from "../src/tracker/parse.ts";
import { createTracker } from "../src/tracker/template.ts";
import { makeDeps, PART_TIME, TEST_CONFIG } from "./fixtures/sampleTracker.ts";
import { xlsxFile } from "./helpers/xlsxFile.ts";

const TABS = { ...TEST_CONFIG.tabs, triage: TEST_CONFIG.triageTab };
const busy = async () => {
  throw Object.assign(new Error("EBUSY: resource busy or locked"), { code: "EBUSY" });
};

describe("XlsxSheetsPort", () => {
  let dir: string;
  before(async () => void (dir = await mkdtemp(join(tmpdir(), "jt-xlsx-"))));
  after(() => rm(dir, { recursive: true, force: true }));

  it("stores values as USER_ENTERED would: formulas, '-quoted text, numbers", async () => {
    const port = new XlsxSheetsPort(await xlsxFile(dir, { T: [["a"]] }));
    await port.getValues("T");
    await port.updateRange("T", "A2", [["'=HYPERLINK(1)", "5", "007", "=2*3", "12 Nov"]]);
    assert.deepEqual((await port.getValues("T", { formulas: true }))[1], ["=HYPERLINK(1)", "5", "007", "=2*3", "12 Nov"]);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.readFile(port.file);
    const row = wb.getWorksheet("T")!.getRow(2);
    assert.deepEqual([row.getCell(1).value, row.getCell(2).value, row.getCell(3).value], ["=HYPERLINK(1)", 5, "007"]);
    assert.deepEqual(row.getCell(4).value, { formula: "2*3" });
  });

  it("reads a date typed in Excel as YYYY-MM-DD, and a formula's saved result without formulas", async () => {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet("T");
    ws.getCell("A1").value = new Date(Date.UTC(2026, 10, 5));
    ws.getCell("B1").value = { formula: "1+1", result: 2 };
    const file = join(dir, "dates.xlsx");
    await wb.xlsx.writeFile(file);
    assert.deepEqual(await new XlsxSheetsPort(file).getValues("T"), [["2026-11-05", "2"]]);
  });

  it("says how to create a missing tracker file", async () => {
    await assert.rejects(new XlsxSheetsPort(join(dir, "missing.xlsx")).getValues("T"), /No tracker file at .*missing\.xlsx\. Create one with `node dist\/cli\.mjs init --data/);
  });

  it("refuses to write a file that changed since it was read, and keeps the other change", async () => {
    const file = await xlsxFile(dir, { T: [["a"]] });
    const port = new XlsxSheetsPort(file);
    await port.getValues("T");
    const other = new XlsxSheetsPort(file);
    await other.getValues("T");
    await other.updateRange("T", "B1", [["edited elsewhere"]]);
    await assert.rejects(port.updateRange("T", "C1", [["mine"]]), /The tracker changed since it was read \(edited elsewhere, or still syncing\): nothing was written/);
    assert.deepEqual(await port.getValues("T"), [["a", "edited elsewhere"]]);
    await port.updateRange("T", "C1", [["mine"]]); // after reading again it may write
    assert.deepEqual(await port.getValues("T"), [["a", "edited elsewhere", "mine"]]);
  });

  it("stops a tracker tool on a locked file with 'close it', leaving the file and no temp file", async () => {
    const file = await xlsxFile(dir, { "Full-time placement": PART_TIME, "Part-time": PART_TIME });
    const before = await readFile(file);
    const { deps } = makeDeps();
    const locked = { ...deps, port: new XlsxSheetsPort(file, busy) };
    await assert.rejects(runAddApplication(locked, { tab: "part-time", company: "Kilo Books", role: "Bookseller" }), /open in Excel \(or another program\)\. Close it and try again; nothing was written/);
    assert.deepEqual(await readFile(file), before);
    assert.deepEqual((await readdir(dir)).filter((f) => f.endsWith(".tmp")), []);
  });

  it("refuses to write while Excel's ~$ owner file is beside the workbook", async () => {
    const file = await xlsxFile(dir, { T: [["a"]] });
    const owner = join(dir, `~$${file.split(/[\\/]/).at(-1)}`);
    await writeFile(owner, "");
    const port = new XlsxSheetsPort(file);
    await port.getValues("T");
    await assert.rejects(port.updateRange("T", "B1", [["x"]]), /open in Excel .* delete the leftover "~\$tracker-\d+\.xlsx" file/);
    await rm(owner);
    await port.updateRange("T", "B1", [["x"]]);
  });
});

describe("init template", () => {
  let dir: string;
  before(async () => void (dir = await mkdtemp(join(tmpdir(), "jt-init-"))));
  after(() => rm(dir, { recursive: true, force: true }));

  it("creates the three tabs in the README layout; the tools add rows and the Overview formulas stay as they were", async () => {
    const file = join(dir, "tracker.xlsx");
    await createTracker(file, TABS, "2027-01-02");
    const port = new XlsxSheetsPort(file);
    const formulas = async () => parseTab("Full-time placement", await port.getValues("Full-time placement", { formulas: true }));
    const start = await formulas();
    assert.equal(start.apps.length, 0);
    assert.deepEqual(start.overview.map((o) => [o.label, o.value]), [
      ["Total", "=SUM(B6:B10)"],
      ["Action needed", '=COUNTIF(D:D,"Action needed")'],
      ["Waiting", '=COUNTIF(D:D,"Waiting")'],
      ["Interview", '=COUNTIF(D:D,"Interview")'],
      ["Offer", '=COUNTIF(D:D,"Offer")'],
      ["Rejected", '=COUNTIF(D:D,"Rejected")'],
    ]);
    assert.match((await port.getValues("Triage"))[0]!.join("|"), /^Date found\|Company\|Role\|.*\|Status$/);

    const { deps } = makeDeps();
    const d = { ...deps, port };
    for (const company of ["Alpha", "Bravo"]) {
      const out = await runAddApplication(d, { tab: "full-time", company, role: "Data Placement" });
      assert.equal(out.ok, true, out.text);
      assert.doesNotMatch(out.text, /Warning/);
    }
    const end = await formulas();
    assert.deepEqual(end.apps.map((a) => [a.company, a.sheetRow]), [["Alpha", 13], ["Bravo", 14]]);
    assert.deepEqual(end.overview, start.overview, "no Overview row moved or changed");
    const grid = await port.getValues("Full-time placement");
    assert.deepEqual(grid.slice(14), [[], ["Not applied yet / watching"]]);
  });

  it("still warns when a range the user wrote stops short of the last application", async () => {
    const file = join(dir, "short.xlsx");
    await createTracker(file, TABS, "2027-01-02");
    const port = new XlsxSheetsPort(file);
    await port.getValues("Full-time placement");
    await port.updateRange("Full-time placement", "B7", [['=COUNTIF(D13:D13,"Waiting")']]);
    const d = { ...makeDeps().deps, port };
    await runAddApplication(d, { tab: "full-time", company: "Alpha", role: "Data Placement" });
    const out = await runAddApplication(d, { tab: "full-time", company: "Bravo", role: "Data Placement" });
    assert.match(out.text, /Warning: Overview cell B7 \(=COUNTIF\(D13:D13,"Waiting"\)\) stops at row 13, but the applications now run to row 14/);
  });

  it("init refuses to overwrite and prints a registration line with JOB_TRACKER_DATA and no Google values", async () => {
    const file = join(dir, "cli.xlsx");
    const run = async () => {
      const out: string[] = [];
      const err: string[] = [];
      const code = await runCli(["init", "--data", file], { out: (t) => out.push(t), err: (t) => err.push(t) }, () => "2027-01-02");
      return { code, out: out.join("\n"), err: err.join("\n") };
    };
    const first = await run();
    assert.equal(first.code, 0, first.err);
    assert.match(first.out, /^claude mcp add job-tracker --scope user --env JOB_TRACKER_DATA=.*cli\.xlsx .* -- npx tsx .*index\.ts$/m);
    assert.doesNotMatch(first.out, /SHEET_ID|GOOGLE_APPLICATION_CREDENTIALS/);
    const before = await readFile(file);
    const second = await run();
    assert.deepEqual([second.code, second.err], [1, `${file} already exists. init never overwrites a tracker; choose another path.`]);
    assert.deepEqual(await readFile(file), before);
  });
});
