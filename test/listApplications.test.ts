import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { runListApplications } from "../src/tools/listApplications.ts";
import { FULL_TIME, makeDeps } from "./fixtures/sampleTracker.ts";

describe("list_applications", () => {
  it("lists applications and the watching section of both tabs, with row numbers", async () => {
    const { deps } = makeDeps();
    const t = (await runListApplications(deps, {})).text;
    assert.match(t, /## Full-time placement/);
    assert.match(t, /## Part-time/);
    assert.match(t, /Applications \(5 of 5\):/);
    assert.match(t, /row 11 \| Acme Robotics \| Software Placement, Leeds \| applied 29 Oct \| Action needed \| date 12 Nov \| Video interview/);
    assert.match(t, /Watching \(2 of 2\):/);
    assert.match(t, /row 19 \| Golf Systems \| Cyber Placement \[SKIP\]/);
    assert.match(t, /Watching: no "Not applied yet \/ watching" section in this tab\./, "part-time has none");
  });

  it("filters by tab, section, status and company", async () => {
    const { deps } = makeDeps();
    const waiting = (await runListApplications(deps, { tab: "full-time", section: "applications", status: "Waiting" })).text;
    assert.match(waiting, /Applications \(3 of 5\):/);
    assert.ok(!waiting.includes("Acme Robotics"));
    assert.ok(!waiting.includes("Watching"));
    const one = (await runListApplications(deps, { tab: "full-time", company: "foxtrot" })).text;
    assert.match(one, /Applications \(0 of 5\):\n {2}\(none\)/);
    assert.match(one, /Watching \(1 of 2\):\n {2}row 18 \| Foxtrot Labs/);
  });

  it("shortens or hides notes on request", async () => {
    const grid = FULL_TIME.map((r) => [...r]);
    grid[10]![4] = "x".repeat(300);
    const { deps } = makeDeps({ "Full-time placement": grid });
    const short = (await runListApplications(deps, { tab: "full-time", section: "applications" })).text;
    assert.match(short, new RegExp(`x{120}\\.\\.\\.`));
    assert.ok(!short.includes("x".repeat(121)));
    const none = (await runListApplications(deps, { tab: "full-time", section: "applications", notes: "none" })).text;
    assert.ok(!none.includes("Video interview"));
  });

  it("reports application rows stranded below the blank row that ends the block", async () => {
    const grid = FULL_TIME.map((r) => [...r]);
    grid.splice(16, 0, ["Zulu Ltd", "Old Placement", "29 Oct", "Rejected", "Rejected 3 Nov."]); // row 17, after the blank row 16
    const { deps } = makeDeps({ "Full-time placement": grid });
    const t = (await runListApplications(deps, { tab: "full-time" })).text;
    assert.match(t, /Outside the applications block[^\n]*\(1\):\n {2}row 17 \| Zulu Ltd \| Old Placement \| Rejected/);
    assert.match(t, /Watching \(2 of 2\)/, "watching section still found");
  });

  it("flags SKIP in the Status column and keeps date rows out of the watching list", async () => {
    const grid = FULL_TIME.map((r) => [...r]);
    grid[18] = ["Golf Systems", "Cyber Placement", "-", "SKIP", "Needs SC clearance."];
    grid.splice(19, 0, ["10 Nov", "Careers talk 08:30, Watershed"]); // typed straight under the watching rows
    const { deps } = makeDeps({ "Full-time placement": grid });
    const t = (await runListApplications(deps, { tab: "full-time", section: "watching", notes: "none" })).text;
    assert.match(t, /Watching \(2 of 2\):/);
    assert.match(t, /row 19 \| Golf Systems \| Cyber Placement \[SKIP\]/);
    assert.match(t, /Not read as companies[^\n]*1 row\(s\):\n {2}row 20 \| 10 Nov \| Careers talk 08:30, Watershed/);
  });
});
