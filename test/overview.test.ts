import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { runAddApplication } from "../src/tools/addApplication.ts";
import { runMarkApplied } from "../src/tools/markApplied.ts";
import { runUpdateStatus } from "../src/tools/updateStatus.ts";
import { parseTab } from "../src/tracker/parse.ts";
import { FULL_TIME, makeDeps } from "./fixtures/sampleTracker.ts";

const TAB = "Full-time placement";
const labels = (p: ReturnType<typeof parseTab>) => p.overview.map((o) => `${o.label}=${o.value}`);

describe("Overview sync with new statuses", () => {
  it("inserts an Interview row after Waiting the first time it is used", async () => {
    const { deps, port } = makeDeps();
    const out = await runUpdateStatus(deps, { tab: "full-time", company: "Birchwood", status: "Interview" });
    assert.equal(out.ok, true, out.text);
    assert.match(out.text, /added Overview row "Interview"/);

    const parsed = parseTab(TAB, await port.getValues(TAB));
    assert.deepEqual(labels(parsed), [
      "Total=5",
      "Action needed=1",
      "Waiting=2",
      "Interview=1",
      "Rejected=1",
    ]);
    assert.equal(parsed.headerRow, 11, "header shifted down by the inserted Overview row");
    assert.equal(parsed.apps.find((a) => a.company === "Birchwood Data")?.status, "Interview");
  });

  it("puts Offer after Interview and keeps order stable", async () => {
    const { deps, port } = makeDeps();
    await runUpdateStatus(deps, { tab: "full-time", company: "Birchwood", status: "Interview" });
    await runUpdateStatus(deps, { tab: "full-time", company: "Delta", status: "Offer" });

    const parsed = parseTab(TAB, await port.getValues(TAB));
    assert.deepEqual(labels(parsed), [
      "Total=5",
      "Action needed=1",
      "Waiting=1",
      "Interview=1",
      "Offer=1",
      "Rejected=1",
    ]);
    assert.equal(parsed.headerRow, 12);
  });

  it("does not add rows for statuses nobody uses", async () => {
    const { deps, port } = makeDeps();
    await runAddApplication(deps, { tab: "full-time", company: "Zeta Cloud", role: "Cloud Placement" });
    const parsed = parseTab(TAB, await port.getValues(TAB));
    assert.equal(parsed.overview.length, 4);
  });

  it("keeps working on a tab that has no Overview block", async () => {
    const grid = [
      ["Company", "Role", "Applied", "Status", "What happened / next step", "Date"],
      ["Acme", "Role", "01 Nov", "Waiting", "n"],
    ];
    const { deps, port } = makeDeps({ "Part-time": grid });
    const out = await runUpdateStatus(deps, { tab: "part-time", company: "Acme", status: "Interview" });
    assert.equal(out.ok, true, out.text);
    const parsed = parseTab("Part-time", await port.getValues("Part-time"));
    assert.equal(parsed.apps[0]?.status, "Interview");
    assert.equal(parsed.overview.length, 0);
  });
});

describe("Overview formulas that stop short of the last application", () => {
  const withTotal = (formula: string) => {
    const grid = FULL_TIME.map((r) => [...r]);
    grid[4] = ["Total", formula];
    return makeDeps({ [TAB]: grid });
  };
  const add = async (formula: string) =>
    (await runAddApplication(withTotal(formula).deps, { tab: "full-time", company: "Zeta Cloud", role: "Cloud Placement" })).text;

  it("warns when the range ends at the old last row, and leaves the formula alone", async () => {
    const { deps, port } = withTotal("=COUNTA(A11:A15)");
    const out = await runAddApplication(deps, { tab: "full-time", company: "Zeta Cloud", role: "Cloud Placement" });
    assert.equal(out.ok, true);
    assert.match(out.text, /Warning: Overview cell B5 \(=COUNTA\(A11:A15\)\) stops at row 15.*run to row 16.*Widen the range/);
    assert.equal((await port.getValues(TAB))[4]?.[1], "=COUNTA(A11:A15)");
  });

  it("warns from mark_applied too", async () => {
    const out = await runMarkApplied(withTotal("=COUNTA($A$11:$A$15)").deps, { company: "Foxtrot" });
    assert.equal(out.ok, true, out.text);
    assert.match(out.text, /Warning: Overview cell B5/);
  });

  it("stays quiet when the range has room or no last row", async () => {
    for (const f of ["=COUNTA(A11:A20)", "=COUNTA(A11:A16)", "=COUNTA(A11:A)", "=COUNTA(A:A)"]) {
      assert.ok(!(await add(f)).includes("Warning"), f);
    }
  });

  it("ignores ranges over the Overview itself or another tab, but not this tab by name", async () => {
    assert.ok(!(await add("=SUM(B6:B8)")).includes("Warning"));
    assert.ok(!(await add("=COUNTA('Part-time'!A11:A12)")).includes("Warning"));
    assert.match(await add("=COUNTA('Full-time placement'!A11:A15)"), /Warning/);
  });
});
