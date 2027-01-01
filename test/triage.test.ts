import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseProfile } from "../src/profile/parse.ts";
import { rankPostings } from "../src/rank/engine.ts";
import { factsSchema } from "../src/redflags/engine.ts";
import { rulesSchema } from "../src/rules/schema.ts";
import type { Grid } from "../src/sheets/port.ts";
import { runListTriage } from "../src/tools/listTriage.ts";
import { runRankPostings } from "../src/tools/rankPostings.ts";
import { matchesFilter, normCompany, parseTriage, roleSimilarity, triage, type TriageRow } from "../src/tracker/triage.ts";
import { FULL_TIME, makeDeps, PART_TIME, SAMPLE_PROFILE, TEST_CONFIG, TODAY } from "./fixtures/sampleTracker.ts";

const HEADER = ["Date found", "Company", "Role", "Location", "Source", "Link", "Verdict", "Reason", "Evidence (JD read / title only)", "Closing date", "Status"];
const r = (company: string, role: string, link = "", status = "New", location = "London", source = "LinkedIn alert") =>
  ["2026-12-01", company, role, location, source, link, "CẦN XEM LẠI", "why", "title only", "", status];
const TRIAGE: Grid = [
  HEADER,
  r("Kilo Data Ltd", "Data Analyst Placement 2027", "https://a"), // 2 candidate
  r("Acme Robotics UK", "Software Placement, Leeds"), // 3 dup of Full-time row 11
  r("Kilo Data", "Data Analyst Industrial Placement", ""), // 4 dup of row 2 by company + role
  r("Kilo Data", "Business Placement", "https://a"), // 5 dup of row 2 by link
  r("Mike Cafe", "Barista (part-time)", "", "New", "Bristol", "Indeed alert"), // 6 candidate
  r("Nova Group", "Quantitative Researcher Intern", "https://n", "Applied 24 Dec"), // 7 not New
  r("Nova", "Quantitative Researcher Internship", "https://n2", "new "), // 8 dup of row 7 by company + role
  ["", "", "", "", "", "", "", "", "", "", ""], // 9 blank, dropped
  r("Lima Labs", "Systems Engineer Internship", "https://a"), // 10 same link as row 2 but another company: a candidate
];

/** Read-only port: any write throws, so the tool cannot have used one. */
const readOnly = (grids: Record<string, Grid>) => ({
  getValues: async (tab: string) => grids[tab]!.map((row) => [...row]),
  insertRowAfter: async () => assert.fail("write"),
  deleteRow: async () => assert.fail("write"),
  updateRange: async () => assert.fail("write"),
});
const list = (input = {}, triageGrid = TRIAGE) =>
  runListTriage(
    { config: TEST_CONFIG, port: readOnly({ Triage: triageGrid, "Full-time placement": FULL_TIME, "Part-time": PART_TIME }) },
    input
  );

describe("triage: reading the tab", () => {
  it("maps columns by header name, in any order, and normalises fields", () => {
    const order = [10, 9, 0, 1, 2, 3, 4, 5, 6, 7, 8];
    const grid = TRIAGE.map((row) => order.map((i) => row[i] ?? ""));
    grid[1]![order.indexOf(1)] = "  Kilo Data Ltd  ";
    const rows = parseTriage("Triage", grid);
    assert.equal(rows.length, 8);
    assert.deepEqual(rows[0], {
      sheetRow: 2, dateFound: "2026-12-01", company: "Kilo Data Ltd", role: "Data Analyst Placement 2027", location: "London",
      source: "LinkedIn alert", link: "https://a", verdict: "CẦN XEM LẠI", evidence: "title only", closingDate: null, status: "New",
    });
    assert.equal(rows[1]!.link, null);
    const [site] = parseTriage("Triage", [HEADER, r("Oscar", "Analyst", "uk.indeed.com (alert 'part time')")]);
    assert.equal(site!.link, null);
  });

  it("fails clearly when a header is missing", () => {
    const grid = [HEADER.filter((h) => h !== "Link" && h !== "Status"), ...TRIAGE.slice(1)];
    assert.throws(() => parseTriage("Triage", grid), /Tab "Triage": row 1 has no header for "link", "status"/);
  });
});

