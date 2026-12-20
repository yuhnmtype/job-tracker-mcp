import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import type * as z from "zod/v4";
import { parseProfile } from "../src/profile/parse.ts";
import { RANK_WEIGHTS, rankPostings, type Posting } from "../src/rank/engine.ts";
import { factsSchema } from "../src/redflags/engine.ts";
import { rulesSchema } from "../src/rules/schema.ts";
import { runRankPostings } from "../src/tools/rankPostings.ts";
import { makeDeps, SAMPLE_PROFILE, TODAY } from "./fixtures/sampleTracker.ts";

type FactsInput = z.input<typeof factsSchema>;

/** Verdict OK with no flags at all: flags score 0.5. */
const PLAIN: FactsInput = { search: "placement", kind: "placement", sponsorship: "offered", workMode: "remote", hourlyPayGbp: 14 };
const BONUS: FactsInput = { ...PLAIN, roleFit: "ai-data-software" };
const WARN: FactsInput = { ...PLAIN, roleFit: "non-tech" };
const SKIP: FactsInput = { ...PLAIN, sponsorship: "not_offered" };

// In the sample profile: python and pandas have item evidence, SQL and Git are only listed, Rust and Java are gaps.
const posting = (id: string, over: Partial<Omit<Posting, "facts">> & { facts?: FactsInput } = {}) => ({
  id,
  company: `${id} Ltd`,
  role: "Placement",
  requiredKeywords: ["python"],
  niceKeywords: [],
  ...over,
  facts: factsSchema.parse(over.facts ?? PLAIN),
});
const rank = (...postings: Posting[]) =>
  rankPostings(postings, rulesSchema.parse({}), parseProfile(SAMPLE_PROFILE), TODAY);
const ids = (r: ReturnType<typeof rank>) => r.ranked.map((x) => x.posting.id);
const only = (p: Posting) => rank(p).ranked[0]!;

describe("rank engine: who is ranked", () => {
  it("leaves out SKIP postings and keeps the reasons", () => {
    const r = rank(posting("a"), posting("b", { facts: SKIP }));
    assert.deepEqual(ids(r), ["a"]);
    assert.deepEqual(r.skipped.map((s) => [s.posting.id, s.reasons.map((f) => f.rule)]), [["b", ["visa-sponsorship"]]]);
  });

  it("leaves out postings that closed before today, but keeps one closing today", () => {
    const r = rank(posting("past", { closingDate: "2026-11-08" }), posting("today", { closingDate: TODAY }));
    assert.deepEqual(ids(r), ["today"]);
    assert.equal(r.ranked[0]!.daysLeft, 0);
    assert.deepEqual(r.closed.map((p) => p.id), ["past"]);
  });
});

