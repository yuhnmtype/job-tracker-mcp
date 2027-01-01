import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { runCheckRedFlags } from "../src/tools/checkRedFlags.ts";
import type * as z from "zod/v4";
import type { rulesSchema } from "../src/rules/schema.ts";
import type { factsSchema } from "../src/redflags/engine.ts";
import { makeDeps } from "./fixtures/sampleTracker.ts";

type Facts = z.input<typeof factsSchema>;
type RulesInput = z.input<typeof rulesSchema>;

const run = async (facts: Facts, rules: RulesInput = {}) => (await runCheckRedFlags(makeDeps({}, rules).deps, facts)).text;
const verdictOf = (text: string) => /Verdict: (\w+)/.exec(text)?.[1];

/** A placement posting that triggers nothing: remote, offered sponsorship, AI/data role. */
const cleanPlacement: Facts = {
  search: "placement",
  kind: "placement",
  sponsorship: "offered",
  roleFit: "ai-data-software",
  workMode: "remote",
  hourlyPayGbp: 14,
};
const cleanPartTime: Facts = { search: "part-time", kind: "part-time", hoursPerWeek: 18, workMode: "onsite", commuteMinutes: 20, hourlyPayGbp: 13 };

describe("check_red_flags: baseline", () => {
  it("returns OK when nothing is wrong", async () => {
    const text = await run(cleanPlacement);
    assert.equal(verdictOf(text), "OK");
    assert.match(text, /Good signs/);
    assert.match(text, /Rules: test rules/);
  });

  it("lists unknowns under 'To check' without changing the verdict", async () => {
    const text = await run({ search: "placement", kind: "placement", workMode: "remote", roleFit: "ai-data-software" });
    assert.equal(verdictOf(text), "OK");
    assert.match(text, /\[visa\]/);
    assert.match(text, /\[pay\]/);
  });

  it("names the company and role in the header", async () => {
    const text = await run({ ...cleanPlacement, company: "Acme", role: "Data Placement" });
    assert.match(text, /Red-flag check: Acme \/ Data Placement \[placement search\]/);
  });
});

describe("check_red_flags: visa, residency, vetting, licence", () => {
  it("skips when there is no sponsorship", async () => {
    const text = await run({ ...cleanPlacement, sponsorship: "not_offered" });
    assert.equal(verdictOf(text), "SKIP");
    assert.match(text, /\[visa-sponsorship\]/);
    assert.match(text, /skip it \(no CV or cover letter\)/);
  });

  it("skips when Graduate Visa holders are not considered", async () => {
    const text = await run({ ...cleanPlacement, considersGraduateVisa: "no" });
    assert.equal(verdictOf(text), "SKIP");
    assert.match(text, /\[graduate-visa\]/);
  });

  it("ignores the visa rule when the rules file says no sponsorship is needed", async () => {
    const text = await run({ ...cleanPlacement, sponsorship: "not_offered" }, { needsVisaSponsorship: false });
    assert.equal(verdictOf(text), "OK");
    assert.match(text, /Notes:[\s\S]*\[visa-sponsorship\] No visa sponsorship offered: not a problem/);
  });

  it("does not apply the sponsorship rule to part-time searches", async () => {
    const text = await run({ ...cleanPartTime, sponsorship: "not_offered" });
    assert.ok(!text.includes("[visa-sponsorship]"));
  });

  it("skips when more UK residency is required than the user has", async () => {
    const text = await run({ ...cleanPlacement, requiredUkResidencyYears: 5 });
    assert.equal(verdictOf(text), "SKIP");
    assert.match(text, /5 years of UK residency; your rules file says 0/);
  });

  it("allows residency the user already meets", async () => {
    const text = await run({ ...cleanPlacement, requiredUkResidencyYears: 3 }, { ukResidencyYears: 3 });
    assert.equal(verdictOf(text), "OK");
  });

  it("warns, but does not skip, for security vetting", async () => {
    const text = await run({ ...cleanPlacement, securityVetting: "required" });
    assert.equal(verdictOf(text), "CAUTION");
    assert.match(text, /\[security-vetting\]/);
  });

  it("skips a licence requirement only while the user has no licence", async () => {
    const facts: Facts = { ...cleanPlacement, requiresUkDrivingLicence: "yes" };
    assert.equal(verdictOf(await run(facts)), "SKIP");
    assert.equal(verdictOf(await run(facts, { hasUkDrivingLicence: true })), "OK");
  });
});

