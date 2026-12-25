import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import type * as z from "zod/v4";
import { letterSchema, resolveLetter, validateLetter } from "../src/cv/letter.ts";
import { renderLetterBody } from "../src/cv/render/txt.ts";
import { parseProfile } from "../src/profile/parse.ts";
import { runBuildLetter, type buildLetterInput } from "../src/tools/buildLetter.ts";
import { makeDeps, TODAY } from "./fixtures/sampleTracker.ts";
import { unzip } from "./fixtures/unzip.ts";

const PROFILE = `# Synthetic profile
## Contact
- Name: Sam Example
- Email: sam@example.com
## Target
- 12-month data placement starting June 2027
## Education
### BSc Computer Science | Example University | 2026 - 2030
- Studying machine learning #python
## Experience
### Data Analyst | Example Analytics | Remote | Jun 2026 - Present
- Cleaned 1500 client records and cut errors by 20%
## Never claim
- No Azure experience
`;
const profile = parseProfile(PROFILE);
const JOB = "experience/data-analyst#1";

type Letter = z.input<typeof letterSchema>;
type Paragraph = Letter["paragraphs"][number];
/** Neutral words, so a test paragraph reaches the length the letter needs. */
const padding = (words: number): Paragraph => ({ text: "Careful clear reports help people decide. ".repeat(Math.ceil(words / 6)).split(" ").slice(0, words).join(" "), sources: [JOB] });
const wordsIn = (text: string) => text.split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w)).length;
/** A letter of exactly `total` words with this first paragraph. */
const letter = (text: string, over: Partial<Letter> = {}, total = over.kind === "indeed-message" ? 80 : 300): Letter => ({
  target: { company: "Acme & Co", role: "2027 Embedded Placement (UK) - Data/AI" },
  kind: "cover-letter",
  paragraphs: [{ text, sources: [JOB] }, padding(total - wordsIn(text))],
  ...over,
});
const messages = (doc: Letter, employerFacts: string[] = [], keywords: string[] = []) =>
  validateLetter(letterSchema.parse(doc), profile, employerFacts, keywords).map((e) => `${e.where}: ${e.message}`).join("\n");

