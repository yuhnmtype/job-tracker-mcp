import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { runMarkApplied } from "../src/tools/markApplied.ts";
import { parseTab, parseWatching } from "../src/tracker/parse.ts";
import { FULL_TIME, makeDeps } from "./fixtures/sampleTracker.ts";

const TAB = "Full-time placement";

describe("parseWatching", () => {
  it("reads the watching section and ignores the rest", async () => {
    const parsed = parseTab(TAB, FULL_TIME);
    const watch = parseWatching(parsed, FULL_TIME)!;
    assert.equal(watch.titleRow, 17);
    assert.deepEqual(
      watch.rows.map((r) => [r.sheetRow, r.company]),
      [
        [18, "Foxtrot Labs"],
        [19, "Golf Systems"],
      ]
    );
  });

  it("returns null when a tab has no watching section", () => {
    const grid = [["Company", "Role", "Applied", "Status", "What happened / next step", "Date"], ["Acme", "Role", "01 Nov", "Waiting"]];
    assert.equal(parseWatching(parseTab("x", grid), grid), null);
  });
});

describe("mark_applied", () => {
  it("moves a watched company into the applications block and deletes the watching row", async () => {
    const { deps, port } = makeDeps();
    const out = await runMarkApplied(deps, { company: "Foxtrot" });
    assert.equal(out.ok, true, out.text);

    const grid = await port.getValues(TAB);
    const parsed = parseTab(TAB, grid);
    const added = parsed.apps.at(-1)!;
    assert.equal(added.company, "Foxtrot Labs");
    assert.equal(added.sheetRow, 16);
    assert.equal(added.status, "Waiting");
    assert.equal(added.applied, "09 Nov");
    assert.equal(added.notes, "Moved from watching on 09 Nov. Earlier note: Watch: nothing open yet.", "old note kept, with when it moved");

    assert.equal(grid[16]?.length ?? 0, 0, "blank separator row survives");
    const watch = parseWatching(parsed, grid)!;
    assert.deepEqual(watch.rows.map((r) => r.company), ["Golf Systems"], "Foxtrot removed from watching");
  });

  it("refreshes the Overview counts", async () => {
    const { deps, port } = makeDeps();
    await runMarkApplied(deps, { company: "Foxtrot" });
    const parsed = parseTab(TAB, await port.getValues(TAB));
    const value = (label: string) => parsed.overview.find((o) => o.label === label)?.value;
    assert.equal(value("Total"), "6");
    assert.equal(value("Waiting"), "4");
  });

  it("dry run shows the exact cells it would write", async () => {
    const { deps } = makeDeps();
    const out = await runMarkApplied(deps, { company: "Foxtrot", dryRun: true });
    assert.match(out.text, /Cells as they would be written:/);
    assert.match(out.text, /Note: "Moved from watching on 09 Nov\. Earlier note: Watch: nothing open yet\."/);
    assert.match(out.text, /Date: \(empty\)/);
  });

  it("refuses a row marked SKIP in the Status column, as the part-time tab does", async () => {
    const grid = FULL_TIME.map((r) => [...r]);
    grid[17] = ["Foxtrot Labs", "Placement", "-", "SKIP", "Needs a driving licence."];
    const { deps, port } = makeDeps({ "Full-time placement": grid });
    const out = await runMarkApplied(deps, { company: "Foxtrot" });
    assert.equal(out.ok, false);
    assert.match(out.text, /marked SKIP[^]*Needs a driving licence/);
    assert.equal(parseTab(TAB, await port.getValues(TAB)).apps.length, 5, "nothing written");
  });

  it("warns when the company already has an application with another role", async () => {
    const grid = FULL_TIME.map((r) => [...r]);
    grid[17] = ["Acme Robotics", "Data Placement, Leeds", "", "", "Second role seen."];
    const { deps } = makeDeps({ "Full-time placement": grid });
    const out = await runMarkApplied(deps, { company: "Acme Robotics", dryRun: true });
    assert.equal(out.ok, true);
    assert.match(out.text, /Heads up: Acme Robotics already has 1 application\(s\) here \(row 11: Software Placement, Leeds\)/);
  });

  it("merges a new note with the old one", async () => {
    const { deps, port } = makeDeps();
    await runMarkApplied(deps, { company: "Foxtrot", notes: "Applied via portal." });
    const parsed = parseTab(TAB, await port.getValues(TAB));
    assert.equal(parsed.apps.at(-1)?.notes, "Applied via portal. (Earlier note: Watch: nothing open yet.)");
  });

  it("refuses a SKIP-flagged row unless forced, and does not write", async () => {
    const { deps, port } = makeDeps();
    const before = await port.getValues(TAB);
    const refused = await runMarkApplied(deps, { company: "Golf" });
    assert.equal(refused.ok, false);
    assert.match(refused.text, /SKIP: needs 5 years UK residency/);
    assert.deepEqual(await port.getValues(TAB), before);

    const forced = await runMarkApplied(deps, { company: "Golf", force: true });
    assert.equal(forced.ok, true);
    const parsed = parseTab(TAB, await port.getValues(TAB));
    assert.equal(parsed.apps.at(-1)?.company, "Golf Systems");
  });

  it("fails clearly when the company is not in the watching list", async () => {
    const { deps } = makeDeps();
    const out = await runMarkApplied(deps, { company: "Acme" });
    assert.equal(out.ok, false);
    assert.match(out.text, /not in the watching list/);
    assert.match(out.text, /Foxtrot Labs, Golf Systems/);
  });

  it("fails when the tab has no watching section", async () => {
    const { deps } = makeDeps();
    const out = await runMarkApplied(deps, { tab: "part-time", company: "Gamma" });
    assert.equal(out.ok, false);
    assert.match(out.text, /No "Not applied yet/);
  });

  it("refuses when the same company and role is already an application", async () => {
    const grid = FULL_TIME.map((r) => [...r]);
    grid.splice(15, 0, ["Foxtrot Labs", "Placement", "01 Nov", "Waiting", "Already applied."]);
    const { deps, port } = makeDeps({ [TAB]: grid });
    const before = await port.getValues(TAB);
    const out = await runMarkApplied(deps, { company: "Foxtrot" });
    assert.equal(out.ok, false);
    assert.match(out.text, /already in the applications block/);
    assert.deepEqual(await port.getValues(TAB), before);
  });

  it("asks for roleContains when a company is watched twice", async () => {
    const grid = FULL_TIME.map((r) => [...r]);
    grid.splice(18, 0, ["Foxtrot Labs", "Data Placement", "", "", "Second role."]);
    const { deps } = makeDeps({ [TAB]: grid });
    const ambiguous = await runMarkApplied(deps, { company: "Foxtrot" });
    assert.equal(ambiguous.ok, false);
    assert.match(ambiguous.text, /matches 2 watching rows/);

    const picked = await runMarkApplied(deps, { company: "Foxtrot", roleContains: "data" });
    assert.equal(picked.ok, true, picked.text);
  });

  it("does not write on a dry run", async () => {
    const { deps, port } = makeDeps();
    const before = await port.getValues(TAB);
    const out = await runMarkApplied(deps, { company: "Foxtrot", dryRun: true });
    assert.equal(out.ok, true);
    assert.match(out.text, /dry run/);
    assert.deepEqual(await port.getValues(TAB), before);
  });
});