describe("check_red_flags: kind of role and fit", () => {
  it("skips fixed-term and permanent roles in the placement search", async () => {
    assert.equal(verdictOf(await run({ ...cleanPlacement, kind: "fixed-term-contract" })), "SKIP");
    assert.equal(verdictOf(await run({ ...cleanPlacement, kind: "graduate-or-permanent" })), "SKIP");
  });

  it("treats a 6-month placement or an internship as a fallback: CAUTION, never SKIP", async () => {
    const short = await run({ ...cleanPlacement, durationMonths: 6 });
    assert.equal(verdictOf(short), "CAUTION");
    assert.match(short, /\[short-placement\][^\n]*fallback/);

    const intern = await run({ ...cleanPlacement, kind: "internship", durationMonths: 3 });
    assert.equal(verdictOf(intern), "CAUTION");
    assert.match(intern, /\[internship\]/);

    assert.equal(verdictOf(await run({ ...cleanPlacement, durationMonths: 12 })), "OK", "a full year stays OK");
  });

  it("keeps short placements OK when the rules file says note", async () => {
    const short = await run({ ...cleanPlacement, durationMonths: 6 }, { shortPlacement: "note" });
    assert.equal(verdictOf(short), "OK");
    assert.match(short, /\[short-placement\]/);
  });

  it("scores role fit", async () => {
    assert.match(await run({ ...cleanPlacement, roleFit: "non-tech" }), /Warnings:[\s\S]*\[role-fit\]/);
    assert.equal(verdictOf(await run({ ...cleanPlacement, roleFit: "non-tech" })), "CAUTION");
    assert.match(await run({ ...cleanPlacement, roleFit: "other-tech" }), /Notes:[\s\S]*\[role-fit\]/);
  });

  it("warns about a non part-time role in the part-time search", async () => {
    const text = await run({ ...cleanPartTime, kind: "graduate-or-permanent" });
    assert.equal(verdictOf(text), "CAUTION");
    assert.match(text, /\[role-type\]/);
  });
});

describe("check_red_flags: part-time hours", () => {
  it("accepts hours within the limit", async () => {
    assert.equal(verdictOf(await run({ ...cleanPartTime, hoursPerWeek: 20 })), "OK");
  });

  it("suggests negotiating hours between 20 and 25", async () => {
    const text = await run({ ...cleanPartTime, hoursPerWeek: 24.5 });
    assert.equal(verdictOf(text), "CAUTION");
    assert.match(text, /Worth negotiating:[\s\S]*cap the contract at 20h/);
  });

  it("skips hours above 25", async () => {
    const text = await run({ ...cleanPartTime, hoursPerWeek: 26 });
    assert.equal(verdictOf(text), "SKIP");
    assert.match(text, /\[hours\]/);
  });

  it("asks to confirm hours when they are not stated", async () => {
    const text = await run({ ...cleanPartTime, hoursPerWeek: undefined });
    assert.match(text, /To check:[\s\S]*\[hours\]/);
  });

  it("honours custom limits from the rules file", async () => {
    const text = await run({ ...cleanPartTime, hoursPerWeek: 17 }, { partTime: { maxHoursPerWeek: 16, negotiableUpToHours: 18 } });
    assert.equal(verdictOf(text), "CAUTION");
  });
});

