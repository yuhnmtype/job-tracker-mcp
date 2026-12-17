import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { runAddApplication } from "../src/tools/addApplication.ts";
import { runUpdateStatus } from "../src/tools/updateStatus.ts";
import { parseTab } from "../src/tracker/parse.ts";
import { makeDeps } from "./fixtures/sampleTracker.ts";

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
