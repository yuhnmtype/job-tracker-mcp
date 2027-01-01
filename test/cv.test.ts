import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { after, before, describe, it } from "node:test";
import type * as z from "zod/v4";
import { defaultCvDir } from "../src/cv/output.ts";
import { contactOf, degreeOf, orderSections, resolveCv } from "../src/cv/resolve.ts";
import { renderTxt } from "../src/cv/render/txt.ts";
import { cvSchema } from "../src/cv/schema.ts";
import { neverClaimTerms, numberTokens, validateCv } from "../src/cv/validate.ts";
import { parseProfile } from "../src/profile/parse.ts";
import { buildCvInput, runBuildCv } from "../src/tools/buildCv.ts";
import { runGetProfile } from "../src/tools/getProfile.ts";
import { makeDeps, TODAY } from "./fixtures/sampleTracker.ts";
import { unzip } from "./fixtures/unzip.ts";

const PROFILE = `# Synthetic profile
## Contact
- Name: Sam Example (Example Sam)
- Email: sam@example.com
- Phone: 01632 960123
- Location: Anytown, UK
- Date of birth: 1 Jan 1990
- GitHub: github.com/sam-example

## Education
### BSc Computer Science | Example University | 2026 - 2030
- Studying data structures and web development #python

## Experience
### Data Analyst | Example Analytics | Remote | Jun 2026 - Present
- Cleaned 1500 client records with Python and cut errors by 20% #python
- Built weekly dashboards for a budget of £25,878

## Projects
### Match Model | Python | 2025 | github.com/sam-example/match
- Wrote 12 unit tests for a statistical model
- Deployed a demo to Azure

### Match Model | TypeScript | 2026
- Rebuilt the model as a web app

## Skills
- Languages: Python, TypeScript
- Tools: Git

## Never claim
- No UK driving licence
- Not a UK citizen and no security clearance
- No Azure certification or CI/CD experience
- No hackathon prize or win: took part only. Say designed or tested
`;
const profile = parseProfile(PROFILE);

type CvInput = z.input<typeof cvSchema>;
type Section = CvInput["sections"][number];
const cv = (sections: Section[], headline?: string): CvInput => ({ target: { company: "Acme & Co", role: "Data Placement" }, headline, sections });
const validate = (doc: CvInput, jobKeywords?: string[]) => validateCv(cvSchema.parse(doc), profile, jobKeywords);

const JOB = "experience/data-analyst";
const MODEL = "projects/match-model";
/** One bullet under an item, cited from that item. */
const bullet = (text: string, sources = [`${JOB}#1`], ref = JOB) => cv([{ heading: "Work", items: [{ ref, bullets: [{ text, sources }] }] }]);
const messages = (doc: CvInput, keywords?: string[]) => validate(doc, keywords).errors.map((e) => e.message).join("\n");
const passes = (doc: CvInput, keywords?: string[]) => assert.deepEqual(validate(doc, keywords).errors, []);

const GOOD = cv(
  [
    { heading: "Education", items: [{ ref: "education/bsc-computer-science", bullets: [{ text: "Data structures and web development", sources: ["education/bsc-computer-science#1"] }] }] },
    { heading: "Experience", items: [{ ref: JOB, bullets: [{ text: "Cleaned 1,500 records in Python, cutting errors by 20%", sources: [`${JOB}#1`] }] }] },
    { heading: "Projects", items: [{ ref: MODEL, bullets: [{ text: "Tested a statistical model with 12 unit tests", sources: [`${MODEL}#1`] }] }] },
    { heading: "Skills", lines: [{ text: "Python, TypeScript, Git", sources: ["skills#1", "skills#2"] }] },
  ],
  "Computer Science student (2026 - 2030) who cleaned 1,500 records in Python."
);