describe("check_red_flags: commute", () => {
  const base: Facts = { ...cleanPlacement, workMode: "onsite" };
  // The limits apply to part-time work; for a placement the commute is a comparison note (see below).
  const partTime: Facts = { ...cleanPartTime };

  it("allows up to an hour when hybrid with up to 3 office days", async () => {
    assert.equal(verdictOf(await run({ ...partTime, workMode: "hybrid", officeDaysPerWeek: 3, commuteMinutes: 55 })), "OK");
    assert.equal(verdictOf(await run({ ...partTime, workMode: "hybrid", officeDaysPerWeek: 3, commuteMinutes: 70 })), "CAUTION");
  });

  it("allows only 30 minutes when on site", async () => {
    assert.equal(verdictOf(await run({ ...partTime, commuteMinutes: 40 })), "CAUTION");
    assert.equal(verdictOf(await run({ ...partTime, commuteMinutes: 28 })), "OK");
  });

  it("treats hybrid with 4 or more office days as on site", async () => {
    const text = await run({ ...partTime, workMode: "hybrid", officeDaysPerWeek: 4, commuteMinutes: 40 });
    assert.equal(verdictOf(text), "CAUTION");
    assert.match(text, /30 min limit/);
  });

  it("makes a long placement commute a comparison note (likely relocation), never CAUTION or SKIP on its own", async () => {
    for (const rules of [{}, { commute: { overLimit: "skip" as const } }]) {
      const text = await run({ ...base, commuteMinutes: 150 }, rules);
      assert.equal(verdictOf(text), "OK");
      assert.match(text, /Notes:[\s\S]*\[commute\] Commute of about 150 min is over the 30 min you would do daily \(on site\): likely relocation\./);
    }
    const hybrid = await run({ ...base, workMode: "hybrid", officeDaysPerWeek: 2, commuteMinutes: 70 });
    assert.equal(verdictOf(hybrid), "OK");
    assert.match(hybrid, /likely relocation/);
  });

  it("asks for a placement's commute to compare locations, not against a limit", async () => {
    const text = await run(base);
    assert.match(text, /\[commute\] Commute is not known \(to compare locations; for a placement, moving is normal\)/);
    assert.doesNotMatch(text, /limit 30 min/);
  });

  it("gives a bonus for a short commute", async () => {
    const text = await run({ ...base, commuteMinutes: 12 });
    assert.match(text, /Good signs:[\s\S]*\[commute\]/);
  });

  it("ignores the commute when remote", async () => {
    const text = await run({ ...cleanPlacement, commuteMinutes: 300 });
    assert.ok(!text.includes("[commute]"));
  });

  it("can skip instead of warn when configured (part-time)", async () => {
    const text = await run({ ...partTime, commuteMinutes: 90 }, { commute: { overLimit: "skip" } });
    assert.equal(verdictOf(text), "SKIP");
  });

  it("asks for the commute and names the home postcode from the rules file", async () => {
    const text = await run(base, { homePostcode: "AB1 2CD" });
    assert.match(text, /To check:[\s\S]*\[commute\][^\n]*AB1 2CD/);
  });

  it("asks for the work pattern when it is unknown", async () => {
    const text = await run({ ...cleanPlacement, workMode: "unknown" });
    assert.match(text, /\[work-mode\]/);
  });

  it("assumes on site for part-time jobs without a stated pattern", async () => {
    const text = await run({ ...cleanPartTime, workMode: "unknown", commuteMinutes: 45 });
    assert.equal(verdictOf(text), "CAUTION");
    assert.match(text, /assuming on site/);
  });

  it("warns about missing relocation support unless the job is within commuting range", async () => {
    const far = await run({ ...cleanPlacement, workMode: "onsite", relocationSupport: "no" });
    assert.match(far, /\[relocation\]/);
    const near = await run({ ...cleanPlacement, workMode: "onsite", relocationSupport: "no", commuteMinutes: 20 });
    assert.ok(!near.includes("[relocation]"));
  });
});

describe("check_red_flags: pay", () => {
  it("skips a part-time job below the minimum wage", async () => {
    const text = await run({ ...cleanPartTime, hourlyPayGbp: 11 });
    assert.equal(verdictOf(text), "SKIP");
    assert.match(text, /\[min-wage\][^\n]*£11\.00\/hour is below £12\.71\/hour/);
  });

  it("accepts a part-time job at the minimum wage", async () => {
    assert.equal(verdictOf(await run({ ...cleanPartTime, hourlyPayGbp: 12.71 })), "OK");
  });

  it("uses the April 2027 rate for a job starting after it", async () => {
    const text = await run({ ...cleanPartTime, hourlyPayGbp: 13, startDate: "2027-06-01" });
    assert.equal(verdictOf(text), "SKIP");
    assert.match(text, /£13\.21\/hour/);
  });

  it("uses the 18-20 band when the rules file says so", async () => {
    assert.equal(verdictOf(await run({ ...cleanPartTime, hourlyPayGbp: 11 }, { ageBand: "18-20" })), "OK");
  });

  it("a personal minimum above the legal one raises the floor", async () => {
    assert.equal(verdictOf(await run({ ...cleanPartTime, hourlyPayGbp: 11.9 }, { minHourlyWageGbp: 12 })), "SKIP");
  });

  it("converts an annual placement salary and mentions the placement exemption", async () => {
    const text = await run({ ...cleanPlacement, hourlyPayGbp: undefined, annualSalaryGbp: 22000, hoursPerWeek: 37.5 });
    assert.equal(verdictOf(text), "CAUTION");
    assert.match(text, /£11\.28\/hour/);
    assert.match(text, /exempt from the minimum wage/);
  });

  it("states the hours it assumed when converting a salary", async () => {
    const text = await run({ ...cleanPlacement, hourlyPayGbp: undefined, annualSalaryGbp: 20000 });
    assert.match(text, /assuming 37\.5h\/week/);
  });

  it("does not offer the placement exemption to an internship", async () => {
    const text = await run({ ...cleanPlacement, kind: "internship", hourlyPayGbp: 9 });
    assert.equal(verdictOf(text), "CAUTION");
    assert.match(text, /does not cover internships/);
  });

  it("flags unknown pay and quotes the legal minimum", async () => {
    const text = await run({ ...cleanPlacement, hourlyPayGbp: undefined });
    assert.match(text, /To check:[\s\S]*\[pay\][^\n]*£12\.71/);
  });
});

