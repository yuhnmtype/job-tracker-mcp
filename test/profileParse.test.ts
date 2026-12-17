import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { keywordInText, normKw } from "../src/profile/match.ts";
import { defaultProfilePath, loadProfile } from "../src/profile/load.ts";
import { parseProfile, splitHeading, splitTags } from "../src/profile/parse.ts";
import { SAMPLE_PROFILE } from "./fixtures/sampleTracker.ts";

describe("parseProfile: structure", () => {
  const p = parseProfile(SAMPLE_PROFILE);

  it("reads sections, items and bullets", () => {
    assert.deepEqual(
      p.sections.map((s) => s.name),
      ["Contact", "Education", "Experience", "Projects", "Skills", "Never claim"]
    );
    const exp = p.sections.find((s) => s.key === "experience")!;
    assert.equal(exp.items.length, 2);
    const da = exp.items[0]!;
    assert.equal(da.title, "Data Analyst (freelance)");
    assert.equal(da.org, "Example Analytics");
    assert.equal(da.dates, "Jun 2026 - Present");
    assert.deepEqual(da.tags, ["data"]);
    assert.equal(da.bullets.length, 2);
    assert.deepEqual(da.bullets[1]!.tags, ["power-bi", "dashboards"]);
    assert.equal(da.bullets[1]!.text, "Built weekly dashboards in Power BI for non-technical stakeholders");
  });

  it("keeps loose bullets for Contact, Skills and Never claim", () => {
    assert.equal(p.sections.find((s) => s.key === "skills")!.loose.length, 2);
    assert.equal(p.sections.find((s) => s.key === "neverclaim")!.loose.length, 2);
  });

  it("gives the sample profile no warnings", () => {
    assert.deepEqual(p.warnings, []);
  });

  it("keeps line numbers correct around comments", () => {
    assert.equal(p.sections.find((s) => s.key === "experience")!.items[0]!.line, 12);
    const multi = parseProfile("<!--\nline\n-->\n## A\n- x #y");
    assert.equal(multi.sections[0]!.line, 4);
  });

  it("handles Windows line endings", () => {
    const crlf = parseProfile("## Skills\r\n- Python #python\r\n");
    assert.equal(crlf.sections[0]!.loose[0]!.text, "Python");
    assert.deepEqual(crlf.sections[0]!.loose[0]!.tags, ["python"]);
  });
});

describe("item headings", () => {
  it("finds dates, link and location by content, not position", () => {
    assert.deepEqual(splitHeading("Data Analyst | QGR | Remote, Vietnam | Jun 2026 - Sep 2026"), {
      title: "Data Analyst", org: "QGR", dates: "Jun 2026 - Sep 2026", location: "Remote, Vietnam", link: undefined,
    });
    assert.deepEqual(splitHeading("Transfer AI | Python, SQL | Oct 2026 - present | github.com/user/transfer-ai"), {
      title: "Transfer AI", org: "Python, SQL", dates: "Oct 2026 - present", location: undefined, link: "github.com/user/transfer-ai",
    });
  });

  it("does not take a link or a place for dates", () => {
    const h = splitHeading("Arena | Java | github.com/user/arena");
    assert.equal(h.dates, undefined);
    assert.equal(h.link, "github.com/user/arena");
    assert.equal(splitHeading("Assistant | Shop | Hybrid, Ho Chi Minh City").dates, undefined);
  });

  it("keeps the classic Title | Org | Dates form", () => {
    assert.deepEqual(splitHeading("BSc CS | Example University | 2026 - 2030"), {
      title: "BSc CS", org: "Example University", dates: "2026 - 2030", location: undefined, link: undefined,
    });
  });

  it("warns about a job with a location but no dates", () => {
    assert.ok(parseProfile("## Experience\n### Intern | Acme | Remote\n- Did a thing #x").warnings.some((w) => /"Intern".*has no dates/.test(w)));
  });
});

describe("splitTags", () => {
  it("takes tags only from the end of a line", () => {
    assert.deepEqual(splitTags("Ranked #1 in class"), { text: "Ranked #1 in class", tags: [] });
    assert.deepEqual(splitTags("Wrote C# services #csharp"), { text: "Wrote C# services", tags: ["csharp"] });
    assert.deepEqual(splitTags("Plain line"), { text: "Plain line", tags: [] });
  });

  it("lowercases, keeps dots and plus signs, and removes duplicates", () => {
    assert.deepEqual(splitTags("Used Node #Node.js #C++ #node.js").tags, ["node.js", "c++"]);
  });
});

