import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { MemorySheetsPort } from "../src/sheets/memorySheets.ts";
import type { Grid, SheetsPort } from "../src/sheets/port.ts";
import { XlsxSheetsPort } from "../src/sheets/xlsxSheets.ts";
import { runAddApplication } from "../src/tools/addApplication.ts";
import { runListFollowups } from "../src/tools/listFollowups.ts";
import { runMarkApplied } from "../src/tools/markApplied.ts";
import { runUpdateStatus } from "../src/tools/updateStatus.ts";
import { parseTab } from "../src/tracker/parse.ts";
import { FULL_TIME, makeDeps, PART_TIME } from "./fixtures/sampleTracker.ts";
import { xlsxFile } from "./helpers/xlsxFile.ts";

const TABS = { "Full-time placement": FULL_TIME, "Part-time": PART_TIME };

let dir: string;
type Make = (tabs: Record<string, Grid>) => Promise<SheetsPort>;
const STORES: [string, Make][] = [
  ["memory", async (tabs) => new MemorySheetsPort(tabs)],
  ["xlsx", async (tabs) => new XlsxSheetsPort(await xlsxFile(dir, tabs))],
];

/** The same tool calls on a port; returns what the tools said and the tabs afterwards. */
async function toolRun(port: SheetsPort) {
  const { deps } = makeDeps();
  const d = { ...deps, port };
  const outputs = [
    await runAddApplication(d, { tab: "full-time", company: "Zeta Cloud", role: "Cloud Placement", notes: "Applied via careers site." }),
    await runUpdateStatus(d, { tab: "full-time", company: "Birchwood", status: "Interview", note: "Interview on 20 Nov.", date: "20 Nov" }),
    await runMarkApplied(d, { tab: "full-time", company: "Foxtrot Labs", notes: "Applied today." }),
    await runAddApplication(d, { tab: "part-time", company: "Kilo Books", role: "Bookseller" }),
    await runListFollowups(d, {}),
  ].map((o) => o.text);
  const grids = { full: await port.getValues("Full-time placement", { formulas: true }), part: await port.getValues("Part-time", { formulas: true }) };
  return { outputs, grids };
}

before(async () => void (dir = await mkdtemp(join(tmpdir(), "jt-contract-"))));
after(() => rm(dir, { recursive: true, force: true }));

for (const [name, make] of STORES) {
  describe(`SheetsPort contract: ${name}`, () => {
    it("reads a tab as written, without empty cells or rows at the end", async () => {
      const port = await make(TABS);
      assert.deepEqual(await port.getValues("Full-time placement"), FULL_TIME);
      assert.deepEqual(await port.getValues("Part-time"), PART_TIME);
    });

    it("inserts one blank row after a 1-based row, and deletes a row", async () => {
      const port = await make({ T: [["a"], ["b"], ["c"]] });
      await port.insertRowAfter("T", 1);
      assert.deepEqual(await port.getValues("T"), [["a"], [], ["b"], ["c"]]);
      await port.deleteRow("T", 3);
      assert.deepEqual(await port.getValues("T"), [["a"], [], ["c"]]);
    });

    it("writes a block from an A1 cell, growing the tab, and gives formulas back as text", async () => {
      const port = await make({ T: [["a"]] });
      await port.updateRange("T", "B2", [["x", "y"], ["", "=1+1"]]);
      assert.deepEqual(await port.getValues("T", { formulas: true }), [["a"], ["", "x", "y"], ["", "", "=1+1"]]);
    });

    it("names a tab it cannot find", async () => {
      await assert.rejects((await make(TABS)).getValues("Nope"), /Tab "Nope" not found/);
    });

    it("runs add_application, update_status, mark_applied and list_followups like the in-memory store", async () => {
      const run = await toolRun(await make(TABS));
      assert.deepEqual(run, await toolRun(new MemorySheetsPort(TABS)), "same tool output and the same tabs afterwards");
      const full = parseTab("Full-time placement", run.grids.full);
      assert.deepEqual(
        full.apps.map((a) => [a.company, a.status]),
        [["Acme Robotics", "Action needed"], ["Birchwood Data", "Interview"], ["Cedar Bank", "Waiting"], ["Delta Energy", "Waiting"], ["Echo Systems", "Rejected"], ["Zeta Cloud", "Waiting"], ["Foxtrot Labs", "Waiting"]]
      );
      assert.ok(!run.grids.full.some((r) => r[0] === "Foxtrot Labs" && r[3] === ""), "Foxtrot left the watching list");
      assert.equal(full.overview.find((o) => o.label === "Interview")?.value, "1", "Overview row added for the first Interview");
      assert.match(run.outputs[4]!, /Acme Robotics/);
    });
  });
}