describe("check_red_flags: classes", () => {
  it("warns about fixed weekday daytime shifts", async () => {
    const text = await run({ ...cleanPartTime, fixedWeekdayDaytimeShifts: true });
    assert.equal(verdictOf(text), "CAUTION");
    assert.match(text, /\[class-clash\]/);
  });
});

describe("check_red_flags: pay floor from the Hub (personal £11.00, 18-20 until a July 2027 birthday)", () => {
  const huy: RulesInput = { ageBand: "18-20", turns21On: "2027-07-01", minHourlyWageGbp: 11 };
  const at = (pay: number, startDate: string) => run({ ...cleanPartTime, hourlyPayGbp: pay, startDate }, huy);

  it("skips £10.90 on 30 Dec 2026: above the £10.85 legal minimum, below the £11.00 personal one", async () => {
    const text = await at(10.9, "2026-12-30");
    assert.equal(verdictOf(text), "SKIP");
    assert.match(text, /below £11\.00\/hour \(your personal minimum; legal £10\.85/);
  });
  it("skips £11.10 on 1 May 2027: below the £11.27 legal minimum for 18-20", async () => {
    const text = await at(11.1, "2027-05-01");
    assert.equal(verdictOf(text), "SKIP");
    assert.match(text, /below £11\.27\/hour \(UK minimum wage for 18-20/);
  });
  it("skips £12.80 on 20 Jul 2027: the 21+ rate of £13.21 applies from turns21On", async () => {
    const text = await at(12.8, "2027-07-20");
    assert.equal(verdictOf(text), "SKIP");
    assert.match(text, /below £13\.21\/hour \(UK minimum wage for 21\+/);
  });
  it("accepts £13.30 on 20 Jul 2027", async () => {
    assert.equal(verdictOf(await at(13.3, "2027-07-20")), "OK");
  });
});

describe("check_red_flags: part-time hard blockers from the Hub", () => {
  const blockers = {
    zeroHours: "zero-hours",
    shiftEndsAfterMidnight: "late-shift",
    heavyTrainingOrCertificates: "training",
    selfEmployedOrCommissionOnly: "self-employed",
    seniorOrExperienceRequired: "seniority",
  } as const;

  it("skips on each blocker stated yes, with its reason, and never on unknown or no", async () => {
    for (const [fact, rule] of Object.entries(blockers)) {
      const text = await run({ ...cleanPartTime, [fact]: "yes" });
      assert.equal(verdictOf(text), "SKIP", fact);
      assert.match(text, new RegExp(`\\[${rule}\\]`), fact);
      assert.equal(verdictOf(await run({ ...cleanPartTime, [fact]: "unknown" })), "OK", fact);
      assert.equal(verdictOf(await run({ ...cleanPartTime, [fact]: "no" })), "OK", fact);
    }
  });

  it("leaves a placement posting alone", async () => {
    assert.equal(verdictOf(await run({ ...cleanPlacement, zeroHours: "yes", seniorOrExperienceRequired: "yes" })), "OK");
  });

  it("skips a fixed shift on an unavailable day and cautions on an unconfirmed one", async () => {
    const days: RulesInput = { partTime: { unavailableDays: ["Fri"], unconfirmedDays: ["Mon"] } };
    const fri = await run({ ...cleanPartTime, fixedShiftDays: ["Fri", "Sat", "Sun"] }, days);
    assert.equal(verdictOf(fri), "SKIP");
    assert.match(fri, /\[shift-days\] Fixed shifts on Fri, a day you are not free/);
    const mon = await run({ ...cleanPartTime, fixedShiftDays: ["Mon", "Tue"] }, days);
    assert.equal(verdictOf(mon), "CAUTION");
    assert.match(mon, /\[shift-days\] Fixed shifts on Mon: your availability/);
    assert.equal(verdictOf(await run({ ...cleanPartTime, fixedShiftDays: ["Sat"] }, days)), "OK");
    assert.equal(verdictOf(await run(cleanPartTime, days)), "OK", "no stated days never blocks");
  });

  it("skips over 20 h/week when negotiableUpToHours is 20", async () => {
    assert.equal(verdictOf(await run({ ...cleanPartTime, hoursPerWeek: 21 }, { partTime: { negotiableUpToHours: 20 } })), "SKIP");
  });
});