describe("parseProfile: warnings", () => {
  const has = (text: string, re: RegExp) => parseProfile(text).warnings.some((w) => re.test(w));

  it("reports missing standard sections", () => {
    assert.ok(has("## Experience\n### A | B | 2025\n- x #y", /No section found for: education, project, skill/));
  });

  it("reports items without bullets", () => {
    assert.ok(has("## Projects\n### Lonely | tech\n", /Item "Lonely".*has no bullets/));
  });

  it("reports missing dates for jobs and education only", () => {
    assert.ok(has("## Experience\n### Intern | Acme\n- Did a thing #x", /Item "Intern".*has no dates/));
    assert.ok(!has("## Projects\n### P | tech\n- x #y", /no dates/));
  });

  it("counts untagged bullets, unless the item itself is tagged", () => {
    assert.ok(has("## Projects\n### P | t\n- plain bullet\n- another", /2 bullet\(s\) have no tags .*"P"/));
    assert.ok(!has("## Projects\n### P | t #x\n- plain", /have no tags/));
  });

  it("flags leftover placeholders with their line numbers", () => {
    assert.ok(has("## Projects\n### P | t\n- Fixed <what> #x\n- TODO #y", /Placeholder text .* line\(s\) 3, 4/));
  });

  it("flags stray paragraphs, orphan bullets and orphan items", () => {
    assert.ok(has("## Skills\nJust a sentence\n- Python #python", /1 line\(s\) are not headings[^]*line\(s\) 2 \(in Skills\)[^]*Start each fact with "- "/));
    assert.ok(has("- orphan\n## Skills\n- x", /Line 1 is above the first/));
    assert.ok(has("### Floating | x\n## Skills", /Item "Floating" \(line 1\) is above the first/));
  });

  it("flags duplicate items", () => {
    assert.ok(has("## Projects\n### P | t\n- a #x\n### P | t\n- b #x", /Duplicate item "P"/));
  });

  it("reports a file with no headings", () => {
    const p = parseProfile("hello");
    assert.equal(p.sections.length, 0);
    assert.ok(p.warnings.some((w) => /No "## Section" headings found/.test(w)));
  });
});

describe("keyword helpers", () => {
  it("normalises spacing, dots and hashes", () => {
    assert.equal(normKw("Power BI"), "powerbi");
    assert.equal(normKw("power-bi"), "powerbi");
    assert.equal(normKw("#Node.js"), "nodejs");
  });

  it("matches whole words and plurals only", () => {
    assert.equal(keywordInText("Uses Python 3", "python"), true);
    assert.equal(keywordInText("Pythonic style", "python"), false);
    assert.equal(keywordInText("Led two stakeholders", "stakeholder"), true);
    assert.equal(keywordInText("C++ and C", "c++"), true);
    assert.equal(keywordInText("anything", "  "), false);
  });
});

describe("loadProfile", () => {
  let dir: string;
  before(async () => {
    dir = await mkdtemp(join(tmpdir(), "jt-profile-"));
  });
  after(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("explains how to fix a missing file", async () => {
    await assert.rejects(() => loadProfile(join(dir, "missing.md")), /No profile file at .*Copy profile\.example\.md/);
  });

  it("reads and parses a file", async () => {
    const path = join(dir, "profile.md");
    await writeFile(path, SAMPLE_PROFILE);
    const { profile, source } = await loadProfile(path);
    assert.equal(source, path);
    assert.equal(profile.sections.length, 6);
  });

  it("reads a file saved with a UTF-8 byte-order mark", async () => {
    const path = join(dir, "bom.md");
    await writeFile(path, "\uFEFF## Skills\n- Python #python\n");
    const { profile } = await loadProfile(path);
    assert.equal(profile.sections[0]!.name, "Skills");
  });

  it("rejects a file without sections", async () => {
    const path = join(dir, "empty.md");
    await writeFile(path, "just some text\n");
    await assert.rejects(() => loadProfile(path), /has no "## Section" headings/);
  });

  it("uses the env var, or a default path under ~/.config", () => {
    assert.equal(defaultProfilePath({ JOB_TRACKER_PROFILE: "/x/p.md" }), "/x/p.md");
    assert.ok(defaultProfilePath({}).endsWith(join(".config", "job-tracker-mcp", "profile.md")));
  });

  it("parses the committed example file with no warnings", async () => {
    const { profile } = await loadProfile(fileURLToPath(new URL("../profile.example.md", import.meta.url)));
    assert.deepEqual(profile.warnings, []);
    assert.ok(profile.sections.some((s) => s.key === "neverclaim"));
  });
});