describe("rank engine: scoring", () => {
  afterEach(() => void Object.assign(RANK_WEIGHTS, { fit: 0.7, flags: 0.3 }));

  it("weighs required keywords double", () => {
    assert.equal(only(posting("a", { requiredKeywords: ["python"], niceKeywords: ["rust"] })).fit, 2 / 3);
    assert.equal(only(posting("b", { requiredKeywords: ["rust"], niceKeywords: ["python"] })).fit, 1 / 3);
  });

  it("gives listed-only keywords half credit, and heading evidence full credit", () => {
    assert.equal(only(posting("a", { requiredKeywords: ["SQL"] })).fit, 0.5);
    assert.equal(only(posting("b", { requiredKeywords: ["Example Analytics"] })).fit, 1);
  });

  it("counts a keyword in both lists once, as required", () => {
    const r = only(posting("a", { requiredKeywords: ["Rust"], niceKeywords: ["rust", "python"] }));
    assert.equal(r.fit, 1 / 3);
    assert.deepEqual(r.gaps, ["Rust"]);
  });

  it("reports only required keywords as gaps", () => {
    assert.deepEqual(only(posting("a", { requiredKeywords: ["python", "Java"], niceKeywords: ["Rust"] })).gaps, ["Java"]);
  });

  it("never scores soft skills or lists them as gaps, even when repeated as a keyword", () => {
    const r = only(posting("a", { requiredKeywords: ["python", "Teamwork"], softSkills: ["teamwork", "communication"] }));
    assert.equal(r.fit, 1);
    assert.deepEqual(r.gaps, []);
  });

  it("applies each flag step, and notes change nothing", () => {
    assert.equal(only(posting("plain")).flagScore, 0.5);
    assert.equal(only(posting("bonus", { facts: BONUS })).flagScore, 0.75);
    assert.equal(only(posting("warn", { facts: WARN })).flagScore, 0.25);
    assert.equal(only(posting("note", { facts: { ...PLAIN, roleFit: "other-tech" } })).flagScore, 0.5);
    assert.equal(only(posting("check", { facts: { ...PLAIN, hourlyPayGbp: undefined } })).flagScore, 0.45);
    const nego: FactsInput = { search: "part-time", kind: "part-time", hoursPerWeek: 22, workMode: "remote", hourlyPayGbp: 14 };
    assert.equal(only(posting("nego", { facts: nego })).flagScore, 0.4);
  });

  it("clamps flags at 0 and 1", () => {
    const bad = only(posting("bad", { facts: { ...WARN, securityVetting: "required", fixedWeekdayDaytimeShifts: true } }));
    assert.equal(bad.flagScore, 0);
    const step = RANK_WEIGHTS.flagStep.bonus;
    RANK_WEIGHTS.flagStep.bonus = 5; // the rules give at most two bonuses, which only just reach 1
    try {
      assert.equal(only(posting("good", { facts: BONUS })).flagScore, 1);
    } finally {
      RANK_WEIGHTS.flagStep.bonus = step;
    }
  });

  it("combines fit and flags, rounding halves up", () => {
    assert.equal(only(posting("a", { facts: BONUS })).score, 93); // 70 + 22.5
  });

  it("takes the weights from RANK_WEIGHTS", () => {
    Object.assign(RANK_WEIGHTS, { fit: 0.2, flags: 0.8 });
    assert.equal(only(posting("a")).score, 60); // 20 + 40
  });
});

describe("rank engine: order", () => {
  it("puts OK above CAUTION even with a lower score", () => {
    const r = rank(posting("caution", { facts: WARN }), posting("ok", { requiredKeywords: ["rust"] }));
    assert.deepEqual(ids(r), ["ok", "caution"]);
    assert.ok(r.ranked[0]!.score < r.ranked[1]!.score);
  });

  it("sorts unknown fit last in its tier, but above the next tier", () => {
    const r = rank(
      posting("caution", { facts: WARN }),
      posting("no-keywords", { facts: BONUS, requiredKeywords: [], closingDate: TODAY }),
      posting("poor-fit", { requiredKeywords: ["rust"] })
    );
    assert.deepEqual(ids(r), ["poor-fit", "no-keywords", "caution"]);
    assert.equal(r.ranked[1]!.fit, null);
  });

  // One check flag costs 0.05 x 30 = 1.5 points: 83.5, shown as 84.
  const unpaid: FactsInput = { ...PLAIN, hourlyPayGbp: undefined };

  it("breaks near-ties by closing date, unknown dates last", () => {
    const r = rank(
      posting("unknown"),
      posting("later", { closingDate: "2026-12-01" }),
      posting("sooner", { facts: unpaid, closingDate: "2026-11-12" })
    );
    assert.deepEqual(r.ranked.map((x) => [x.posting.id, x.score]), [["sooner", 84], ["later", 85], ["unknown", 85]]);
  });

  it("does not let a near deadline lift a clearly lower score", () => {
    const r = rank(posting("weak", { requiredKeywords: ["SQL"], closingDate: TODAY }), posting("strong"));
    assert.deepEqual(ids(r), ["strong", "weak"]);
  });

  it("gives the same order for any input order when near-ties chain", () => {
    // Neighbours are within 5 points, the ends are not: c is the soonest but is too far from a to pass it.
    const a = posting("a");
    const b = posting("b", { facts: { search: "placement", kind: "placement", workMode: "onsite" }, closingDate: "2026-11-20" });
    const c = posting("c", { facts: { search: "placement", kind: "placement" }, closingDate: "2026-11-10" });
    assert.deepEqual([a, b, c].map((p) => only(p).score), [85, 81, 79]);
    for (const order of [[a, b, c], [c, b, a], [b, c, a], [c, a, b]]) assert.deepEqual(ids(rank(...order)), ["b", "a", "c"]);
  });
});

