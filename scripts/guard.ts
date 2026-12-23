// Makes a weakened test suite fail `npm run verify`: fewer unit tests, a missing check, or a skipped or focused test.
// The baseline only goes up: `npm run verify:baseline` rewrites it after a run that already passed against it.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

export interface Baseline {
  /** Unit tests counted by node's test runner ("ℹ tests N"). */
  tests: number;
  /** Check names that need no private config. */
  static: string[];
  /** Check names that run only with the private config. */
  live: string[];
}

/** The unit-test count from node's test runner output, or undefined if it is not there. */
export function testCount(output: string): number | undefined {
  const m = /^ℹ tests (\d+)$/m.exec(output);
  return m ? Number(m[1]) : undefined;
}

// Built from parts, so this file and its own test never match themselves.
const MARKERS = [".sk" + "ip(", ".on" + "ly(", "{ sk" + "ip", "{ on" + "ly", "to" + "do("];

/** Every skipped, focused or to-do marker in the given files, as "file:line: marker". */
export function forbiddenMarkers(files: { name: string; text: string }[]): string[] {
  return files.flatMap(({ name, text }) =>
    text.split("\n").flatMap((line, i) => MARKERS.filter((m) => line.includes(m)).map((m) => `${name}:${i + 1}: ${m}`))
  );
}

export const readTestFiles = (dir: string): { name: string; text: string }[] =>
  readdirSync(dir)
    .filter((n) => n.endsWith(".ts"))
    .sort()
    .map((name) => ({ name: `test/${name}`, text: readFileSync(join(dir, name), "utf8") }));

/** What the run lost against the baseline. Live names are required only when the live checks ran. */
export function compareBaseline(base: Baseline, run: { tests: number | undefined; names: string[]; live: boolean }): string[] {
  const problems: string[] = [];
  if (run.tests === undefined) problems.push("The unit-test count could not be read from the test output.");
  else if (run.tests < base.tests) problems.push(`Unit tests fell from ${base.tests} to ${run.tests}.`);
  const have = new Set(run.names);
  for (const name of [...base.static, ...(run.live ? base.live : [])]) {
    if (!have.has(name)) problems.push(`The check "${name}" is missing.`);
  }
  return problems;
}
