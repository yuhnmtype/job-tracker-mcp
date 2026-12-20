import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { keywordInText, keywordMatches } from "../src/profile/match.ts";

describe("keyword matching: word forms", () => {
  const same: [string, string][] = [
    ["statistics", "statistical"],
    ["analytics", "analytical"],
    ["process", "processing"],
    ["model", "models"],
    ["model", "modelling"],
    ["models", "modelling"],
    ["library", "libraries"],
    ["skill", "skilled"],
    ["machine learning", "machine learning"],
    ["training", "trainings"],
  ];
  for (const [a, b] of same) {
    it(`${a} matches ${b}, both ways`, () => {
      assert.ok(keywordInText(`Some ${b} work`, a));
      assert.ok(keywordInText(`Some ${a} work`, b));
    });
  }

  const different: [string, string][] = [
    ["java", "javascript"],
    ["sql", "sqlite"],
    ["data", "database"],
    ["ai", "aim"],
    ["go", "good"],
    ["python", "pythonic"],
    ["graphs", "graphics"],
    ["marketing", "market"],
    ["marketing", "market-value"],
    ["engineering", "engineer"],
    ["trainings", "trained"],
  ];
  for (const [a, b] of different) {
    it(`${a} does not match ${b}, either way`, () => {
      assert.ok(!keywordInText(`Some ${b} work`, a));
      assert.ok(!keywordInText(`Some ${a} work`, b));
    });
  }

  it("matches a single letter only as a whole word", () => {
    assert.ok(keywordInText("Charts in R and Python", "r"));
    assert.ok(!keywordInText("Charts for research reports", "r"));
    assert.ok(!keywordInText("Wrote CS notes", "css"));
  });

  it("matches phrases word by word, in order, inside one clause", () => {
    assert.ok(keywordInText("Built statistical models", "statistics modelling"));
    assert.ok(!keywordInText("Models that are statistical", "statistics modelling"));
    assert.ok(!keywordInText("Used statistics, models and charts", "statistical model"));
  });

  it("keeps symbols exact and compares whole tags", () => {
    assert.ok(keywordInText("Wrote C++ and CI/CD", "c++"));
    assert.ok(!keywordInText("Wrote C code", "c++"));
    assert.ok(keywordMatches("statistical", ["statistics"], ""));
    assert.ok(!keywordMatches("data", ["data-quality"], ""));
  });
});
