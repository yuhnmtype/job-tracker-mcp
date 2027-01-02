import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { scanPosting } from "../src/redflags/postingText.ts";
import { runCheckRedFlags } from "../src/tools/checkRedFlags.ts";
import { runSavePosting } from "../src/tools/documents.ts";
import { makeDeps } from "./fixtures/sampleTracker.ts";

describe("posting text: AI-use policy", () => {
  for (const s of [
    "Your application should be your own work.",
    "Please answer the questions in your own words.",
    "Read our candidate AI-use guidelines before you apply.",
    "Do not use generative AI to write your cover letter.",
    "Candidates must not use ChatGPT or similar tools.",
    "Our guidance on the use of generative AI in your application is on our careers site.",
  ]) {
    it(`flags: ${s}`, () => assert.deepEqual(scanPosting(`Data Placement\n${s}\nApply by 1 March.`).aiPolicy, [s]));
  }

  it("does not flag a posting that only has AI as a job topic", () => {
    const jd = [
      "You will build generative AI tools and LLM pipelines for our recruitment platform.",
      "Experience with AI, ChatGPT or machine learning is a plus.",
      "You will organise your own work and own workstreams end to end.",
      "This is not a senior role; the AI team supports applicants and candidates across the UK.",
    ].join("\n");
    assert.deepEqual(scanPosting(jd).aiPolicy, []);
  });
});

describe("posting text: required CV content", () => {
  for (const s of [
    "Please ensure your CV includes your A Level (or equivalent) subjects and grades.",
    "Your CV must include your predicted degree classification.",
    "Include your UCAS points and modules studied.",
    "CVs should list all modules taken so far.",
  ]) {
    it(`detects: ${s}`, () => assert.deepEqual(scanPosting(`Intro. ${s} Thanks.`).requiredCv, [s]));
  }

  it("does not treat ordinary duties as CV requirements", () => {
    assert.deepEqual(scanPosting("You will include data from several sources. Reports must include charts.").requiredCv, []);
  });
});

describe("check_red_flags with a postingId", () => {
  const facts = { search: "placement", kind: "placement", sponsorship: "offered", roleFit: "ai-data-software", workMode: "remote", hourlyPayGbp: 14 } as const;
  const depsWith = async (text: string) => {
    const { deps } = makeDeps({});
    const dir = mkdtempSync(join(tmpdir(), "jt-posting-"));
    deps.docDir = () => dir;
    const id = /postingId: (\S+)/.exec((await runSavePosting(deps, { text })).text)![1];
    return { deps, id };
  };

  it("turns an AI-use limit into CAUTION with the note, never SKIP, and lists required CV content to check", async () => {
    const { deps, id } = await depsWith("Data placement.\nYour application should be your own work.\nPlease ensure your CV includes your A Level grades.");
    const out = await runCheckRedFlags(deps, { ...facts, postingId: id });
    assert.match(out.text, /Verdict: CAUTION/);
    assert.match(out.text, /\[ai-use-policy\] This employer limits AI use in applications: draft only, rewrite in your own words, and read their policy before submitting\./);
    assert.match(out.text, /\[cv-must-include\] .*never guess it: "Please ensure your CV includes your A Level grades\."/);
  });

  it("leaves a clean posting OK, and the verdict unchanged without a postingId", async () => {
    const { deps, id } = await depsWith("Data placement. You will build AI tools for applicants.");
    assert.match((await runCheckRedFlags(deps, { ...facts, postingId: id })).text, /Verdict: OK/);
    assert.match((await runCheckRedFlags(deps, facts)).text, /Verdict: OK/);
  });

  it("refuses an unknown postingId", async () => {
    const { deps } = await depsWith("x");
    const out = await runCheckRedFlags(deps, { ...facts, postingId: "posting-000000000000" });
    assert.equal(out.ok, false);
  });
});
