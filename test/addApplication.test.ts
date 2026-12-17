import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { runAddApplication } from "../src/tools/addApplication.ts";
import { parseTab } from "../src/tracker/parse.ts";
import { makeDeps } from "./fixtures/sampleTracker.ts";

describe("add_application", () => {
  it("inserts after the last application row and keeps the watching section intact", async () => {
    const { deps, port } = makeDeps();
    const out = await runAddApplication(deps, {
      tab: "full-time",
      company: "Zeta Cloud",
      role: "Cloud Placement",
      notes: "Applied via careers site.",
    });
    assert.equal(out.ok, true);

    const parsed = parseTab("Full-time placement", await port.getValues("Full-time placement"));
    assert.equal(parsed.apps.length, 6);
    const added = parsed.apps[5]!;
    assert.equal(added.company, "Zeta Cloud");
    assert.equal(added.sheetRow, 16);
    assert.equal(added.status, "Waiting");
    assert.equal(added.applied, "09 Nov");

    const grid = await port.getValues("Full-time placement");
    assert.equal(grid[16]?.length ?? 0, 0, "blank separator row must survive");
    assert.equal(grid[17]?.[0], "Not applied yet / watching");
  });

  it("refreshes the Overview counts", async () => {
    const { deps, port } = makeDeps();
    await runAddApplication(deps, { tab: "full-time", company: "Zeta Cloud", role: "Cloud Placement" });
    const parsed = parseTab("Full-time placement", await port.getValues("Full-time placement"));
    const value = (label: string) => parsed.overview.find((o) => o.label === label)?.value;
    assert.equal(value("Total"), "6");
    assert.equal(value("Waiting"), "4");
    assert.equal(value("Rejected"), "1");
  });

  it("refuses an exact duplicate", async () => {
    const { deps, port } = makeDeps();
    const before = await port.getValues("Full-time placement");
    const out = await runAddApplication(deps, {
      tab: "full-time",
      company: "acme robotics",
      role: "Software Placement, Leeds",
    });
    assert.equal(out.ok, false);
    assert.match(out.text, /Already tracked/);
    assert.deepEqual(await port.getValues("Full-time placement"), before);
  });

  it("allows a second role at the same company but warns", async () => {
    const { deps } = makeDeps();
    const out = await runAddApplication(deps, { tab: "full-time", company: "Acme Robotics", role: "Data Placement" });
    assert.equal(out.ok, true);
    assert.match(out.text, /already has 1 other role/);
  });

  it("does not write on a dry run", async () => {
    const { deps, port } = makeDeps();
    const before = await port.getValues("Part-time");
    const out = await runAddApplication(deps, { tab: "part-time", company: "Iris Retail", role: "Assistant", dryRun: true });
    assert.equal(out.ok, true);
    assert.match(out.text, /dry run/);
    assert.deepEqual(await port.getValues("Part-time"), before);
  });

  it("dry run shows the exact cells it would write", async () => {
    const { deps } = makeDeps();
    const out = await runAddApplication(deps, { tab: "full-time", company: "Hotel Co", role: "Data Placement", notes: "Applied on the portal.", dryRun: true });
    assert.match(out.text, /Company: Hotel Co\n  Role: Data Placement\n  Applied: 09 Nov\n  Status: Waiting\n  Note: "Applied on the portal\."\n  Date: \(empty\)/);
  });

  it("escapes values that would be read as formulas", async () => {
    const { deps, port } = makeDeps();
    await runAddApplication(deps, { tab: "part-time", company: "Iris Retail", role: "Assistant", notes: "=HYPERLINK(1)" });
    const parsed = parseTab("Part-time", await port.getValues("Part-time"));
    assert.equal(parsed.apps.at(-1)?.notes, "'=HYPERLINK(1)");
  });

  it("leaves a formula-driven Overview alone", async () => {
    const { FULL_TIME } = await import("./fixtures/sampleTracker.ts");
    const grid = FULL_TIME.map((r) => [...r]);
    grid[4] = ["Total", "=COUNTA(A11:A15)"];
    const { deps, port } = makeDeps({ "Full-time placement": grid });
    await runAddApplication(deps, { tab: "full-time", company: "Zeta Cloud", role: "Cloud Placement" });
    const after = await port.getValues("Full-time placement");
    assert.equal(after[4]?.[1], "=COUNTA(A11:A15)");
  });
});