describe("validateLetter", () => {
  it("accepts a letter whose facts are in the sources, including the item's heading", () => {
    assert.equal(messages(letter("At Example Analytics, since June 2026, I have cleaned 1,500 records and cut errors by 20%.")), "");
  });

  it("applies the CV's rules to every paragraph", () => {
    assert.match(messages(letter("I cleaned 2,000 records.")), /paragraph 1: "2,000" is not in the cited sources/);
    assert.match(messages(letter("I know Azure.")), /"Never claim" term.*Azure/);
    assert.match(messages(letter("I led the cleaning.")), /Says "led"/);
    assert.match(messages(letter("I know Rust."), [], ["Rust"]), /no evidence in the profile: Rust/);
    const tagged = letter("x");
    tagged.paragraphs[0] = { text: "I study machine learning in Python.", sources: ["education/bsc-computer-science#1"] };
    assert.match(messages(tagged), /Mentions "Python", which the sources only tag/);
    const cite = (sources: string[]) => messages({ ...letter("x"), paragraphs: [{ text: "I clean records.", sources }, padding(297)] });
    assert.match(cite([]), /paragraph 1: No sources/);
    assert.match(cite(["contact#1"]), /Unknown source "contact#1"/);
  });

  it("allows an employer number only from employerFacts, and never a skill", () => {
    const doc = letter("Your team of 40 analysts is where I would like to learn.");
    assert.match(messages(doc), /"40" is not in the cited sources/);
    assert.equal(messages(doc, ["You will join a team of 40 analysts"]), "");
    assert.match(messages(letter("I use Azure and Rust."), ["We use Azure and Rust"], ["Rust"]), /Azure[\s\S]*Rust/);
  });

  it("lets a letter name the job, but only as a whole name", () => {
    const text = "I am applying for the 2027 Embedded Placement (UK) - Data/AI at Acme & Co.";
    assert.equal(messages(letter(text), [], ["embedded"]), "");
    assert.match(messages(letter("I build embedded systems."), [], ["embedded"]), /embedded/);
    // A one-letter or invisible name must not blank out the text around it.
    for (const company of ["z", "\u200b"]) {
      assert.match(messages(letter("I know Azure.", { target: { company, role: "Analyst" } })), /Azure/);
    }
  });

  it("lets a letter name a whole part of the job title, and nothing else around it", () => {
    const target = { company: "Ricoh", role: "2027/28 Placement - Data Analysis & Automation Intern - London" };
    const kw = ["Automation", "Data Analysis"];
    const ok = (text: string) => assert.equal(messages(letter(text, { target }), [], kw), "", text);
    ok("I am applying for the Data Analysis & Automation Internship at Ricoh.");
    ok("I would like to join as a Data Analysis & Automation Intern, through the 2027/28 Placement.");
    ok("I am applying to Ricoh's Data Analysis & Automation Interns programme.");
    // Outside the title, the same word is still a claim the sources must back.
    assert.match(messages(letter("I am applying for the Data Analysis & Automation Internship. I enjoy Automation.", { target }), [], kw), /Automation/);
    // Part of a segment is not the segment.
    assert.match(messages(letter("I enjoy Automation Intern work.", { target }), [], kw), /Automation/);
    // A one-word segment is not exempt.
    const short = { company: "Ricoh", role: "Placement - Automation - London" };
    assert.match(messages(letter("I enjoy Automation.", { target: short }), [], kw), /Automation/);
  });

  it("greets by UK convention", () => {
    const resolved = (over: Partial<Letter>) => resolveLetter(letterSchema.parse(letter("I clean records.", over)), profile);
    const plain = resolved({});
    assert.deepEqual([plain.greeting, plain.signOff], ["Dear Hiring Manager,", "Yours faithfully,"]);
    const named = resolved({ greeting: "Dear Jo Bloggs," });
    assert.deepEqual([named.greeting, named.signOff], ["Dear Jo Bloggs,", "Yours sincerely,"]);
    assert.equal(resolved({ kind: "indeed-message" }).signOff, "Kind regards,");

    const greet = (over: Partial<Letter>, facts: string[] = []) => messages(letter("I clean records.", over), facts);
    assert.match(greet({ greeting: "Dear Jo Bloggs" }), /greeting: "Jo Bloggs" is not in employerFacts/);
    assert.equal(greet({ greeting: "Dear Jo Bloggs" }, ["Contact: Jo Bloggs, HR"]), "");
    assert.match(greet({ greeting: "Dear Ms Bloggs" }, ["Contact: Jo Bloggs, HR"]), /not in employerFacts/);
    assert.match(greet({ greeting: "Hi there" }), /Start with "Dear"/);
    assert.match(greet({ signOff: "Yours sincerely" }), /signOff: Use "Yours faithfully"/);
    assert.equal(greet({ signOff: "Yours faithfully," }), "");
  });

  it("keeps each kind within its length", () => {
    const length = (kind: Letter["kind"], total: number) => messages(letter("I clean records.", { kind }, total));
    for (const [kind, min, max] of [["cover-letter", 250, 400], ["indeed-message", 60, 120]] as const) {
      assert.equal(length(kind, min), "");
      assert.equal(length(kind, max), "");
      assert.match(length(kind, min - 1), new RegExp(`length: The paragraphs have ${min - 1} words`));
      assert.match(length(kind, max + 1), new RegExp(`needs ${min} to ${max}`));
    }
  });
});

describe("gap sentence", () => {
  const KEYWORDS = ["Perl", "Rust", "machine learning"];
  const gapped = (sentence: string, over: Partial<Letter> = {}, keyword = "Perl") => letter("I cleaned records.", { gap: { keyword, sentence }, ...over });
  const OK = "I have not yet used Perl and plan to learn it before the placement starts.";

  it("allows one honest sentence about a required skill the profile lacks, at the end of the paragraph before the closing one", () => {
    assert.equal(messages(gapped(OK), [], KEYWORDS), "");
    const resolved = resolveLetter(letterSchema.parse(gapped(OK)), profile);
    assert.ok(resolved.paragraphs[0]!.endsWith(`I cleaned records. ${OK}`), resolved.paragraphs[0]);
    assert.equal(resolved.paragraphs.length, 2);
  });

  it("refuses a keyword that is not a real gap of this job", () => {
    assert.match(messages(gapped(OK), [], []), /gap: "Perl" is not one of jobKeywords/);
    const learning = "I have not yet used machine learning at work and plan to learn more.";
    assert.match(messages(gapped(learning, {}, "machine learning"), [], KEYWORDS), /gap: The profile has evidence for "machine learning"/);
  });

  it("refuses two sentences, more than 30 words, and an Indeed message", () => {
    assert.match(messages(gapped("I have not yet used Perl. I plan to learn it."), [], KEYWORDS), /gap: Write exactly one sentence/);
    const long = `I have not yet used Perl and plan to learn it ${"step by step ".repeat(6)}before the placement.`;
    assert.match(messages(gapped(long), [], KEYWORDS), /gap: The sentence has 3\d words; at most 30/);
    assert.match(messages(gapped(OK, { kind: "indeed-message" }), [], KEYWORDS), /gap: A gap sentence belongs only in a cover letter/);
  });

  it("refuses a claim of use or experience", () => {
    for (const claim of ["I used Perl in a basic script.", "I am proficient in Perl but have not yet used it at work.", "I plan to use Perl."]) {
      assert.match(messages(gapped(claim), [], KEYWORDS), /gap: Say that "Perl" is not yet used or is being learned/, claim);
    }
  });

  it("exempts only its own keyword: numbers, other gaps and leadership verbs are checked as anywhere else", () => {
    assert.match(messages(gapped("I have not yet used Perl in 3 projects but plan to learn it."), [], KEYWORDS), /gap: "3" is not in the cited sources/);
    assert.match(messages(gapped("I have not yet used Perl or Rust and plan to learn both."), [], KEYWORDS), /gap: Uses job keyword\(s\) with no evidence in the profile: Rust/);
    assert.match(messages(gapped("I have not yet used Perl, though I led a team that plans to learn it."), [], KEYWORDS), /gap: Says "led"/);
  });
});