describe("triage: matching", () => {
  it("normalises company names", () => {
    assert.equal(normCompany("Kilo Data Ltd."), normCompany("KILO DATA"));
    assert.equal(normCompany("Acme Robotics UK Limited"), "acmerobotics");
    assert.equal(normCompany("Nova Group plc"), "nova");
    assert.notEqual(normCompany("Ukko Systems"), normCompany("Systems"));
  });

  it("counts a role as the same at 0.6 shared significant words and not below", () => {
    assert.equal(roleSimilarity("Enterprise Architect Intern", "Enterprise Architect Internship 2027"), 1);
    assert.equal(roleSimilarity("Software Engineer Placement, Leeds", "Software Engineer Placement"), 2 / 3); // match
    assert.equal(roleSimilarity("Data Analyst Placement", "Data Engineer Placement Year"), 0.5); // no match
    // Generic words do not count, unless a title has nothing else.
    assert.equal(roleSimilarity("Campus Quantitative Researcher Internship 2027", "Campus Crypto Researcher Internship 2027"), 0.5);
    assert.equal(roleSimilarity("Placement", "Industrial Placement"), 0.5);
    assert.equal(roleSimilarity("", ""), 0);
  });

  it("filters by every query word and by type on the role", () => {
    const [mike] = parseTriage("Triage", [HEADER, TRIAGE[5]!]) as [TriageRow];
    assert.ok(matchesFilter(mike, { query: "bristol CAFE", type: "part-time" }));
    assert.ok(!matchesFilter(mike, { query: "bristol london" }));
    assert.ok(!matchesFilter(mike, { type: "placement" }));
    assert.ok(matchesFilter(mike, { type: "any" }));
  });
});

describe("triage: duplicates", () => {
  const rows = parseTriage("Triage", TRIAGE);
  const apps = [{ sheetRow: 11, company: "Acme Robotics", role: "Software Placement, Leeds", applied: "", status: "Waiting", notes: "", date: "", tab: "Full-time placement" }];

  it("keeps New rows only and returns every duplicate with its reason", () => {
    const { candidates, duplicates } = triage(rows, apps, {});
    assert.deepEqual(candidates.map((c) => c.sheetRow), [2, 6, 10]);
    assert.deepEqual(
      duplicates.map((d) => [d.row.sheetRow, d.reason]),
      [
        [3, "already in Full-time placement row 11: Acme Robotics / Software Placement, Leeds (Waiting)"],
        [4, "same company and role as Triage row 2: Kilo Data Ltd / Data Analyst Placement 2027"],
        [5, "same link as Triage row 2: Kilo Data Ltd / Data Analyst Placement 2027"],
        [8, "same company and role as Triage row 7: Nova Group / Quantitative Researcher Intern"],
      ]
    );
  });

  it("filters duplicates too", () => {
    const { candidates, duplicates } = triage(rows, apps, { query: "kilo" });
    assert.deepEqual([candidates.map((c) => c.sheetRow), duplicates.map((d) => d.row.sheetRow)], [[2], [4, 5]]);
  });
});

describe("list_triage tool", () => {
  it("lists candidates and duplicates against the real application tabs, reading only", async () => {
    const { ok, text } = await list();
    assert.ok(ok, text);
    assert.match(text, /^3 candidate\(s\) and 4 duplicate\(s\) among the "New" rows of Triage\./);
    assert.match(text, /row 2 \| Kilo Data Ltd \| Data Analyst Placement 2027 \| London \| closes \? \| JOB SEARCH: CẦN XEM LẠI \(title only\) \| https:\/\/a/);
    assert.match(text, /row 6 .* no link \(open the alert email\)/);
    assert.match(text, /row 3 \| Acme Robotics UK .*: already in Full-time placement row 11/);
  });

  it("passes query and type through", async () => {
    const { text } = await list({ query: "Bristol", type: "part-time" });
    assert.match(text, /^1 candidate\(s\) and 0 duplicate\(s\) .* matching \{"query":"Bristol","type":"part-time"\}/);
  });
});

describe("rank_postings: evidence", () => {
  const OK_FACTS = factsSchema.parse({ search: "placement", kind: "placement", sponsorship: "offered", workMode: "remote", hourlyPayGbp: 14 });
  const p = (id: string, evidence?: "jd" | "title", facts = OK_FACTS) => ({ id, company: id, role: "Placement", facts, requiredKeywords: ["python"], niceKeywords: [], evidence });
  const rank = (...ps: ReturnType<typeof p>[]) => rankPostings(ps, rulesSchema.parse({}), parseProfile(SAMPLE_PROFILE), TODAY);

  it("caps a title-only posting at CAUTION with the reason, and leaves jd and default alone", () => {
    const { ranked } = rank(p("jd", "jd"), p("default"), p("title", "title"));
    const by = Object.fromEntries(ranked.map((x) => [x.posting.id, x]));
    assert.equal(by.jd!.verdict, "OK");
    assert.equal(by.default!.verdict, "OK");
    assert.equal(by.title!.verdict, "CAUTION");
    assert.deepEqual(by.title!.flags.filter((f) => f.rule === "evidence").map((f) => f.message), ["title only: JD not read"]);
  });

  it("still skips a title-only posting that breaks a rule", () => {
    const result = rank(p("t", "title", factsSchema.parse({ ...OK_FACTS, sponsorship: "not_offered" })));
    assert.deepEqual(result.skipped.map((s) => s.posting.id), ["t"]);
  });
});

