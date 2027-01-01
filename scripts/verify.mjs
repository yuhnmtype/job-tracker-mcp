// The one command that says whether the project works: `npm run verify`. Only the last line matters.
// Stage 1 is static. Stage 2 reads the real tracker, rules and profile, and runs only when the private config exists.
// The console shows check names only; tool output and failure reasons go to .claude/handoff/verify-last.log.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { register } from "tsx/esm/api";

const EXPECTED_TOOLS = [
  "add_application",
  "build_cv",
  "build_letter",
  "check_red_flags",
  "get_document",
  "get_posting",
  "get_profile",
  "list_applications",
  "list_followups",
  "list_triage",
  "mark_applied",
  "match_profile",
  "rank_postings",
  "save_posting",
  "update_status",
];

const root = fileURLToPath(new URL("..", import.meta.url));
const logFile = join(root, ".claude", "handoff", "verify-last.log");
const baselineFile = join(root, "test", "verify-baseline.json");
const writeBaseline = process.argv.includes("--write-baseline");
const checks = [];
let stage = "static";

register();
const guard = await import(new URL("./guard.ts", import.meta.url).href);

/** Start a check now; results are printed later, in this order. `run` returns text for the log, or throws to fail. */
function check(name, run) {
  const result = Promise.resolve()
    .then(run)
    .then(
      (detail) => ({ ok: true, detail }),
      (err) => ({ ok: false, detail: err?.stack ?? String(err) })
    );
  checks.push({ name, result, stage });
}

// ---------- Stage 1: static ----------

const nodeScript = (...args) =>
  new Promise((done, fail) => {
    const child = spawn(process.execPath, args, { cwd: root });
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (out += d));
    child.on("error", fail);
    child.on("close", (code) => (code === 0 ? done(out) : fail(new Error(`exit code ${code}\n${out}`))));
  });

async function smokeTest() {
  const child = spawn(process.execPath, ["--import", "tsx", join("src", "index.ts")], {
    cwd: root,
    env: { ...process.env, SHEET_ID: "smoke-test" },
  });
  let stderr = "";
  child.stderr.on("data", (d) => (stderr += d));
  child.stdin.on("error", () => {}); // the server died early: reported below, from its closed stdout
  const timer = setTimeout(() => child.kill(), 30_000);
  const send = (message) => child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
  try {
    send({
      id: 1,
      method: "initialize",
      params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "verify", version: "1" } },
    });
    for await (const line of createInterface({ input: child.stdout })) {
      const message = JSON.parse(line); // anything but JSON on stdout breaks the protocol
      assert.equal(message.error, undefined, line);
      if (message.id === 1) {
        send({ method: "notifications/initialized" });
        send({ id: 2, method: "tools/list" });
      } else if (message.id === 2) {
        const names = message.result.tools.map((t) => t.name).sort();
        assert.deepEqual(names, EXPECTED_TOOLS);
        return names.join(", ");
      }
    }
    throw new Error(`The server stopped or timed out before answering tools/list.\n${stderr}`);
  } finally {
    clearTimeout(timer);
    child.kill();
  }
}

check("typecheck", () => nodeScript(join("node_modules", "typescript", "bin", "tsc"), "--noEmit"));
let unitOutput = "";
check("unit tests", async () => (unitOutput = await nodeScript(join("scripts", "run-tests.mjs"))));
check("no skipped, focused or to-do tests", () => {
  const hits = guard.forbiddenMarkers(guard.readTestFiles(join(root, "test")));
  assert.deepEqual(hits, [], `Remove these markers:\n${hits.join("\n")}`);
  return "none";
});
check("stdio smoke test", smokeTest);
check("dist/cli.mjs matches a fresh build", () => nodeScript(join("scripts", "build-cli.mjs"), "--check"));

// ---------- Stage 2: live, read-only ----------