describe("build_letter", () => {
  let dir: string;
  before(async () => {
    dir = await mkdtemp(join(tmpdir(), "jt-letter-"));
  });
  after(async () => {
    await rm(dir, { recursive: true, force: true });
  });
  const run = (folder: string, input: z.input<typeof buildLetterInput>) => {
    const { deps } = makeDeps({}, {}, PROFILE);
    deps.cvDir = () => join(dir, folder);
    return runBuildLetter(deps, input);
  };
  const exists = (folder: string) => stat(join(dir, folder)).then(() => true, () => false);
  const GOOD = letter("I cleaned 1,500 records and cut errors by 20%.");

  it("writes a cover letter as three files with the same content, and never overwrites", async () => {
    const out = await run("all", { letter: GOOD });
    assert.equal(out.ok, true, out.text);
    const folder = join(dir, "all", `${TODAY}-acme-co`);
    const stem = join(folder, "Sam_Example_Cover_Letter_Acme_Co");
    const txt = await readFile(`${stem}.txt`, "utf8");
    assert.ok(txt.startsWith("Sam Example\nsam@example.com\n\nDear Hiring Manager,\n\nI cleaned 1,500 records"), txt);
    assert.ok(txt.endsWith("\n\nYours faithfully,\nSam Example\n"), txt);
    const xml = unzip(await readFile(`${stem}.docx`), "word/document.xml");
    for (const part of ["Dear Hiring Manager,", "I cleaned 1,500 records and cut errors by 20%.", "Yours faithfully,"]) assert.ok(xml.includes(part), part);
    assert.equal((await readFile(`${stem}.pdf`)).toString("latin1", 0, 4), "%PDF");

    assert.match((await run("all", { letter: GOOD })).text, /Acme_Co-2\.docx/);
    assert.equal((await readdir(folder)).length, 6);
  });

  it("writes nothing on a dry run, a refusal or an Indeed message", async () => {
    const dry = await run("none", { letter: GOOD, dryRun: true });
    assert.match(dry.text, /^DRY RUN: cover letter[\s\S]*Dear Hiring Manager,[\s\S]*Words: 300\./);
    const refused = await run("none", { letter: letter("I cleaned 9 records.") });
    assert.equal(refused.ok, false);
    assert.match(refused.text, /Letter refused: 1 error\(s\)/);
    const indeed = letter("I cleaned 1,500 records.", { kind: "indeed-message" });
    const message = await run("none", { letter: indeed });
    assert.equal(message.ok, true, message.text);
    assert.ok(message.text.includes(renderLetterBody(resolveLetter(letterSchema.parse(indeed), profile))));
    assert.ok(!message.text.includes("sam@example.com"));
    assert.equal(await exists("none"), false);
  });

  it("refuses a cover letter longer than one page", async () => {
    assert.match((await run("none", { letter: GOOD, dryRun: true })).text, /PDF pages: 1\./);
    const paragraphs = Array.from({ length: 50 }, () => padding(6));
    const out = await run("none", { letter: { ...GOOD, paragraphs } });
    assert.equal(out.ok, false);
    assert.match(out.text, /\[length\] The PDF has 2 A4 pages; the limit is 1/);
  });
});
