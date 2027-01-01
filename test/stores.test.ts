import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { copyFile, mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { after, before, describe, it } from "node:test";
import { loadConfig } from "../src/config.ts";
import { GoogleSheetsPort } from "../src/sheets/googleSheets.ts";
import { NO_TRACKER, openStore, UnavailablePort } from "../src/sheets/stores.ts";
import { XlsxSheetsPort } from "../src/sheets/xlsxSheets.ts";
import { runAddApplication } from "../src/tools/addApplication.ts";
import { runListApplications } from "../src/tools/listApplications.ts";
import { runListFollowups } from "../src/tools/listFollowups.ts";
import { runListTriage } from "../src/tools/listTriage.ts";
import { runMarkApplied } from "../src/tools/markApplied.ts";
import { runUpdateStatus } from "../src/tools/updateStatus.ts";
import { makeDeps } from "./fixtures/sampleTracker.ts";

describe("store choice", () => {
  it("never throws, and picks google, then xlsx, then none", () => {
    assert.equal(loadConfig({}).store, "none");
    assert.equal(loadConfig({ SHEET_ID: "abc" }).store, "google", "Huy's registration: SHEET_ID alone");
    assert.equal(loadConfig({ JOB_TRACKER_DATA: "/t.xlsx" }).store, "xlsx");
    assert.equal(loadConfig({ SHEET_ID: "abc", JOB_TRACKER_DATA: "/t.xlsx" }).store, "google");
    assert.equal(loadConfig({ SHEET_ID: "abc", JOB_TRACKER_STORE: "XLSX", JOB_TRACKER_DATA: "/t.xlsx" }).store, "xlsx");
    assert.equal(loadConfig({ JOB_TRACKER_STORE: "none", SHEET_ID: "abc" }).store, "none");
  });

  it("opens the port the store names", () => {
    assert.ok(openStore(loadConfig({ SHEET_ID: "abc" })) instanceof GoogleSheetsPort);
    const xlsx = openStore(loadConfig({ JOB_TRACKER_DATA: "/t.xlsx" }));
    assert.ok(xlsx instanceof XlsxSheetsPort);
    assert.equal(xlsx.file, "/t.xlsx");
  });

  it("turns a missing or broken setup into a port that explains it, not a crash", () => {
    const message = (env: NodeJS.ProcessEnv) => {
      const port = openStore(loadConfig(env));
      assert.ok(port instanceof UnavailablePort);
      return port.message;
    };
    assert.equal(message({}), NO_TRACKER);
    assert.equal(message({ JOB_TRACKER_STORE: "xlsx" }), `JOB_TRACKER_STORE is xlsx, but JOB_TRACKER_DATA (the path of the tracker .xlsx) is not set. ${NO_TRACKER}`);
    assert.equal(message({ JOB_TRACKER_STORE: "google" }), `JOB_TRACKER_STORE is google, but SHEET_ID is not set. ${NO_TRACKER}`);
    assert.equal(message({ JOB_TRACKER_STORE: "csv" }), `JOB_TRACKER_STORE is "csv"; use one of google, xlsx, none. ${NO_TRACKER}`);
    assert.match(NO_TRACKER, /node dist\/cli\.mjs init --data .* set SHEET_ID\. .*#quick-start-no-accounts/);
  });

  it("answers each of the six tracker tools with the no-tracker message", async () => {
    const d = { ...makeDeps().deps, port: openStore(loadConfig({})) };
    const calls = [
      () => runListApplications(d, {}),
      () => runAddApplication(d, { tab: "full-time", company: "A", role: "B" }),
      () => runUpdateStatus(d, { tab: "full-time", company: "A", status: "Waiting" }),
      () => runMarkApplied(d, { company: "A" }),
      () => runListFollowups(d, {}),
      () => runListTriage(d, {}),
    ];
    for (const call of calls) await assert.rejects(call(), (e: Error) => e.message === NO_TRACKER);
  });
});

/** Start the real server over stdio with exactly this environment, and call tools on it. */
async function withServer(env: NodeJS.ProcessEnv, use: (call: (name: string, args: object) => Promise<{ text: string; isError: boolean }>) => Promise<void>) {
  const child = spawn(process.execPath, ["--import", "tsx", join("src", "index.ts")], { cwd: resolve("."), env });
  let stderr = "";
  child.stderr.on("data", (d) => (stderr += d));
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  let id = 0;
  const request = async (method: string, params: object) => {
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: ++id, method, params })}\n`);
    for (;;) {
      const { value, done } = await lines.next();
      if (done) throw new Error(`The server stopped.\n${stderr}`);
      const message = JSON.parse(value);
      if (message.id === id) return message;
    }
  };
  try {
    await request("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } });
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`);
    await use(async (name, args) => {
      const { result, error } = await request("tools/call", { name, arguments: args });
      assert.equal(error, undefined);
      return { text: result.content[0].text, isError: result.isError === true };
    });
  } finally {
    child.kill();
  }
}

describe("server with no environment", () => {
  let home: string;
  let env: NodeJS.ProcessEnv;
  before(async () => {
    // A home folder holding only the example profile, at the default path: no env var names anything.
    home = await mkdtemp(join(tmpdir(), "jt-home-"));
    await mkdir(join(home, ".config", "job-tracker-mcp"), { recursive: true });
    await copyFile("profile.example.md", join(home, ".config", "job-tracker-mcp", "profile.md"));
    const keep = ["PATH", "Path", "SystemRoot", "SYSTEMROOT", "TEMP", "TMP", "windir"];
    env = { ...Object.fromEntries(keep.filter((k) => process.env[k]).map((k) => [k, process.env[k]])), HOME: home, USERPROFILE: home };
  });
  after(() => rm(home, { recursive: true, force: true }));

  it("starts, screens and builds a CV dry run, and says no tracker is set up", async () => {
    await withServer(env, async (call) => {
      const flags = await call("check_red_flags", { search: "part-time", kind: "part-time", hoursPerWeek: 12, hourlyPayGbp: 13, workMode: "remote" });
      assert.equal(flags.isError, false);
      assert.match(flags.text, /^Red-flag check: .*\nVerdict: OK/);
      const example = JSON.parse(await import("node:fs/promises").then((fs) => fs.readFile("examples/part-time-cv.example.json", "utf8")));
      const cv = await call("build_cv", { cv: example, dryRun: true });
      assert.equal(cv.isError, false, cv.text);
      assert.match(cv.text, /^DRY RUN: CV for Example Cafe \/ Barista \(part-time\) is valid\./);
      const list = await call("list_applications", {});
      assert.deepEqual(list, { text: NO_TRACKER, isError: true });
    });
  });
});
