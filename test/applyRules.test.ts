import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { describe, it } from "node:test";

// /apply and its agents are prompts, so their rules cannot be run here. These tests keep each rule from being dropped
// by an edit: a rule in the wording below is what the v0.9.6 round (the Ricoh run) added.
const read = (p: string) => readFileSync(p, "utf8").replace(/\s+/g, " ");
const apply = read(".claude/commands/apply.md");
const cvWriter = read(".claude/agents/cv-writer.md");
const letterWriter = read(".claude/agents/letter-writer.md");
const reviewer = read(".claude/agents/cv-reviewer.md");

describe("/apply rules", () => {
  it("retries a refused writer with the exact errors, at most 2 extra attempts, and never edits the document itself", () => {
    assert.match(apply, /\*\*When a writer is refused, retry it\.\*\*/);
    assert.match(apply, /"REFUSED: fix exactly these and change nothing else" and its `ERRORS:` lines, unchanged/);
    assert.match(apply, /At most 2 extra attempts per document and round; if the third call is still refused, show me the errors and stop/);
    assert.match(apply, /Never edit or rebuild the document yourself/);
    assert.match(apply, /of a `DOC ID`, retry as above\./);
    assert.match(apply, /the same retry, rounds, LAST ROUND, POLISH and limit apply/);
  });

  it("never waits on a broken step, and reports a profile read from its cache", () => {
    assert.match(apply, /\*\*Never wait on a broken step\.\*\* If an agent returns neither a `VERDICT` nor a `DOC ID` \/ `ERRORS`/);
    assert.match(apply, /"WARNING: profile read from cache", tell me once, with its date, and carry on/);
  });

  it("runs one polish pass for 3 or more open style points, with no extra review, and reports what it applied", () => {
    assert.match(apply, /if \*\*3 or more `\[style\]` points\*\* are still open, run ONE polish pass/);
    assert.match(apply, /there is no review after it, so a polish never adds a fact, a source or an item/);
    assert.match(apply, /With 2 or fewer `\[style\]` points there is no polish/);
    assert.match(apply, /Never go past 3 reviews/);
    assert.match(apply, /say which style points it applied and which it skipped, from its `APPLIED:` and `SKIPPED:` lines/);
  });

  it("gives the letter writer the final CV, whose examples the letter must use", () => {
    assert.match(apply, /the final CV's `docId` \(after any polish\): the letter's main examples must be on that CV/);
  });
});

describe("writer and reviewer rules", () => {
  for (const [name, text, tool] of [
    ["cv-writer", cvWriter, "build_cv"],
    ["letter-writer", letterWriter, "build_letter"],
  ] as const) {
    it(`${name}: fixes exactly the refused errors, and polishes without new facts`, () => {
      assert.match(text, /If you are given "REFUSED" and a list of errors, your last attempt was refused/);
      assert.match(text, /fix exactly those errors/);
      assert.match(text, /\*\*POLISH\.\*\* When you are told "POLISH", you get the last `docId` and only `\[style\]` points/);
      assert.match(text, /Skip a point that would need a new fact, a new source id/);
      assert.match(text, new RegExp(`Then call \`${tool}\` as in step 4`));
      assert.match(text, /After a POLISH, also `APPLIED:` the numbers of the points you applied and `SKIPPED:` the others/);
    });
  }

  it("cv-writer builds the title and a 2-3 sentence headline from the job title's supported key words", () => {
    assert.match(cvWriter, /\*\*Use the job title's own key words\.\*\*/);
    assert.match(cvWriter, /a generic area \("Data and AI"\) where the posting's own word is supported is wrong\. Never one the profile does not support/);
    assert.match(cvWriter, /Headline \(shown as Profile\): 2 or 3 sentences, never one thin line/);
    assert.match(cvWriter, /one or two concrete strengths for THIS posting, each backed by an item the CV shows and cited/);
    assert.match(cvWriter, /Say each thing once/);
  });

  it("letter-writer uses only examples on the CV and a reason tied to the posting", () => {
    assert.match(letterWriter, /\*\*Same story as the CV\.\*\* Every project or job you use as a main example must be on the final CV/);
    assert.match(letterWriter, /\*\*A reason of its own\.\*\*/);
  });

  it("cv-reviewer labels a generic headline and a letter example missing from the CV as [content]", () => {
    assert.match(reviewer, /A title or headline that uses a generic area \("Data and AI"\) where the profile supports the posting's own word \("Automation"\) is `\[content\]`/);
    assert.match(reviewer, /\*\*Same story as the CV\.\*\* .* One the CV leaves out is `\[content\]`/);
    assert.match(reviewer, /a generic headline or title that ignores a supported key word of the job title, or a letter whose main example is not on the CV/);
  });

  it("every numbered rule list in the agents counts up without gaps or repeats", () => {
    for (const file of readdirSync(".claude/agents")) {
      const lines = readFileSync(`.claude/agents/${file}`, "utf8").split("\n");
      let last = 0;
      for (const line of lines) {
        const n = /^(\d+)\. /.exec(line)?.[1];
        if (n === undefined) continue;
        const value = Number(n);
        // The reviewer's "For a letter also check" list goes on from its shared 1-5, after the CV-only 6-8.
        assert.ok(value === last + 1 || value === 1 || (value === 6 && last === 8), `${file}: "${line.slice(0, 40)}" after ${last}`);
        last = value;
      }
    }
  });

  it("names only tools the server has", () => {
    const tools = new Set(
      readdirSync("src/tools")
        .flatMap((f) => [...readFileSync(`src/tools/${f}`, "utf8").matchAll(/registerTool\(\s*"([a-z_]+)"/g)].map((m) => m[1]!))
    );
    assert.equal(tools.size, 15);
    const used = [apply, cvWriter, letterWriter, reviewer].flatMap((t) => [...t.matchAll(/mcp__job-tracker__([a-z_]+)/g)].map((m) => m[1]!));
    assert.deepEqual(used.filter((t) => !tools.has(t)), []);
  });
});

// v0.9.6 addendum: the posting's own text (AI-use limits, required CV content).
describe("/apply: AI-use limits and required CV content", () => {
  it("passes the postingId to check_red_flags and never stops on an AI-use limit, printing its note at the top and in the summary", () => {
    assert.match(apply, /Call `check_red_flags` with the `postingId`/);
    assert.match(apply, /An `\[ai-use-policy\]` warning never stops the run:\*\* print its note at the top of your next message and again in the final summary/);
    assert.match(apply, /the `\[ai-use-policy\]` note, if step 2 gave one/);
  });

  it("gives the writer the required CV content and reports each item with no source as a [content] gap, never filled in", () => {
    assert.match(apply, /Keep each `\[cv-must-include\]` line: they are the MUST INCLUDE lines of step 4/);
    assert.match(apply, /the MUST INCLUDE lines from step 2, quoted as the posting words them/);
    assert.match(apply, /each `MISSING:` item from the writer as a `\[content\]` gap for me to fill in the profile \(never fill it in yourself\)/);
    assert.match(cvWriter, /If the profile has no source for an item, leave it out and list it under `MISSING:`; never guess or invent a grade, a subject or a number/);
    assert.match(cvWriter, /`MISSING:` each item the profile has no source for, or `MISSING: none`/);
  });
});
