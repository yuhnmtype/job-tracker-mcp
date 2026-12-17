import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseTab } from "../src/tracker/parse.ts";
import { FULL_TIME } from "./fixtures/sampleTracker.ts";

describe("parseTab", () => {
  const parsed = parseTab("Full-time placement", FULL_TIME);

  it("finds the header row and column positions", () => {
    assert.equal(parsed.headerRow, 10);
    assert.deepEqual(parsed.columns, { company: 0, role: 1, applied: 2, status: 3, notes: 4, date: 5 });
  });

  it("reads application rows with their real sheet row numbers", () => {
    assert.equal(parsed.apps.length, 5);
    assert.equal(parsed.apps[0]?.company, "Acme Robotics");
    assert.equal(parsed.apps[0]?.sheetRow, 11);
    assert.equal(parsed.lastAppRow, 15);
  });

  it("tolerates rows with trimmed trailing cells", () => {
    const cedar = parsed.apps.find((a) => a.company === "Cedar Bank");
    assert.equal(cedar?.date, "");
    assert.equal(cedar?.notes, "No news yet.");
  });

  it("stops at the first blank row and ignores the watching section", () => {
    assert.ok(!parsed.apps.some((a) => a.company === "Foxtrot Labs"));
  });

  it("reads the Overview block", () => {
    assert.deepEqual(
      parsed.overview.map((o) => [o.label, o.value, o.row]),
      [
        ["Total", "5", 5],
        ["Action needed", "1", 6],
        ["Waiting", "3", 7],
        ["Rejected", "1", 8],
      ]
    );
  });

  it("explains a missing header row", () => {
    assert.throws(() => parseTab("Oops", [["nothing", "here"]]), /Could not find the header row/);
  });
});