describe("profile ids", () => {
  it("numbers items, bullets and loose lines, and separates repeated titles", () => {
    const projects = profile.sections.find((s) => s.key === "projects")!;
    assert.deepEqual(projects.items.map((i) => i.id), [MODEL, `${MODEL}-2`]);
    assert.deepEqual(projects.items[0]!.bullets.map((b) => b.id), [`${MODEL}#1`, `${MODEL}#2`]);
    assert.deepEqual(profile.sections.find((s) => s.key === "skills")!.loose.map((b) => b.id), ["skills#1", "skills#2"]);
  });

  it("stays unique when a title looks like a numbered one, or a section name repeats", () => {
    const p = parseProfile("## A\n- x\n### T 2\n### T\n### T\n## A\n- y\n### T\n### 日本");
    assert.deepEqual(p.sections.flatMap((s) => s.items.map((i) => i.id)), ["a/t-2", "a/t", "a/t-3", "a/t-4", "a/untitled"]);
    assert.deepEqual(p.sections.flatMap((s) => s.loose.map((b) => b.id)), ["a#1", "a#2"]);
  });

  it("does not depend on tags, and drops accents", () => {
    assert.equal(parseProfile("## P\n### Đồ án Café #x").sections[0]!.items[0]!.id, "p/do-an-cafe");
  });

  it("are shown by get_profile, with the same ids in a filtered view, but not on contact lines", async () => {
    const { deps } = makeDeps({}, {}, PROFILE);
    const all = (await runGetProfile(deps, { includeContact: true })).text;
    assert.match(all, /- Deployed a demo to Azure \[projects\/match-model#2\]/);
    assert.match(all, /### Match Model \| TypeScript \| 2026 \[projects\/match-model-2\]/);
    assert.match(all, /- Tools: Git \[skills#2\]/);
    assert.match(all, /- Email: sam@example\.com$/m);
    const filtered = (await runGetProfile(makeDeps({}, {}, "## P\n### T | O\n- a #x\n- b #y").deps, { tags: ["y"] })).text;
    assert.match(filtered, /- b #y \[p\/t#2\]/);
  });
});

describe("numberTokens", () => {
  const keys = (s: string) => [...numberTokens(s).keys()];
  it("normalises separators, money, scales, words and months", () => {
    assert.deepEqual(keys("1,500"), ["1500"]);
    assert.deepEqual(keys("£25,878"), ["25878"]);
    assert.deepEqual(keys("10k and £1.5m"), ["10000", "1500000"]);
    assert.deepEqual(keys("five"), ["5"]);
    assert.deepEqual(keys("20 per cent"), ["20%"]);
    assert.deepEqual(keys("June 2026"), ["2026", "jun"]);
    assert.deepEqual(keys("may march on"), []);
    assert.deepEqual(keys("2024,2025"), ["2024", "2025"]);
  });
});

describe("validateCv: errors", () => {
  it("accepts a good CV without warnings", () => assert.deepEqual(validate(GOOD), { errors: [], warnings: [] }));

  it("refuses an unknown item and an unknown source", () => {
    assert.match(messages(bullet("Cleaned records", [`${JOB}#1`], "experience/ceo")), /Unknown item "experience\/ceo"/);
    assert.match(messages(bullet("Cleaned records", [`${JOB}#9`])), /Unknown source "experience\/data-analyst#9"/);
  });

  it("refuses a line without sources", () => {
    assert.match(messages(bullet("Cleaned records", [])), /No sources/);
  });

  it("never takes Contact or Never claim lines as evidence", () => {
    const line = (id: string) => cv([{ heading: "Skills", lines: [{ text: "Holds a driving licence", sources: [id] }] }]);
    assert.match(messages(line("neverclaim#1")), /Unknown source/);
    assert.match(messages(line("contact#1")), /Unknown source/);
  });

  it("refuses a bullet that credits an item with another item's work", () => {
    assert.match(messages(bullet("Rebuilt the model", [`${MODEL}-2#1`])), /does not belong to experience\/data-analyst/);
  });

  it("refuses numbers, percentages, money, years and dates that the sources do not state", () => {
    for (const text of ["Cleaned 2,000 records", "Cut errors by 25%", "Cut 20 errors", "Saved £500", "Cleaned records in 2024", "Cleaned records in June", "Led five people"]) {
      assert.match(messages(bullet(text)), /is not in the cited sources/, text);
    }
    passes(bullet("Cleaned 1,500 records, cutting errors by 20 percent"));
    passes(bullet("Reported on a 25878 pound budget", [`${JOB}#2`]));
  });

  it("checks the headline against every item in the CV, and only those", () => {
    const sections = bullet("Cleaned records").sections;
    passes(cv(sections, "Analyst since 2026 with a £25,878 budget"));
    assert.match(messages(cv(sections, "Wrote 12 tests")), /"12" is not in the cited sources/);
  });

  it("lets the headline use Target and Work authorisation lines, but not Contact, an invented number or an unshown Skills line", () => {
    const p = parseProfile(`${PROFILE}\n## Target\n- 18-month data placement\n## Work authorisation\n- Student visa until 2031\n## Forms\n- Give 77 as the code\n`.replace("Git\n", "Git, Power BI (course only)\n").replace("- No UK driving", "- No Power BI project\n- No UK driving"));
    const check = (headline: string) => validateCv(cvSchema.parse(cv(bullet("Cleaned records").sections, headline)), p).errors.map((e) => e.message);
    assert.deepEqual(check("Seeking an 18-month data placement"), []);
    assert.deepEqual(check("Student with a visa until 2031"), []);
    assert.match(check("Code 77").join(), /"77" is not/);
    assert.match(check("Analyst with Power BI").join(), /"Never claim" term.*Power BI/);
    assert.match(check("Seeking a 24-month data placement").join(), /"24" is not in the cited sources/);
    assert.match(check("Born in 1990").join(), /"1990" is not in the cited sources/);
  });

  it("refuses Never claim terms unless the cited source states them", () => {
    for (const text of ["Full driving license", "Holds a licence", "Security clearance held", "Set up CI/CD", "Won a hackathon", "Prize for cleaning records", "Used Az\u200bure"]) {
      assert.match(messages(bullet(text)), /"Never claim" term/, text);
    }
    passes(bullet("Deployed the demo to Azure", [`${MODEL}#2`], MODEL));
    passes(bullet("Designed and tested the cleaning of records"));
  });

  it("refuses leadership verbs that the cited sources do not use in some form", () => {
    const check = (text: string, source: string) => {
      const p = parseProfile(`## Contact\n- Name: Sam\n## Experience\n### Job | Org | 2026\n- ${source}`);
      return validateCv(cvSchema.parse(bullet(text, ["experience/job#1"], "experience/job")), p).errors.map((e) => e.message).join();
    };
    assert.equal(check("Led the database module", "Leads the database module"), "");
    assert.equal(check("Led the group", "Team leader of the group"), "");
    assert.match(check("Led a team of analysts", "Helped businesses"), /Says "led" but the sources do not/);
    assert.match(check("Managed the Pharmacy Management System", "Tested the Pharmacy Management System"), /Says "managed"/);
    assert.match(check("Owned the reports", "Explained reports to business owners in their own words"), /Says "owned"/);
    assert.match(check("Directed customers", "Had direct contact with customers"), /Says "directed"/);
    assert.match(check("Founded a wrong label fix", "Found wrong labels"), /Says "founded"/);
    assert.equal(check("Direct contact with customers at their own site", "Had direct contact with customers"), "");
    const headline = { ...bullet("Cleaned records"), headline: "Analyst who led a team" };
    assert.match(messages(headline), /Says "led"/);
  });

  it("refuses a skill that the sources only tag", () => {
    const check = (text: string, heading: string, source: string, headline?: string) => {
      const p = parseProfile(`## Contact\n- Name: Sam\n## Education\n### ${heading}\n- ${source}`);
      const doc = cv([{ heading: "Work", items: [{ ref: "education/degree", bullets: [{ text, sources: ["education/degree#1"] }] }] }], headline);
      return validateCv(cvSchema.parse(doc), p).errors.map((e) => `${e.where}: ${e.message}`).join();
    };
    const plain = "Degree | Uni | 2026";
    const tagged = "First years, including machine learning (Perceptron) #python";
    const refused = /Mentions "Python", which the sources only tag; say it in the profile text first/;
    assert.match(check("Machine learning in Python", plain, tagged), refused);
    assert.equal(check("Machine learning in Python", plain, "Machine learning in Python (Perceptron) #python"), "");
    assert.match(check("Machine learning", plain, tagged, "Student who uses Python"), /^headline: Mentions "Python"/);
    assert.match(check("Reports in Power BI", `${plain} #power-bi`, "Wrote reports"), /Mentions "Power BI"/);
    // The heading's own text states the skill; the CV prints it above the bullet.
    assert.equal(check("Machine learning in Python", "Degree | Python, SQL | 2026", tagged), "");
  });

  it("refuses a skill of the profile that the cited sources do not state", () => {
    const p = parseProfile(PROFILE.replace("- Tools: Git", "- Tools: Git, Docker Compose (local use), Power BI").replace("tests for a statistical model", "tests for a statistical model #unit-testing"));
    const check = (doc: CvInput, keywords?: string[]) => validateCv(cvSchema.parse(doc), p, keywords).errors.map((e) => `${e.where}: ${e.message}`).join("\n");
    const unstated = (word: string) => new RegExp(`Mentions "${word}", which the cited sources do not state`);
    assert.match(check(bullet("Cleaned records with Docker")), unstated("Docker"));
    assert.match(check(bullet("Cleaned records with TypeScript")), unstated("TypeScript"));
    assert.match(check(bullet("Cleaned records with unit testing")), unstated("unit testing"));
    assert.match(check({ ...bullet("Cleaned records"), headline: "Analyst who uses Docker" }), /^headline: Mentions "Docker"/);
    // One message for the whole name, not one more for "Docker".
    assert.equal(check(bullet("Cleaned records with Docker Compose")).split("\n").length, 1);

    const skills = (text: string, source: string) => cv([{ heading: "Skills in Git", lines: [{ text, sources: [source] }] }]);
    assert.equal(check(skills("Docker Compose, Docker", "skills#2")), "");
    assert.match(check(skills("Python, Git", "skills#1")), unstated("Git"));

    // Ordinary words, a lower-case "power" and the label "Tools" are not skills.
    assert.equal(check(bullet("Cleaned records carefully with power tools")), "");
    // A keyword the profile has elsewhere must be in this line's source too.
    assert.match(check(bullet("Cleaned records with web development"), ["web development"]), unstated("web development"));
  });

  it("allows a Never claim term that the text itself negates, but not \"not only\"", () => {
    const p = parseProfile(PROFILE.replace("- No UK driving", "- Not a real-world predictor\n- No UK driving"));
    const check = (text: string) => validateCv(cvSchema.parse(bullet(text)), p).errors.map((e) => e.message).join();
    for (const text of ["Illustrative, not a real-world predictor", "Cleaned records with no Azure", "No driving licence", "Without CI/CD"]) {
      assert.equal(check(text), "", text);
    }
    for (const text of [
      "A real-world predictor",
      "Used not only Azure but Python",
      "Used not Git but Azure",
      "Not without Azure",
      "Could not wait. Azure certified",
      "Without delay, Azure set up",
      "Never late and always very keen on Azure",
      "No Azure at first, then Azure daily",
    ]) {
      assert.match(check(text), /"Never claim" term/, text);
    }
  });

  it("checks section headings too", () => {
    assert.match(messages(cv([{ heading: "Azure Certified", lines: [{ text: "Git", sources: ["skills#2"] }] }])), /"Never claim" term/);
  });

  it("refuses gap keywords of this job", () => {
    const doc = bullet("Cleaned records with Python and Rust");
    passes(doc);
    assert.match(messages(doc, ["Python", "Rust"]), /no evidence in the profile: Rust/);
    passes(bullet("Cleaned records with Python"), ["Python", "Rust"]);
  });

  it("refuses a profile without a name", () => {
    const p = parseProfile("## Skills\n- Git");
    const doc = cvSchema.parse(cv([{ heading: "Skills", lines: [{ text: "Git", sources: ["skills#1"] }] }]));
    assert.match(validateCv(doc, p).errors[0]!.message, /no "- Name/);
  });

  it("takes terms from what a line denies, not from advice on what to say", () => {
    const terms = neverClaimTerms(profile);
    for (const t of ["driving licence", "security clearance", "Azure", "CI/CD", "prize", "won"]) assert.ok(terms.includes(t), t);
    for (const t of ["designed", "tested", "UK", "experience", "took"]) assert.ok(!terms.includes(t), t);
    assert.ok(neverClaimTerms(parseProfile("## Never claim\n- Azure\n- Never say: award")).join() === "Azure,award");
  });
});

describe("validateCv: warnings", () => {
  const warned = (doc: CvInput) => validate(doc).warnings.map((w) => `${w.where}: ${w.message}`).join("\n");

  it("warns about a reused source and an item without bullets", () => {
    const b = { text: "Cleaned records", sources: [`${JOB}#1`] };
    assert.match(warned(cv([{ heading: "Work", items: [{ ref: JOB, bullets: [b, b] }] }])), /Cited by 2 bullets/);
    assert.match(warned(cv([{ heading: "Work", items: [{ ref: JOB }] }])), /has no bullets/);
  });

});

describe("schema, contact and text", () => {
  it("refuses fields Claude must not write, such as dates", () => {
    const doc = { ...GOOD, sections: [{ heading: "Work", items: [{ ref: JOB, dates: "2019 - 2026", bullets: [] }] }] };
    assert.equal(cvSchema.safeParse(doc).success, false);
  });

  it("uses only the known contact fields and the first form of the name", () => {
    assert.deepEqual(contactOf(profile), { name: "Sam Example", line: "sam@example.com | 01632 960123 | Anytown, UK | github.com/sam-example" });
  });

  it("renders plain text with headings and facts copied from the profile", () => {
    const txt = renderTxt(resolveCv(cvSchema.parse(GOOD), profile));
    assert.ok(txt.startsWith("Sam Example\nsam@example.com | "));
    assert.match(txt, /\n\nPROFILE\nComputer Science student/);
    assert.match(txt, /\nEXPERIENCE\nData Analyst \| Example Analytics \| Remote \| Jun 2026 - Present\n- Cleaned 1,500 records/);
    // The General CV's order, whatever the document's: Profile, Skills, Experience, Projects, Education and certifications.
    const order = ["PROFILE", "SKILLS", "EXPERIENCE", "PROJECTS", "EDUCATION AND CERTIFICATIONS"].map((h) => txt.indexOf(`\n${h}\n`));
    assert.ok(order.every((i, n) => i > 0 && (n === 0 || i > order[n - 1]!)), txt);
    assert.match(txt, /\nEDUCATION AND CERTIFICATIONS\nBSc Computer Science \| Example University \| 2026 - 2030\n- Data structures and web development\n$/);
    assert.ok(!txt.includes("1990"));
  });
});

describe("layout: title and section order", () => {
  const sections = (headings: string[]) => headings.map((heading) => ({ heading, items: [], lines: [`${heading} line`] }));

  it("puts known sections in the General CV's order, merges Education and Certifications, and keeps others last", () => {
    const out = orderSections(sections(["Certifications", "Interests", "Projects", "Education", "Relevant Experience", "Technical Skills"]));
    assert.deepEqual(out.map((s) => s.heading), ["Skills", "Experience", "Projects", "Education and certifications", "Interests"]);
    assert.deepEqual(out[3]!.lines, ["Certifications line", "Education line"]);
  });

  it("adds the degree from the profile after the title, and shows no title line without one", () => {
    const withTitle = resolveCv(cvSchema.parse({ ...GOOD, title: "Computer Science Placement" }), profile);
    assert.equal(withTitle.title, "Computer Science Placement | BSc Computer Science, Example University");
    assert.match(renderTxt(withTitle), /^Sam Example\nComputer Science Placement \| BSc Computer Science, Example University\nsam@example\.com/);
    assert.equal(resolveCv(cvSchema.parse(GOOD), profile).title, undefined);
    assert.equal(degreeOf(parseProfile("## Education\n### BSc (Hons) Computer Science | University of the West of England (UWE Bristol) | 2026")), "BSc (Hons) Computer Science, UWE Bristol");
  });

  it("takes title words only from the Target, Education and Work authorisation lines", () => {
    const p = parseProfile(`${PROFILE}\n## Target\n- A 12-month placement in data or AI\n\n## Work authorisation\n- Student visa\n`);
    const titled = (title: string) => validateCv(cvSchema.parse({ ...GOOD, title }), p).errors.map((e) => `${e.where}: ${e.message}`).join("\n");
    assert.equal(titled("Data / AI Placement Student"), "");
    assert.equal(titled("Data and AI Placement Student"), "");
    assert.match(titled("Senior Data Engineer"), /^title: Uses word\(s\) not in the profile's Target, Education or Work authorisation lines: Senior, Engineer\.$/);
    assert.match(titled("Azure Placement Student"), /title: .*Azure/);
    assert.match(titled("12-month Data Placement Student"), /^$/);
    assert.match(titled("24-month Data Placement"), /title: .*"24"/);
    assert.match(titled("Data Placement | MSc"), /title: Give only the role part/);
  });
});

describe("build_cv", () => {
  let dir: string;
  before(async () => {
    dir = await mkdtemp(join(tmpdir(), "jt-cv-"));
  });
  after(async () => {
    await rm(dir, { recursive: true, force: true });
  });
  const run = (folder: string, input: z.input<typeof buildCvInput>, profileText = PROFILE) => {
    const { deps } = makeDeps({}, {}, profileText);
    deps.cvDir = () => join(dir, folder);
    return runBuildCv(deps, input);
  };
  const exists = (folder: string) => stat(join(dir, folder)).then(() => true, () => false);

  it("writes the three files with the same content and a safe name", async () => {
    const out = await run("all", { cv: GOOD });
    assert.equal(out.ok, true, out.text);
    assert.match(out.text, /Words: \d+\. PDF pages: 1\. Last page: about \d+ lines\.\nNo warnings\./);
    const folder = join(dir, "all", `${TODAY}-acme-co`);
    const stem = join(folder, "Sam_Example_CV_Acme_Co");
    assert.deepEqual((await readdir(folder)).sort(), ["docx", "pdf", "txt"].map((f) => `${basename(stem)}.${f}`));
    for (const f of ["docx", "pdf", "txt"]) assert.ok(out.text.includes(`${stem}.${f}`));

    assert.match(await readFile(`${stem}.txt`, "utf8"), /Tested a statistical model with 12 unit tests/);
    const xml = unzip(await readFile(`${stem}.docx`), "word/document.xml");
    assert.ok(xml.includes("Sam Example"));
    assert.ok(xml.includes("Tested a statistical model with 12 unit tests"));
    assert.ok(!xml.includes("<w:tbl>"));
    assert.match(xml, /w:w="11906" w:h="16838"/);
    const pdf = await readFile(`${stem}.pdf`);
    assert.equal(pdf.toString("latin1", 0, 4), "%PDF");
    assert.ok(pdf.length > 1500);
  });

  it("never overwrites: a second CV gets -2 for the whole set", async () => {
    await run("twice", { cv: GOOD, formats: ["txt"] });
    const out = await run("twice", { cv: GOOD, formats: ["pdf", "txt"] });
    assert.match(out.text, /Acme_Co-2\.pdf/);
    assert.match(out.text, /Acme_Co-2\.txt/);
    assert.equal((await readdir(join(dir, "twice", `${TODAY}-acme-co`))).length, 3);
  });

  it("writes nothing when the CV is refused, and lists every error", async () => {
    const out = await run("refused", { cv: bullet("Won £500 in 2019") });
    assert.equal(out.ok, false);
    assert.match(out.text, /CV refused: 3 error\(s\)\. No files were written/);
    assert.match(out.text, /\[Work > experience\/data-analyst > bullet 1\] "£?500"/);
    assert.equal(await exists("refused"), false);
  });

  it("writes nothing on a dry run and returns the text", async () => {
    const out = await run("dry", { cv: GOOD, dryRun: true });
    assert.equal(out.ok, true);
    assert.match(out.text, /DRY RUN[\s\S]*EXPERIENCE\nData Analyst/);
    assert.equal(await exists("dry"), false);
  });

  it("counts the PDF's real pages, warns over 2 and refuses over maxPages", async () => {
    const long = (times: number) => bullet("Cleaned client records with Python ".repeat(times));
    const short = await run("pages", { cv: GOOD, dryRun: true, maxPages: 1 });
    assert.match(short.text, /PDF pages: 1\. Last page: about \d+ lines\.\nNo warnings/);
    const two = { cv: long(200), dryRun: true };
    assert.match((await run("pages", two)).text, /PDF pages: 2\. Last page: about 23 lines\.\nNo warnings/);
    assert.equal((await run("pages", { ...two, maxPages: 2 })).ok, true);
    const refused = await run("pages", { cv: long(200), maxPages: 1 });
    assert.equal(refused.ok, false);
    assert.match(refused.text, /CV refused[\s\S]*The PDF has 2 A4 pages; the limit is 1/);
    const three = await run("pages", { cv: long(400), dryRun: true });
    assert.equal(three.ok, true);
    assert.match(three.text, /Warnings \(\d\):\n  - \[length\] The PDF has 3 A4 pages; the limit is 2/);
    assert.equal(await exists("pages"), false);
  });

  it("warns when the last page holds only a few lines, and refuses it only over maxPages", async () => {
    const spill = bullet("Cleaned client records with Python ".repeat(165));
    const out = await run("sparse", { cv: spill, dryRun: true, maxPages: 2 });
    assert.equal(out.ok, true);
    assert.match(out.text, /PDF pages: 2\. Last page: about [1-9] lines\.\nWarnings \(1\):\n  - \[length\] Page 2 holds only about [1-9] lines; cut to 1 page \(drop the least relevant lines\) or fill it\./);
    assert.equal((await run("sparse", { cv: spill, dryRun: true, maxPages: 1 })).ok, false);
  });

  it("warns about every Experience item the CV leaves out, and still builds", async () => {
    const two = PROFILE.replace("## Projects", "### Data Entry Assistant | Example Hotel | 2024\n- Typed 300 bookings\n\n## Projects");
    const out = await run("exp", { cv: GOOD, dryRun: true }, two);
    assert.equal(out.ok, true, out.text);
    assert.match(out.text, /Warnings \(1\):\n  - \[experience\] Experience item Data Entry Assistant \| Example Hotel is not in the CV/);
    // Cited only through a line's source, the item counts as in the CV.
    const lined = { ...GOOD, sections: [...GOOD.sections, { heading: "Other", lines: [{ text: "Typed 300 bookings", sources: ["experience/data-entry-assistant#1"] }] }] };
    const cited = await run("exp", { cv: lined, dryRun: true }, two);
    assert.match(cited.text, /No warnings/, cited.text);
  });

  it("keeps a hostile company name inside the output folder", async () => {
    const out = await run("safe", { cv: { ...GOOD, target: { company: "..\\../C:/évil", role: "x" } }, formats: ["txt"] });
    assert.match(out.text, /Sam_Example_CV_C_evil\.txt/);
    assert.deepEqual(await readdir(join(dir, "safe")), [`${TODAY}-c-evil`]);
  });

  it("warns about letters the PDF font lacks, and still builds", async () => {
    // The embedded font has Vietnamese letters, so "ậ" is shown as written; a CJK character it lacks is simplified.
    const profile = PROFILE.replace("Sam Example (Example Sam)", "Nhật Example").replace("Anytown, UK", "Anytown 李, UK");
    const out = await run("font", { cv: GOOD, formats: ["pdf"] }, profile);
    assert.equal(out.ok, true);
    assert.match(out.text, /PDF font cannot show 李;/);
    assert.doesNotMatch(out.text, /cannot show[^\n]*ậ/);
    assert.match(out.text, /Nhat_Example_CV/);
  });

  it("defaults to a cv folder next to the profile, or JOB_TRACKER_OUTPUT", () => {
    const path = resolve("private", "profile.md");
    assert.equal(defaultCvDir({ JOB_TRACKER_PROFILE: path }), join(dirname(path), "cv"));
    assert.equal(defaultCvDir({ JOB_TRACKER_PROFILE: path, JOB_TRACKER_OUTPUT: "out" }), resolve("out"));
  });
});
