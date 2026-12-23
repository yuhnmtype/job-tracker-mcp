import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { compareBaseline, forbiddenMarkers, testCount, type Baseline } from "../scripts/guard.ts";

const BASE: Baseline = { tests: 10, static: ["typecheck", "unit tests"], live: ["rules load"] };
const ALL = ["typecheck", "unit tests", "rules load"];

describe("verify guard", () => {
  it("reads the unit-test count from node's test output", () => {
    assert.equal(testCount("✔ a\nℹ tests 247\nℹ suites 42\n"), 247);
    assert.equal(testCount("no summary"), undefined);
  });

  it("passes a run that keeps or raises the count and adds checks", () => {
    assert.deepEqual(compareBaseline(BASE, { tests: 10, names: ALL, live: true }), []);
    assert.deepEqual(compareBaseline(BASE, { tests: 12, names: [...ALL, "new check"], live: true }), []);
  });

  it("fails a lower unit-test count", () => {
    assert.deepEqual(compareBaseline(BASE, { tests: 9, names: ALL, live: true }), ["Unit tests fell from 10 to 9."]);
    assert.equal(compareBaseline(BASE, { tests: undefined, names: ALL, live: true }).length, 1);
  });

  it("fails a missing check name, and asks for live names only when the live checks ran", () => {
    assert.deepEqual(compareBaseline(BASE, { tests: 10, names: ["typecheck", "rules load"], live: true }), [
      'The check "unit tests" is missing.',
    ]);
    assert.deepEqual(compareBaseline(BASE, { tests: 10, names: ["typecheck", "unit tests"], live: true }), [
      'The check "rules load" is missing.',
    ]);
    assert.deepEqual(compareBaseline(BASE, { tests: 10, names: ["typecheck", "unit tests"], live: false }), []);
  });

  it("finds skipped, focused and to-do tests", () => {
    // The markers are built from parts so that this file does not trip the guard itself.
    const dot = (word: string) => `.${word}(`;
    const files = [
      { name: "test/a.test.ts", text: `it("x", () => {});\nit${dot("skip")}"y", () => {});` },
      { name: "test/b.test.ts", text: `describe${dot("only")}"z", () => {});\nit("w", { ${"sk"}ip: true }, () => {});` },
      { name: "test/c.test.ts", text: `t.${"to"}do("later");\nit("v", { ${"on"}ly: true }, () => {});` },
      { name: "test/d.test.ts", text: `it("clean", () => {});` },
    ];
    assert.deepEqual(forbiddenMarkers(files), [
      `test/a.test.ts:2: ${dot("skip")}`,
      `test/b.test.ts:1: ${dot("only")}`,
      `test/b.test.ts:2: { ${"sk"}ip`,
      `test/c.test.ts:1: ${"to"}do(`,
      `test/c.test.ts:2: { ${"on"}ly`,
    ]);
  });
});
