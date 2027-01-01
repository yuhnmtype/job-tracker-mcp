import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { runGetProfile } from "../src/tools/getProfile.ts";
import { runMatchProfile } from "../src/tools/matchProfile.ts";
import { makeDeps } from "./fixtures/sampleTracker.ts";

const get = async (input: Parameters<typeof runGetProfile>[1] = {}, profile?: string) =>
  runGetProfile(makeDeps({}, {}, profile).deps, input);
const match = async (input: Parameters<typeof runMatchProfile>[1], profile?: string) =>
  runMatchProfile(makeDeps({}, {}, profile).deps, input);

describe("get_profile", () => {
  it("returns the profile without contact details by default, plus the never-claim list", async () => {
    const out = await get();
    assert.equal(out.ok, true);
    assert.match(out.text, /Master profile \(source: test profile\)/);
    assert.match(out.text, /never add employers, dates, numbers, grades or skills/);
    assert.match(out.text, /## Education/);
    assert.match(out.text, /## Experience/);
    assert.ok(!out.text.includes("sam@example.com"));
    assert.ok(!out.text.includes("## Contact"));
    assert.match(out.text, /## Never claim\n- No UK driving licence\n- No professional Java experience/);
    assert.ok(!out.text.includes("Profile warnings"));
  });

  it("includes contact details only when asked", async () => {
    assert.match((await get({ includeContact: true })).text, /Email: sam@example\.com/);
    assert.match((await get({ sections: ["contact"] })).text, /Name: Sam Example/);
  });

  it("filters by section, matching loosely", async () => {
    const exp = await get({ sections: ["experience"] });
    assert.match(exp.text, /Data Analyst/);
    assert.ok(!exp.text.includes("Job Tracker MCP"));
    assert.match(exp.text, /## Never claim/, "the never-claim list is always shown");

    assert.match((await get({ sections: ["project"] })).text, /Football Stats Explorer/);
  });

  it("filters by tag: matching bullets, loose lines by word, whole item when the item is tagged", async () => {
    const py = (await get({ tags: ["python"] })).text;
    assert.match(py, /Football Stats Explorer/);
    assert.match(py, /Cleaned and validated/);
    assert.match(py, /BSc Computer Science/);
    assert.match(py, /Languages: Python, TypeScript, SQL/);
    assert.ok(!py.includes("Built weekly dashboards"));
    assert.ok(!py.includes("Shop Assistant"));
    assert.ok(!py.includes("Job Tracker MCP"));
    assert.ok(!py.includes("Tools: Git, Power BI"));

    const data = (await get({ tags: ["data"] })).text;
    assert.match(data, /Built weekly dashboards/, "item-level tag keeps every bullet");
    assert.match(data, /Football Stats Explorer/);
  });

  it("explains an unknown tag and an unknown section", async () => {
    const tag = await get({ tags: ["rust"] });
    assert.equal(tag.ok, false);
    assert.match(tag.text, /Nothing in the profile carries the tag\(s\) rust/);
    assert.match(tag.text, /Tags in use:.*python/);

    const section = await get({ sections: ["nope"] });
    assert.equal(section.ok, false);
    assert.match(section.text, /No section matches nope\. Sections: .*Experience/);
  });

  it("shows profile warnings", async () => {
    const out = await get({}, "## Experience\n### A | B\n- x");
    assert.match(out.text, /Profile warnings \(\d+\):/);
  });

  it("fails when the profile file cannot be loaded", async () => {
    const { deps } = makeDeps();
    deps.loadProfile = async () => {
      throw new Error("No profile file at /nowhere");
    };
    await assert.rejects(() => runGetProfile(deps, {}), /No profile file at/);
  });
});

describe("match_profile", () => {
  const keywords = ["python", "Power BI", "Java", "SQL", "stakeholders"];

  it("counts evidence, lists gaps and skill-only keywords", async () => {
    const out = await match({ keywords });
    assert.equal(out.ok, true);
    assert.match(out.text, /Evidence found for 4 of 5\./);
    assert.match(out.text, /No evidence in the profile for: Java/);
    assert.match(out.text, /Do not claim these/);
    assert.match(out.text, /Only listed as a skill, with no project or job behind it: SQL/);
  });

  it("never uses the never-claim list as evidence, and shows it", async () => {
    const out = await match({ keywords });
    assert.match(out.text, /No evidence in the profile for: Java/, "the Never claim line mentions Java but must not count");
    assert.match(out.text, /Never claim:\n {2}- No UK driving licence\n {2}- No professional Java experience/);
  });

  it("ranks the item that covers the most keywords first", async () => {
    const t = (await match({ keywords })).text;
    const da = t.indexOf("Data Analyst");
    const bsc = t.indexOf("BSc Computer Science");
    const fb = t.indexOf("Football Stats Explorer");
    assert.ok(da > -1 && bsc > da && fb > bsc, "3 keywords, then ties in profile order");
    assert.match(t, /covers: python, Power BI, stakeholders \(3\)/);
    assert.ok(!t.includes("Shop Assistant"));
    assert.ok(!t.includes("Job Tracker MCP"));
  });

  it("shows matching list lines such as skills", async () => {
    const t = (await match({ keywords })).text;
    assert.match(t, /\[Skills\] Languages: Python, TypeScript, SQL {3}<- python, SQL/);
    assert.match(t, /\[Skills\] Tools: Git, Power BI {3}<- Power BI/);
  });

  it("never exposes contact details or matches against them", async () => {
    const out = await match({ keywords: ["sam"] });
    assert.match(out.text, /Evidence found for 0 of 1\./);
    assert.ok(!out.text.includes("sam@example.com"));
  });

  it("handles keywords with no match at all", async () => {
    const out = await match({ keywords: ["rust", "kubernetes"] });
    assert.match(out.text, /Evidence found for 0 of 2\./);
    assert.match(out.text, /No experience, education or project item matches/);
  });

  it("removes duplicate keywords", async () => {
    const out = await match({ keywords: ["Python", "python", "#python"] });
    assert.match(out.text, /Profile match for 1 keyword\(s\)/);
  });

  it("matches plurals and tag variants", async () => {
    assert.match((await match({ keywords: ["dashboard"] })).text, /Evidence found for 1 of 1\./);
    assert.match((await match({ keywords: ["power bi"] })).text, /Evidence found for 1 of 1\./);
  });

  it("matches keywords with symbols, such as C++", async () => {
    const out = await match({ keywords: ["C++"] }, "## Skills\n- Languages: C++, Python");
    assert.match(out.text, /Evidence found for 1 of 1\./);
  });

  it("limits items and bullets", async () => {
    const one = (await match({ keywords: ["python"], maxItems: 1 })).text;
    assert.match(one, /BSc Computer Science/);
    assert.ok(!one.includes("Football Stats Explorer"));

    const few = (await match({ keywords: ["python", "Power BI"], bulletsPerItem: 1 })).text;
    assert.match(few, /Cleaned and validated/, "ties keep profile order");
    assert.ok(!few.includes("Built weekly dashboards"));
  });

  it("never credits a bullet with keywords that only the heading states", async () => {
    const profile = [
      "## Projects",
      "### Transfer Model | Python, SQL | 2026 #python #sql",
      "- Cross-checked finance figures against filed accounts #data-quality",
      "- Wrote 500 tests with pytest #pytest",
    ].join("\n");
    const t = (await match({ keywords: ["Python", "SQL", "pytest"] }, profile)).text;
    assert.match(t, /covers: Python, SQL, pytest \(3\)/);
    assert.match(t, /heading only \(title, organisation, stack or item tags\): Python, SQL/);
    assert.match(t, /Wrote 500 tests with pytest #pytest {3}<- pytest$/m);
    assert.ok(!/Cross-checked[^\n]*<-/.test(t), "a bullet that names no keyword is not shown as evidence");
  });

  it("still finds evidence when only the heading matches", async () => {
    const t = (await match({ keywords: ["Java"] }, "## Projects\n### Arena | Java | 2025\n- Built a battle engine #algorithms")).text;
    assert.match(t, /Evidence found for 1 of 1/);
    assert.match(t, /heading only[^\n]*: Java/);
    assert.match(t, /no bullet states any of these keywords/);
  });

  it("mentions profile warnings briefly", async () => {
    const out = await match({ keywords: ["x"] }, "## Experience\n### A | B\n- x #x");
    assert.match(out.text, /Profile warnings/);
    assert.match(out.text, /run get_profile to see all/);
  });
});

describe("match_profile: vendor and product aliases", () => {
  const PROFILE = [
    "## Projects",
    "### Job Tracker | Personal project | Jan 2026",
    "- Built with Claude Code and checked with unit tests",
    "- Tests run on GitHub Actions on every push",
    "## Skills",
    "- Python, SQL",
  ].join("\n");

  it("counts a vendor or practice named by the posting through the product the profile names, and says so", async () => {
    const out = await match({ keywords: ["Anthropic", "CI/CD", "Python"] }, PROFILE);
    assert.match(out.text, /Evidence found for 3 of 3\./);
    assert.match(out.text, /"via alias": the profile names the product/);
    assert.match(out.text, /covers: Anthropic \(via alias: Claude Code\), CI\/CD \(via alias: GitHub Actions\) \(2\)/);
    assert.match(out.text, /Built with Claude Code and checked with unit tests .*<- Anthropic \(via alias: Claude Code\)/);
  });

  it("does not count an unrelated vendor or tool, and never reads an alias backwards", async () => {
    const out = await match({ keywords: ["Cursor", "OpenAI", "Copilot"] }, PROFILE);
    assert.match(out.text, /No evidence in the profile for: Cursor, OpenAI, Copilot/);
    const vendorOnly = "## Projects\n### Demo | Personal | 2026\n- Used the Anthropic API for summaries\n";
    const back = await match({ keywords: ["Claude Code"] }, vendorOnly);
    assert.match(back.text, /No evidence in the profile for: Claude Code/);
  });

  it("shows no alias note when every keyword is stated directly", async () => {
    const out = await match({ keywords: ["Claude Code", "GitHub Actions"] }, PROFILE);
    assert.doesNotMatch(out.text, /via alias/);
  });
});