async function liveChecks(configFile) {
  const raw = JSON.parse(readFileSync(configFile, "utf8"));
  const path = (key) => {
    assert.ok(raw[key], `"${key}" is missing in ${configFile}`);
    return resolve(dirname(configFile), raw[key]);
  };
  assert.ok(raw.sheetId, `"sheetId" is missing in ${configFile}`);
  process.env.GOOGLE_APPLICATION_CREDENTIALS = path("credentials");

  stage = "live";
  const load = (file) => import(new URL(`../src/${file}`, import.meta.url).href);
  const { loadConfig } = await load("config.ts");
  const { loadRules } = await load("rules/load.ts");
  const { loadProfile } = await load("profile/load.ts");
  const { GoogleSheetsPort } = await load("sheets/googleSheets.ts");
  const { todayLondon } = await load("tracker/dates.ts");
  const { parseTab } = await load("tracker/parse.ts");
  const { runListApplications } = await load("tools/listApplications.ts");
  const { runListFollowups } = await load("tools/listFollowups.ts");
  const { runListTriage } = await load("tools/listTriage.ts");
  const { parseTriage, triage } = await load("tracker/triage.ts");
  const { runUpdateStatus } = await load("tools/updateStatus.ts");
  const { runBuildCv } = await load("tools/buildCv.ts");
  const { runBuildLetter } = await load("tools/buildLetter.ts");
  const { runGetDocument } = await load("tools/documents.ts");
  const { rankPostingsInput } = await load("tools/rankPostings.ts");
  const { rankPostings } = await load("rank/engine.ts");

  const { openStore } = await load("sheets/stores.ts");
  // The registration's env: SHEET_ID set, no JOB_TRACKER_STORE or JOB_TRACKER_DATA. It must pick the google store.
  const { JOB_TRACKER_STORE: _s, JOB_TRACKER_DATA: _d, ...env } = process.env;
  const config = loadConfig({ ...env, SHEET_ID: raw.sheetId });
  const google = openStore(config);
  check("config: SHEET_ID alone resolves to the google store", () => {
    assert.equal(config.store, "google");
    assert.ok(google instanceof GoogleSheetsPort, google.constructor.name);
    return config.store;
  });
  const refuse = async () => {
    throw new Error("verify must never write");
  };
  const deps = {
    // Reads only, so even a tool that ignored dryRun could not change the sheet or write a file.
    port: {
      getValues: (tab, opts) => google.getValues(tab, opts),
      insertRowAfter: refuse,
      deleteRow: refuse,
      updateRange: refuse,
    },
    config,
    loadRules: () => loadRules(path("rules")),
    loadProfile: () => loadProfile(path("profile")),
    cvDir: () => {
      throw new Error("verify must never write");
    },
    // The document store holds temp files only.
    docDir: () => join(tmpdir(), "job-tracker-mcp-verify-docs"),
    today: () => todayLondon(),
  };

  check("rules load", async () => {
    const { source } = await deps.loadRules();
    assert.equal(source, path("rules")); // a missing file silently gives the defaults
    return source;
  });
  check("profile loads with 0 warnings", async () => {
    const { profile, source } = await deps.loadProfile();
    assert.deepEqual(profile.warnings, []);
    return source;
  });

  /** One tab's list, plus its watching rows, checked against the totals the tool states. */
  const listTab = async (tab) => {
    const { ok, text } = await runListApplications(deps, { tab, notes: "none" });
    assert.ok(ok, text);
    const at = text.indexOf("\nWatching (");
    assert.ok(at >= 0, `No watching section found:\n${text}`);
    const watching = text.slice(at).split("\nNot read as companies")[0].split("\n").filter((l) => l.startsWith("  row "));
    assert.equal(watching.length, Number(/\nWatching \((\d+) of/.exec(text)[1]), text);
    return { text, watching };
  };
  const lists = { "full-time": listTab("full-time"), "part-time": listTab("part-time") };
  for (const tab of ["full-time", "part-time"]) {
    lists[tab].catch(() => {}); // reported by the checks that await it
    check(`list_applications: ${tab} has applications`, async () => {
      const { text } = await lists[tab];
      assert.match(text, /^Applications \([1-9]\d* of /m);
      return text;
    });
  }
  check("list_applications: every part-time watching row is [SKIP]", async () => {
    const { watching } = await lists["part-time"];
    assert.deepEqual(watching.filter((l) => !l.endsWith(" [SKIP]")), []);
    return `${watching.length} row(s)`;
  });
  check("list_applications: full-time watching has only companies", async () => {
    const { text } = await lists["full-time"];
    assert.ok(!text.includes("Not read as companies"), text);
  });

  check("list_triage: the real Triage tab has New rows, and a write throws", async () => {
    const { ok, text } = await runListTriage(deps, {});
    assert.ok(ok, text);
    assert.match(text, /^[1-9]\d* candidate\(s\)/);
    await assert.rejects(deps.port.updateRange(deps.config.triageTab, "A1", [[""]]), /verify must never write/);
    return text.split("\n")[0];
  });
  check("list_triage: a Triage row repeating a real application is a duplicate", async () => {
    const tab = deps.config.tabs["full-time"];
    const app = parseTab(tab, await deps.port.getValues(tab)).apps[0];
    assert.ok(app, "No full-time application to try");
    const [header] = await deps.port.getValues(deps.config.triageTab);
    const copy = header.map((h) => ({ Company: `${app.company} Ltd`, Role: app.role, Status: "New" })[h] ?? "");
    const rows = parseTriage(deps.config.triageTab, [header, copy]);
    const { duplicates } = triage(rows, [{ ...app, tab }], {});
    assert.equal(duplicates.length, 1);
    return duplicates[0].reason;
  });

  check("list_followups runs", async () => {
    const { ok, text } = await runListFollowups(deps, {});
    assert.ok(ok, text);
    return text;
  });

  check("update_status dry run changes nothing", async () => {
    const tab = deps.config.tabs["full-time"];
    const read = async () => parseTab(tab, await deps.port.getValues(tab)).apps[0];
    const before = await read();
    assert.ok(before, "No full-time application to try");
    const { ok, text } = await runUpdateStatus(deps, {
      tab: "full-time",
      company: before.company,
      roleContains: before.role,
      note: "verify",
      noteMode: "append",
      dryRun: true,
    });
    assert.ok(ok, text);
    assert.ok(text.endsWith(before.notes ? ' verify"' : '"verify"'), text);
    assert.deepEqual(await read(), before);
    return text;
  });

  try {
    const file = JSON.parse(readFileSync(path("acceptance"), "utf8"));
    const { postings } = rankPostingsInput.parse(file);
    const { rules } = await deps.loadRules();
    const { profile } = await deps.loadProfile();
    const { ranked, skipped, closed } = rankPostings(postings, rules, profile, file.today);
    const outcome = (id) => {
      const r = ranked.find((x) => x.posting.id === id);
      if (r) return { verdict: r.verdict, score: r.score, gaps: r.gaps };
      if (skipped.some((x) => x.posting.id === id)) return { verdict: "SKIP", gaps: [] };
      return { verdict: closed.some((p) => p.id === id) ? "CLOSED" : "NOT FOUND", gaps: [] };
    };

    for (const { id, expect } of file.postings) {
      check(`rank: ${id}`, () => {
        const got = outcome(id);
        const detail = `expected ${JSON.stringify(expect)}, got ${JSON.stringify(got)}`;
        const isGap = (k) => got.gaps.some((g) => g.toLowerCase() === k.toLowerCase());
        assert.equal(got.verdict, expect.verdict, detail);
        assert.ok((expect.gapsInclude ?? []).every(isGap), detail);
        assert.ok(!(expect.gapsExclude ?? []).some(isGap), detail);
        return detail;
      });
    }
    for (const [above, below] of file.orderChecks ?? []) {
      check(`rank order: ${above} above ${below}`, () => {
        const order = ranked.map((r) => r.posting.id);
        assert.ok(order.includes(above) && order.includes(below), `Both must be ranked: ${order.join(" > ")}`);
        assert.ok(order.indexOf(above) < order.indexOf(below), order.join(" > "));
        return order.join(" > ");
      });
    }
  } catch (err) {
    check("rank acceptance runs", () => {
      throw err;
    });
  }

  /** Dry-run a small CV from the real profile; `edit` changes the text of one section's bullet. */
  const tryCv = async (edit = {}, headline = undefined, extra = {}) => {
    const { profile } = await deps.loadProfile();
    const section = (key, heading) => {
      const item = profile.sections.find((s) => s.key.includes(key) && s.items.length > 0)?.items[0];
      assert.ok(item, `The profile has no ${heading} item`);
      const bullets = item.bullets.slice(0, 1).map((b) => ({ text: (edit[key] ?? ((t) => t))(b.text), sources: [b.id] }));
      return { heading, items: [{ ref: item.id, bullets }] };
    };
    const sections = [section("education", "Education"), section("experience", "Experience")];
    assert.ok(sections[1].items[0].bullets.length > 0, "The first Experience item has no bullet");
    return runBuildCv(deps, { cv: { target: { company: "Verify", role: "Verify" }, headline, sections, ...extra }, dryRun: true });
  };
  const flipFirstWord = (t) =>
    t.replace(/^\S+/, (w) => (w === w.toLowerCase() ? w.toUpperCase() : w.toLowerCase()));

  check("build_cv accepts a valid CV", async () => {
    const { ok, text } = await tryCv({ experience: flipFirstWord });
    assert.ok(ok, text);
    return text;
  });
  check("get_document returns the CV build_cv saved, byte for byte", async () => {
    const built = await tryCv({ experience: flipFirstWord });
    assert.ok(built.ok, built.text);
    const docId = /docId: (\S+)/.exec(built.text)?.[1];
    assert.ok(docId, built.text);
    const { ok, text } = await runGetDocument(deps, { docId });
    assert.ok(ok, text);
    // The plain text get_document returns is the one build_cv showed, character for character.
    const plain = text.slice(text.indexOf("\nText:\n") + 7, text.indexOf("\n\nReport:\n"));
    assert.ok(built.text.includes(`\n\n${plain}\ndocId: ${docId}`), `Stored text differs from build_cv's:\n${text}`);
    return text;
  });
  check("build_cv refuses a changed number", async () => {
    // Change the first number, or add one when the bullet has none.
    const change = (t) => t.replace(/\d+|$/, " 987654");
    const { ok, text } = await tryCv({ education: change, experience: flipFirstWord });
    assert.ok(!ok && text.includes('"987654" is not in the cited sources'), text);
    return text;
  });
  check("build_cv refuses an added Azure claim", async () => {
    const { ok, text } = await tryCv({ experience: (t) => `${flipFirstWord(t)} with Azure` });
    assert.ok(!ok && /"Never claim" term.*Azure/i.test(text), text);
    return text;
  });
  check("build_cv refuses a Power BI headline without its Skills line", async () => {
    const { ok, text } = await tryCv({}, "Data analyst with Power BI");
    assert.ok(!ok && /\[headline\].*Power BI/.test(text), text);
    return text;
  });
  check("build_cv refuses a Skills entry the cited bullet does not state", async () => {
    const { profile } = await deps.loadProfile();
    const { text: bulletText } = profile.sections.find((s) => s.key.includes("experience") && s.items.length > 0).items[0].bullets[0];
    const skills = profile.sections.filter((s) => s.key.includes("skill")).flatMap((s) => s.loose);
    const skill = skills
      .flatMap((b) => b.text.replace(/^[^:]*:/, "").split(/[,()]/))
      .map((t) => t.trim())
      .find((t) => /^[A-Z][A-Za-z]+$/.test(t) && !bulletText.toLowerCase().includes(t.toLowerCase()));
    assert.ok(skill, "No one-word skill to try");
    const { ok, text } = await tryCv({ experience: (t) => `${flipFirstWord(t)} with ${skill}` });
    assert.ok(!ok && text.includes(`Mentions "${skill}", which the`), text);
    return text;
  });
  check("build_cv puts the sections in the General CV's order and adds the title line", async () => {
    // tryCv lists Education before Experience; the layout puts Experience first and adds the degree after the title.
    const { ok, text } = await tryCv({ experience: flipFirstWord }, undefined, { title: "Data / AI Placement Student" });
    assert.ok(ok, text);
    assert.match(text, /\nData \/ AI Placement Student \| [^\n]+, [^\n]+\n/);
    const at = (h) => text.indexOf(`\n${h}\n`);
    assert.ok(at("EXPERIENCE") > 0 && at("EXPERIENCE") < at("EDUCATION AND CERTIFICATIONS"), text);
    return text;
  });
  check("build_cv refuses a title word the profile does not state", async () => {
    const { ok, text } = await tryCv({ experience: flipFirstWord }, undefined, { title: "Senior Quantum Engineer" });
    assert.ok(!ok && /\[title\] Uses word\(s\) not in the profile's Target, Education or Work authorisation lines: .*Quantum/.test(text), text);
    return text;
  });
  check("build_cv reports the PDF page count", async () => {
    const { text } = await tryCv({ experience: flipFirstWord });
    assert.match(text, /PDF pages: 1\./);
    return text;
  });
  check("build_cv warns about a nearly empty last page", async () => {
    // Repeat real Experience bullets until the CV first reaches page 2: that page then holds only a line or two.
    const { profile } = await deps.loadProfile();
    const item = profile.sections.find((s) => s.key.includes("experience") && s.items.length > 0).items[0];
    const bullets = [];
    for (let i = 0; i < 400; i++) {
      const b = item.bullets[i % item.bullets.length];
      bullets.push({ text: b.text, sources: [b.id] });
      const cv = { target: { company: "Verify", role: "Verify" }, sections: [{ heading: "Experience", items: [{ ref: item.id, bullets }] }] };
      const { ok, text } = await runBuildCv(deps, { cv, dryRun: true });
      assert.ok(ok, text);
      if (/PDF pages: 2\./.test(text)) {
        assert.match(text, /\[length\] Page 2 holds only about \d+ lines; cut to 1 page/);
        return text;
      }
    }
    assert.fail("400 bullets never reached page 2");
  });
  check("build_cv warns about an Experience item the CV leaves out", async () => {
    // A CV of one non-Experience bullet, copied word for word: every Experience item must be named as left out.
    const { profile } = await deps.loadProfile();
    const isExp = (s) => s.key.includes("experience");
    const jobs = profile.sections.filter(isExp).flatMap((s) => s.items);
    assert.ok(jobs.length > 0, "The profile has no Experience item");
    const other = profile.sections.filter((s) => !isExp(s)).flatMap((s) => s.items).find((it) => it.bullets.length > 0);
    assert.ok(other, "The profile has no other item with a bullet");
    const b = other.bullets[0];
    const cv = { target: { company: "Verify", role: "Verify" }, sections: [{ heading: "Other", items: [{ ref: other.id, bullets: [{ text: b.text, sources: [b.id] }] }] }] };
    const { ok, text } = await runBuildCv(deps, { cv, dryRun: true });
    assert.ok(ok, text);
    for (const it of jobs) assert.ok(text.includes(`[experience] Experience item ${it.title}`), `${it.title} is not named:\n${text}`);
    return text;
  });
  check("build_cv refuses an unproven \"Led\"", async () => {
    let source = "";
    const { ok, text } = await tryCv({ experience: (t) => ((source = t), t.replace(/^\S+/, "Led")) });
    if (/\b(?:lead|leads|led|leading|leader)\b/i.test(source)) assert.ok(ok, text);
    else assert.ok(!ok && text.includes('Says "led" but the sources do not'), text);
    return text;
  });

  /** Dry-run a letter made of real profile lines, cut or filled up to `words`; `opening` is its first sentence. */
  const tryLetter = async (kind, words, opening = "", extra = {}, jobKeywords = []) => {
    const { profile } = await deps.loadProfile();
    const bullets = profile.sections.filter((s) => s.key.includes("experience")).flatMap((s) => s.items).flatMap((it) => it.bullets);
    assert.ok(bullets.length > 0, "The profile has no Experience bullet");
    const used = [];
    let left = words - opening.split(/\s+/).filter(Boolean).length;
    for (let i = 0; left > 0; i++) {
      const b = bullets[i % bullets.length];
      const part = b.text.split(/\s+/).filter((w) => /^[\p{L}\p{N}]/u.test(w)).slice(0, left);
      left -= part.length;
      used.push({ text: part.join(" "), sources: [b.id] });
    }
    used[0].text = `${opening} ${used[0].text}`;
    return runBuildLetter(deps, { letter: { target: { company: "Verify", role: "Verify" }, kind, paragraphs: used, ...extra }, jobKeywords, dryRun: true });
  };

  check("build_letter accepts a valid cover letter", async () => {
    const { ok, text } = await tryLetter("cover-letter", 300);
    assert.ok(ok, text);
    return text;
  });
  check("build_letter refuses an employer number that is not in employerFacts", async () => {
    const { ok, text } = await tryLetter("cover-letter", 300, "Your 987654 customers matter.");
    assert.ok(!ok && text.includes('"987654" is not in the cited sources'), text);
    return text;
  });
  check("build_letter accepts one honest gap sentence", async () => {
    const sentence = "I have not yet used COBOL and plan to learn it before the placement starts.";
    const { ok, text } = await tryLetter("cover-letter", 300, "", { gap: { keyword: "COBOL", sentence } }, ["COBOL"]);
    assert.ok(ok && text.includes(sentence), text);
    return text;
  });
  check("build_letter refuses an Indeed message over 120 words", async () => {
    const { ok, text } = await tryLetter("indeed-message", 121);
    assert.ok(!ok && text.includes("have 121 words"), text);
    return text;
  });
}

const fromEnv = process.env.JOB_TRACKER_VERIFY?.trim();
const configFile = resolve(fromEnv || join(root, "..", "job-tracker-private", "verify.json"));
let skipped = false;
if (fromEnv || existsSync(configFile)) {
  await liveChecks(configFile).catch((err) => check("live checks start", () => Promise.reject(err)));
} else {
  skipped = true;
}

// ---------- Report ----------

const BASELINE_CHECK = "baseline: no fewer unit tests, no missing check";
await Promise.all(checks.map((c) => c.result));
stage = "static";
check(BASELINE_CHECK, () => {
  if (!existsSync(baselineFile)) {
    if (writeBaseline) return "No baseline yet; this run writes the first.";
    throw new Error("test/verify-baseline.json is missing: run npm run verify:baseline.");
  }
  const base = JSON.parse(readFileSync(baselineFile, "utf8"));
  const problems = guard.compareBaseline(base, { tests: guard.testCount(unitOutput), names: checks.map((c) => c.name), live: !skipped });
  assert.deepEqual(problems, [], problems.join("\n"));
  return `${guard.testCount(unitOutput)} unit tests (baseline ${base.tests}); all ${base.static.length + (skipped ? 0 : base.live.length)} baseline checks ran.`;
});

const log = [`verify ${new Date().toISOString()}`];
let failed = 0;
for (const { name, result } of checks) {
  const { ok, detail } = await result;
  if (!ok) failed++;
  console.log(`${ok ? "PASS" : "FAIL"} ${name}`);
  log.push(`\n=== ${ok ? "PASS" : "FAIL"} ${name}`, detail ?? "");
}
if (writeBaseline) {
  if (failed > 0 || skipped) {
    console.log("Baseline NOT written: it is written only from a passing run with the live checks.");
    process.exitCode = 1;
  } else {
    const names = (s) => checks.filter((c) => c.stage === s).map((c) => c.name);
    const base = { tests: guard.testCount(unitOutput), static: names("static"), live: names("live") };
    writeFileSync(baselineFile, `${JSON.stringify(base, null, 2)}\n`);
    console.log(`Baseline written: ${base.tests} unit tests, ${base.static.length + base.live.length} checks.`);
  }
}
if (skipped) console.log("SKIP live checks (no private config)");
mkdirSync(dirname(logFile), { recursive: true });
writeFileSync(logFile, log.join("\n"));
if (failed > 0) console.log("Details: .claude/handoff/verify-last.log");
console.log(failed > 0 ? `VERIFY: FAILED (${failed} of ${checks.length})` : `VERIFY: PASSED (${checks.length} checks)`);
process.exitCode = failed > 0 || process.exitCode === 1 ? 1 : 0;