describe("rank_postings tool", () => {
  it("shows the table, the breakdown, gaps, closing date and flags", async () => {
    const out = await runRankPostings(makeDeps().deps, {
      postings: [
        posting("Acme", { facts: { ...BONUS, hourlyPayGbp: undefined }, requiredKeywords: ["python", "Java"], closingDate: "2026-11-12" }),
        posting("Birch", { facts: SKIP }),
        posting("Cedar", { closingDate: "2026-11-01" }),
      ],
    });
    assert.equal(out.ok, true);
    assert.match(out.text, /\| 1 \| Acme \| OK \| 56 \| 2026-11-12 \(closes in 3 days\) \|/);
    assert.match(out.text, /fit 0\.50 x 70 = 35; flags 0\.70 x 30 = 21/);
    assert.match(out.text, /never claim these\): Java/);
    assert.match(out.text, /check \[pay\]/);
    assert.match(out.text, /Skipped \(not ranked\):\n {2}- Birch .*\n {6}\[visa-sponsorship\]/);
    assert.match(out.text, /Closed \(not ranked\):\n {2}- Cedar .*closed on 2026-11-01/);
  });

  it("says when there are no keywords, and applies the limit", async () => {
    const out = await runRankPostings(makeDeps().deps, { postings: [posting("a"), posting("b", { requiredKeywords: [] })] });
    assert.match(out.text, /fit unknown \(no keywords\); flags 0\.50 x 30 = 15/);
    const one = await runRankPostings(makeDeps().deps, { postings: [posting("a"), posting("b")], limit: 1 });
    assert.match(one.text, /1 more ranked posting\(s\) not shown/);
    assert.ok(!one.text.includes("b Ltd"));
  });

  it("still ranks by flags when the profile cannot be loaded", async () => {
    const { deps } = makeDeps();
    deps.loadProfile = async () => {
      throw new Error("No profile file at /nowhere");
    };
    const out = await runRankPostings(deps, { postings: [posting("plain"), posting("bonus", { facts: BONUS })] });
    assert.equal(out.ok, true);
    assert.match(out.text, /NOTICE: .*fit is unknown for every posting.*No profile file at \/nowhere/);
    assert.match(out.text, /1\. bonus[\s\S]*fit unknown \(no profile\)[\s\S]*2\. plain/);
    assert.ok(!out.text.includes("Gaps"));
  });

  it("rejects an impossible closing date", async () => {
    await assert.rejects(() => runRankPostings(makeDeps().deps, { postings: [posting("a", { closingDate: "2026-02-31" })] }));
  });
});

describe("rank_postings: soft skills", () => {
  it("shows them when given", async () => {
    const base = { company: "A", role: "B", facts: factsSchema.parse(PLAIN), requiredKeywords: ["python"] };
    const out = await runRankPostings(makeDeps().deps, {
      postings: [{ id: "a", ...base, softSkills: ["problem solving", "teamwork"] }, { id: "b", ...base }],
    });
    assert.equal(out.text.match(/soft skills asked for/g)?.length, 1);
    assert.match(out.text, /soft skills asked for: problem solving, teamwork/);
  });
});
