import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { runUpdateStatus } from "../src/tools/updateStatus.ts";
import { parseTab } from "../src/tracker/parse.ts";
import { makeDeps } from "./fixtures/sampleTracker.ts";

const read = async (port: { getValues(t: string): Promise<string[][]> }, tab: string) =>
  parseTab(tab, await port.getValues(tab));

describe("update_status", () => {
  it("changes the status and refreshes the Overview", async () => {
    const { deps, port } = makeDeps();
    const out = await runUpdateStatus(deps, { tab: "full-time", company: "Birchwood", status: "Rejected", note: "Rejected 9 Nov." });
    assert.equal(out.ok, true);
    assert.match(out.text, /Waiting -> Rejected/);

    const parsed = await read(port, "Full-time placement");
    const row = parsed.apps.find((a) => a.company === "Birchwood Data")!;
    assert.equal(row.status, "Rejected");
    assert.equal(row.notes, "Rejected 9 Nov.");
    assert.equal(row.date, "13 Nov", "date untouched when not provided");
    const value = (label: string) => parsed.overview.find((o) => o.label === label)?.value;
    assert.equal(value("Waiting"), "2");
    assert.equal(value("Rejected"), "2");
  });

  it("appends to the note when asked", async () => {
    const { deps, port } = makeDeps();
    await runUpdateStatus(deps, { tab: "full-time", company: "Cedar Bank", note: "Chased by email.", noteMode: "append" });
    const parsed = await read(port, "Full-time placement");
    assert.equal(parsed.apps.find((a) => a.company === "Cedar Bank")?.notes, "No news yet. Chased by email.");
  });

  it("sets and clears the date", async () => {
    const { deps, port } = makeDeps();
    await runUpdateStatus(deps, { tab: "full-time", company: "Cedar Bank", date: "20 Nov" });
    let parsed = await read(port, "Full-time placement");
    assert.equal(parsed.apps.find((a) => a.company === "Cedar Bank")?.date, "20 Nov");

    await runUpdateStatus(deps, { tab: "full-time", company: "Cedar Bank", date: null });
    parsed = await read(port, "Full-time placement");
    assert.equal(parsed.apps.find((a) => a.company === "Cedar Bank")?.date, "");
  });

  it("fails clearly when nothing matches", async () => {
    const { deps } = makeDeps();
    const out = await runUpdateStatus(deps, { tab: "full-time", company: "Nonexistent", status: "Rejected" });
    assert.equal(out.ok, false);
    assert.match(out.text, /No application matches/);
    assert.match(out.text, /Acme Robotics/);
  });

  it("refuses an ambiguous match and does not write", async () => {
    const { FULL_TIME } = await import("./fixtures/sampleTracker.ts");
    const grid = FULL_TIME.map((r) => [...r]);
    grid.splice(15, 0, ["Acme Robotics", "Hardware Placement", "01 Nov", "Waiting", "Second role."]);
    const { deps, port } = makeDeps({ "Full-time placement": grid });
    const before = await port.getValues("Full-time placement");

    const out = await runUpdateStatus(deps, { tab: "full-time", company: "Acme", status: "Rejected" });
    assert.equal(out.ok, false);
    assert.match(out.text, /matches 2 rows/);
    assert.deepEqual(await port.getValues("Full-time placement"), before);

    const picked = await runUpdateStatus(deps, { tab: "full-time", company: "Acme", roleContains: "hardware", status: "Rejected" });
    assert.equal(picked.ok, true);
  });

  it("asks for at least one field", async () => {
    const { deps } = makeDeps();
    const out = await runUpdateStatus(deps, { tab: "full-time", company: "Acme" });
    assert.equal(out.ok, false);
    assert.match(out.text, /Nothing to update/);
  });

  it("does not write on a dry run", async () => {
    const { deps, port } = makeDeps();
    const before = await port.getValues("Full-time placement");
    const out = await runUpdateStatus(deps, { tab: "full-time", company: "Cedar", status: "Rejected", dryRun: true });
    assert.equal(out.ok, true);
    assert.match(out.text, /dry run/);
    assert.deepEqual(await port.getValues("Full-time placement"), before);
  });

  it("dry run shows the note before and after", async () => {
    const { deps } = makeDeps();
    const out = await runUpdateStatus(deps, { tab: "full-time", company: "Birchwood", note: "Chased by email.", noteMode: "append", dryRun: true });
    assert.match(out.text, /Note before: "Assessment done\."/);
    assert.match(out.text, /Note after: {2}"Assessment done\. Chased by email\."/);
  });
});
