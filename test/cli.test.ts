import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { copyFile, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { after, before, describe, it } from "node:test";
import { promisify } from "node:util";
import { runCli, USAGE } from "../src/cli.ts";
import { defaultDocDir } from "../src/cv/store.ts";
import { loadProfile } from "../src/profile/load.ts";
import { runBuildCv } from "../src/tools/buildCv.ts";
import { runBuildLetter } from "../src/tools/buildLetter.ts";
import type { BuildDeps } from "../src/tools/shared.ts";
import { VERSION } from "../src/version.ts";

const TODAY = "2027-01-02";
const PROFILE = "profile.example.md";
const EXAMPLE = "examples/part-time-cv.example.json";

/** Run the CLI in-process and collect what it prints. */
async function cli(...argv: string[]) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runCli(argv, { out: (t) => out.push(t), err: (t) => err.push(t) }, () => TODAY);
  return { code, out: out.join("\n"), err: err.join("\n") };
}

/** What the MCP tools get for the same input. */
const mcpDeps = (cvDir: string): BuildDeps => ({
  loadProfile: () => loadProfile(resolve(PROFILE)),
  cvDir: () => cvDir,
  docDir: () => defaultDocDir(),
  today: () => TODAY,
  generator: `job-tracker CLI v${VERSION}`,
});

