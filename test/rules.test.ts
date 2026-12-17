import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { loadRules } from "../src/rules/load.ts";
import { defaultRules } from "../src/rules/schema.ts";
import { wageFloor } from "../src/rules/wage.ts";

describe("loadRules", () => {
  let dir: string;
  before(async () => {
    dir = await mkdtemp(join(tmpdir(), "jt-rules-"));
  });
  after(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("falls back to defaults when the file is missing", async () => {
    const path = join(dir, "missing.json");
    const { rules, source } = await loadRules(path);
    assert.deepEqual(rules, defaultRules());
    assert.match(source, /built-in defaults/);
  });

  it("merges a partial file with defaults", async () => {
    const path = join(dir, "partial.json");
    await writeFile(path, JSON.stringify({ homePostcode: "AB1 2CD", partTime: { maxHoursPerWeek: 18 } }));
    const { rules, source } = await loadRules(path);
    assert.equal(rules.homePostcode, "AB1 2CD");
    assert.equal(rules.partTime.maxHoursPerWeek, 18);
    assert.equal(rules.partTime.negotiableUpToHours, 25, "untouched field keeps its default");
    assert.equal(rules.commute.onsiteMaxMinutes, 30);
    assert.equal(source, path);
  });

  it("reports invalid JSON clearly", async () => {
    const path = join(dir, "broken.json");
    await writeFile(path, "{ not json");
    await assert.rejects(() => loadRules(path), /not valid JSON/);
  });

  it("accepts a file saved with a UTF-8 byte-order mark (Windows PowerShell)", async () => {
    const path = join(dir, "bom.json");
    await writeFile(path, "\uFEFF" + JSON.stringify({ homePostcode: "AB1 2CD" }));
    const { rules } = await loadRules(path);
    assert.equal(rules.homePostcode, "AB1 2CD");
  });

  it("rejects unknown keys, so typos are not silently ignored", async () => {
    const path = join(dir, "typo.json");
    await writeFile(path, JSON.stringify({ hasDrivingLicence: true }));
    await assert.rejects(() => loadRules(path), /invalid/);
  });

  it("rejects inconsistent hour limits", async () => {
    const path = join(dir, "hours.json");
    await writeFile(path, JSON.stringify({ partTime: { maxHoursPerWeek: 20, negotiableUpToHours: 15 } }));
    await assert.rejects(() => loadRules(path), /negotiableUpToHours must be at least maxHoursPerWeek/);
  });

  it("reads the committed example file", async () => {
    const { rules } = await loadRules(fileURLToPath(new URL("../rules.example.json", import.meta.url)));
    assert.equal(rules.homePostcode, "AB1 2CD");
    assert.equal(rules.partTime.maxHoursPerWeek, 20);
  });
});

describe("wageFloor", () => {
  it("returns the April 2026 rates by age band", () => {
    assert.equal(wageFloor("21+", "2026-11-09").rate, 12.71);
    assert.equal(wageFloor("18-20", "2026-11-09").rate, 10.85);
    assert.equal(wageFloor("under-18", "2026-11-09").rate, 8);
  });

  it("switches to the April 2027 rates on 1 April 2027", () => {
    assert.equal(wageFloor("21+", "2027-03-31").rate, 12.71);
    assert.equal(wageFloor("21+", "2027-04-01").rate, 13.21);
  });

  it("falls back to the oldest known row for earlier dates", () => {
    assert.equal(wageFloor("21+", "2025-01-01").rate, 12.71);
  });
});