describe("triage: hours and alert text in a role are noise", () => {
  it("pairs roles that differ only by such a bracket or suffix", () => {
    assert.equal(
      roleSimilarity("Associate Software Engineer (part-time, job-share or full-time basis stated in alert)", "Associate Software Engineer (alert 'part time in Bristol City Centre')"),
      1
    );
    assert.equal(roleSimilarity("Customer Advisor (part-time or job-share)", "Customer Advisor - part-time"), 1);
    assert.equal(roleSimilarity("Barista (part time)", "Barista"), 1);
    assert.equal(roleSimilarity("Barista (Clifton)", "Barista (Cribbs)"), 0.5); // a bracket about something else still counts
  });

  it("shows the Zurich pair as a duplicate", () => {
    const grid = [HEADER, r("Zurich Insurance", "Associate Software Engineer (part-time, job-share or full-time basis stated in alert)"), r("Zurich Insurance", "Associate Software Engineer (alert 'part time in Bristol City Centre')")];
    assert.deepEqual(triage(parseTriage("Triage", grid), [], {}).duplicates.map((d) => d.row.sheetRow), [3]);
  });
});

describe("rank_postings: listing", () => {
  const OK_FACTS = factsSchema.parse({ search: "placement", kind: "placement", sponsorship: "offered", workMode: "remote", hourlyPayGbp: 14 });
  const p = (id: string, listing?: "open" | "closed" | "unknown", listingNote?: string) => ({
    id, company: id, role: "Placement", facts: OK_FACTS, requiredKeywords: ["python"], niceKeywords: [], evidence: "jd" as const, listing, listingNote,
  });

  it("never ranks a closed listing, whatever its score, and keeps open and unknown as before", () => {
    const res = rankPostings([p("closed", "closed", "This job has expired on Indeed"), p("open", "open"), p("unknown")], rulesSchema.parse({}), parseProfile(SAMPLE_PROFILE), TODAY);
    assert.deepEqual(res.ranked.map((x) => [x.posting.id, x.verdict]), [["open", "OK"], ["unknown", "OK"]]);
    assert.deepEqual(res.closed.map((x) => x.id), ["closed"]);
  });

  it("shows CLOSED with the page's words in the tool output, after the ranked ones", async () => {
    const { deps } = makeDeps();
    const out = await runRankPostings(deps, { postings: [p("Gone", "closed", "Not currently accepting applications"), p("Live", "open")] });
    assert.match(out.text, /^Ranked 1 of 2 posting\(s\); 0 skipped, 1 closed\./);
    assert.match(out.text, /Closed \(not ranked\):\n {2}- Gone \(Gone \/ Placement\): CLOSED, the page says "Not currently accepting applications"/);
    assert.ok(out.text.indexOf("Live") < out.text.indexOf("Gone"));
  });
});

describe("rank_postings: a read part-time JD without hours or pay", () => {
  const PT = { search: "part-time", kind: "part-time", hoursPerWeek: 16, hourlyPayGbp: 13, workMode: "onsite", commuteMinutes: 20 } as const;
  const p = (id: string, evidence: "jd" | "title", over: Record<string, unknown> = {}) => ({
    id, company: id, role: "Barista", facts: factsSchema.parse({ ...PT, ...over }), requiredKeywords: [], niceKeywords: [], evidence,
  });
  const rules = rulesSchema.parse({ partTime: { unavailableDays: ["Fri"] } });
  const rank = (...ps: ReturnType<typeof p>[]) => rankPostings(ps, rules, parseProfile(SAMPLE_PROFILE), TODAY);

  it("is SKIP with the Hub's review note", () => {
    const r = rank(p("nohours", "jd", { hoursPerWeek: undefined }), p("nopay", "jd", { hourlyPayGbp: undefined }), p("clear", "jd"));
    assert.deepEqual(r.ranked.map((x) => x.posting.id), ["clear"]);
    const why = Object.fromEntries(r.skipped.map((s) => [s.posting.id, s.reasons.map((f) => f.message)]));
    assert.deepEqual(why.nohours, ["The JD does not state hours: review when the JD is clear (<=20 h, no Fri, finishes before midnight)."]);
    assert.match(why.nopay![0]!, /does not state pay: review when/);
  });

  it("keeps a title-only row at CAUTION, title only", () => {
    const r = rank(p("t", "title", { hoursPerWeek: undefined, hourlyPayGbp: undefined }));
    assert.equal(r.ranked[0]!.verdict, "CAUTION");
    assert.deepEqual(r.ranked[0]!.flags.filter((f) => f.severity === "skip"), []);
    assert.ok(r.ranked[0]!.flags.some((f) => f.message === "title only: JD not read"));
  });
});