describe("CLI", () => {
  let dir: string;
  let example: Record<string, unknown>;
  const write = async (name: string, value: unknown) => {
    const path = join(dir, name);
    await writeFile(path, typeof value === "string" ? value : JSON.stringify(value));
    return path;
  };
  before(async () => {
    dir = await mkdtemp(join(tmpdir(), "jt-cli-"));
    example = JSON.parse(await readFile(EXAMPLE, "utf8"));
  });
  after(() => rm(dir, { recursive: true, force: true }));

  it("keeps VERSION equal to package.json", async () => {
    assert.equal(VERSION, JSON.parse(await readFile("package.json", "utf8")).version);
  });

  it("prints usage for --help, and exit 2 with the reason for bad arguments", async () => {
    assert.deepEqual(await cli("--help"), { code: 0, out: USAGE, err: "" });
    const cases: [string[], RegExp][] = [
      [[], /Unknown command ""/],
      [["build-pdf"], /Unknown command "build-pdf"/],
      [["build-cv", "--doc", EXAMPLE], /Missing --profile/],
      [["build-cv", "--profile", PROFILE], /Missing --doc/],
      [["build-cv", "--profile", PROFILE, "--doc", EXAMPLE, "extra"], /Unexpected argument\(s\): extra/],
      [["build-cv", "--profile", PROFILE, "--doc", EXAMPLE, "--colour"], /Unknown option '--colour'/],
      [["build-letter", "--profile", PROFILE, "--doc", EXAMPLE, "--max-pages", "1"], /--max-pages is only for build-cv/],
    ];
    for (const [argv, message] of cases) {
      const r = await cli(...argv);
      assert.equal(r.code, 2, argv.join(" "));
      assert.match(r.err, message);
      assert.ok(r.err.endsWith(USAGE));
    }
  });

  it("exits 2 on a --doc that is missing, not JSON, or not an object", async () => {
    for (const [doc, message] of [
      [join(dir, "none.json"), /Could not read --doc .*none\.json as JSON: ENOENT/],
      [await write("bad.json", "{ not json"), /Could not read --doc .*bad\.json as JSON/],
      [await write("list.json", "[]"), /must hold a JSON object/],
    ] as const) {
      const r = await cli("build-cv", "--profile", PROFILE, "--doc", doc);
      assert.equal(r.code, 2);
      assert.match(r.err, message);
    }
  });

  it("exits 1 on a missing profile, with the message build_cv gives", async () => {
    const missing = join(dir, "no-profile.md");
    const r = await cli("build-cv", "--profile", missing, "--doc", EXAMPLE, "--dry-run");
    assert.equal(r.code, 1);
    const deps = { ...mcpDeps(dir), loadProfile: () => loadProfile(missing) };
    await assert.rejects(runBuildCv(deps, { cv: example as never, dryRun: true }), (e: Error) => e.message === r.err);
    assert.match(r.err, /No profile file at/);
  });

  it("gives the same dry-run text as build_cv, and the same refusal with exit 1", async () => {
    const ok = await cli("build-cv", "--profile", PROFILE, "--doc", EXAMPLE, "--dry-run");
    assert.equal(ok.code, 0, ok.err);
    assert.equal(ok.out, (await runBuildCv(mcpDeps(dir), { cv: example as never, dryRun: true })).text);
    assert.match(ok.out, /^Availability: up to 20 hours a week in term time, weekends and evenings$/m);

    // A number the cited Target line does not state.
    const changed = { ...example, availability: { text: "up to 25 hours a week", sources: ["target#1"] } };
    const bad = await cli("build-cv", "--profile", PROFILE, "--doc", await write("bad-cv.json", changed), "--dry-run");
    const mcp = await runBuildCv(mcpDeps(dir), { cv: changed as never, dryRun: true });
    assert.equal(mcp.ok, false);
    assert.deepEqual(bad, { code: 1, out: "", err: mcp.text });
    assert.match(bad.err, /\[availability\]/);
  });

  it("passes --keywords and --max-pages on as build_cv's jobKeywords and maxPages", async () => {
    const r = await cli("build-cv", "--profile", PROFILE, "--doc", EXAMPLE, "--dry-run", "--keywords", "Python, Rust", "--max-pages", "1");
    const mcp = await runBuildCv(mcpDeps(dir), { cv: example as never, dryRun: true, jobKeywords: ["Python", "Rust"], maxPages: 1 });
    assert.deepEqual(r, { code: mcp.ok ? 0 : 1, out: mcp.ok ? mcp.text : "", err: mcp.ok ? "" : mcp.text });
  });

  it("gives the same refusal as build_letter for a letter", async () => {
    const letter = {
      letter: { kind: "indeed-message", target: { company: "Example Cafe", role: "Barista" }, greeting: "Hello,", paragraphs: [{ text: "I led a team of baristas.", sources: ["experience/shop-assistant#1"] }], signOff: "Sam" },
      employerFacts: [],
    };
    const r = await cli("build-letter", "--profile", PROFILE, "--doc", await write("letter.json", letter));
    const mcp = await runBuildLetter(mcpDeps(dir), letter as never);
    assert.equal(mcp.ok, false);
    assert.deepEqual(r, { code: 1, out: "", err: mcp.text });
  });

  it("writes the files to --out and marks the PDF as made by the CLI", async () => {
    const out = join(dir, "out");
    const r = await cli("build-cv", "--profile", PROFILE, "--doc", EXAMPLE, "--out", out);
    assert.equal(r.code, 0, r.err);
    const files = (await readdir(out, { recursive: true })).filter((f) => /\.(pdf|docx|txt)$/.test(f));
    assert.equal(files.length, 3, files.join(", "));
    const pdf = await readFile(join(out, files.find((f) => f.endsWith(".pdf"))!));
    assert.ok(pdf.includes(`job-tracker CLI v${VERSION}`), "Creator field");
    assert.ok(pdf.length >= 8192, `${pdf.length} bytes`);
    assert.ok(pdf.includes("/FontFile2"), "fonts embedded");
  });

  it("runs from dist/cli.mjs alone, in a folder with no node_modules, and prints what build_cv prints", async () => {
    const clean = await mkdtemp(join(tmpdir(), "jt-clean-"));
    try {
      for (const [from, to] of [["dist/cli.mjs", "cli.mjs"], [PROFILE, "profile.md"], [EXAMPLE, "cv.json"]]) await copyFile(from!, join(clean, to!));
      const { stdout } = await promisify(execFile)(process.execPath, ["cli.mjs", "build-cv", "--profile", "profile.md", "--doc", "cv.json", "--dry-run"], { cwd: clean });
      const mcp = await runBuildCv(mcpDeps(dir), { cv: example as never, dryRun: true });
      assert.equal(stdout, `${mcp.text}\n`);
    } finally {
      await rm(clean, { recursive: true, force: true });
    }
  });
});
