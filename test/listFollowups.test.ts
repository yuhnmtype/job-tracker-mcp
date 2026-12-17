import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { runListFollowups } from "../src/tools/listFollowups.ts";
import { makeDeps } from "./fixtures/sampleTracker.ts";

describe("list_followups", () => {
  it("lists upcoming dates soonest first and ignores far-away ones", async () => {
    const { deps } = makeDeps();
    const { text } = await runListFollowups(deps, {});
    const acme = text.indexOf("Acme Robotics");
    const birch = text.indexOf("Birchwood Data");
    assert.ok(acme > -1 && birch > acme, "Acme (12 Nov) comes before Birchwood (13 Nov)");
    assert.match(text, /Acme Robotics[^\n]*\(in 3d\)/);
    assert.ok(!/Delta Energy[^\n]*\(in/.test(text), "02 Dec is outside the 7 day window");
  });

  it("lists long-waiting applications oldest first across both tabs", async () => {
    const { deps } = makeDeps();
    const { text } = await runListFollowups(deps, {});
    const waiting = text.slice(text.indexOf("Waiting for at least"));
    const cedar = waiting.indexOf("Cedar Bank");
    const delta = waiting.indexOf("Delta Energy");
    const harbor = waiting.indexOf("Hotel Harbor");
    assert.ok(cedar > -1 && delta > cedar && harbor > delta, "20d, 11d, 8d in that order");
    assert.ok(!waiting.includes("Gamma Cafe"), "only 6 days old");
    assert.ok(!waiting.includes("Birchwood Data"), "only 4 days old");
  });

  it("never lists rejected rows", async () => {
    const { deps } = makeDeps();
    const { text } = await runListFollowups(deps, { minDaysWaiting: 0, deadlineWithinDays: 60 });
    assert.ok(!text.includes("Echo Systems"));
  });

  it("respects the tab filter and thresholds", async () => {
    const { deps } = makeDeps();
    const { text } = await runListFollowups(deps, { tab: "part-time", minDaysWaiting: 5 });
    assert.match(text, /Gamma Cafe/);
    assert.match(text, /Hotel Harbor/);
    assert.ok(!text.includes("Acme Robotics"));
  });

  it("flags overdue dates", async () => {
    const { FULL_TIME } = await import("./fixtures/sampleTracker.ts");
    const grid = FULL_TIME.map((r) => [...r]);
    grid[10] = ["Acme Robotics", "Software Placement, Leeds", "29 Oct", "Action needed", "Do the interview.", "07 Nov"];
    const { deps } = makeDeps({ "Full-time placement": grid });
    const { text } = await runListFollowups(deps, { tab: "full-time" });
    assert.match(text, /Acme Robotics[^\n]*OVERDUE by 2d/);
  });
});
