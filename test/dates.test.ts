import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { diffDays, formatSheetDate, parseSheetDate } from "../src/tracker/dates.ts";

describe("parseSheetDate", () => {
  it("reads a day and month in the current year", () => {
    assert.equal(parseSheetDate("29 Oct", "2026-11-09"), "2026-10-29");
    assert.equal(parseSheetDate("05 Nov", "2026-11-09"), "2026-11-05");
  });

  it("picks the nearest year across a year boundary", () => {
    assert.equal(parseSheetDate("05 Jan", "2026-12-30"), "2027-01-05");
    assert.equal(parseSheetDate("28 Dec", "2027-01-03"), "2026-12-28");
  });

  it("accepts an explicit year and ISO dates", () => {
    assert.equal(parseSheetDate("05 Nov 2025", "2026-11-09"), "2025-11-05");
    assert.equal(parseSheetDate("2026-11-09", "2026-11-09"), "2026-11-09");
  });

  it("rejects text that is not a real date", () => {
    assert.equal(parseSheetDate("", "2026-11-09"), null);
    assert.equal(parseSheetDate("soon", "2026-11-09"), null);
    assert.equal(parseSheetDate("31 Feb", "2026-11-09"), null);
    assert.equal(parseSheetDate("2026-13-40", "2026-11-09"), null);
  });
});

describe("formatSheetDate and diffDays", () => {
  it("formats like the tracker does", () => {
    assert.equal(formatSheetDate("2026-11-09"), "09 Nov");
    assert.equal(formatSheetDate("2026-10-29"), "29 Oct");
  });

  it("counts whole days", () => {
    assert.equal(diffDays("2026-11-12", "2026-11-09"), 3);
    assert.equal(diffDays("2026-11-09", "2026-12-02"), -23);
  });
});
