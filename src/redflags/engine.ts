import * as z from "zod/v4";
import { DAYS, type Rules } from "../rules/schema.ts";
import { payFloor } from "../rules/wage.ts";
import { AI_POLICY_NOTE, type PostingScan } from "./postingText.ts";

const tri = z.enum(["yes", "no", "unknown"]).default("unknown");

/**
 * Facts about ONE job posting. Claude fills these in from the posting text.
 * The descriptions tell it to use "unknown" (or leave the field out) whenever the posting does not say,
 * so the engine reports "to check" instead of acting on a guess.
 */
export const factsSchema = z.object({
  search: z.enum(["placement", "part-time"]).describe("Which search the posting belongs to"),
  company: z.string().optional(),
  role: z.string().optional(),
  kind: z
    .enum(["placement", "internship", "part-time", "fixed-term-contract", "graduate-or-permanent", "other"])
    .describe("What the posting actually is. A placement under 12 months or an internship is allowed in the placement search but flagged as a fallback (CAUTION by default, see the shortPlacement rule)"),
  durationMonths: z.number().positive().optional().describe("Length of a placement or internship in months, only if stated"),
  startDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional()
    .describe("Start date as YYYY-MM-DD, only if stated. Used to pick the right minimum-wage rate"),
  hoursPerWeek: z.number().positive().optional().describe("Contract hours per week, only if stated"),
  hourlyPayGbp: z.number().positive().optional().describe("Hourly pay in GBP, only if stated"),
  annualSalaryGbp: z.number().positive().optional().describe("Annual salary in GBP, only if stated"),
  sponsorship: z
    .enum(["offered", "not_offered", "unknown"])
    .default("unknown")
    .describe("Whether the employer sponsors visas. unknown unless the posting says"),
  considersGraduateVisa: tri.describe("Whether the employer accepts Graduate Visa holders or applicants. unknown unless stated"),
  requiredUkResidencyYears: z
    .number()
    .min(0)
    .optional()
    .describe("Years of UK residency the posting requires, only if stated"),
  securityVetting: z
    .enum(["none", "required", "unknown"])
    .default("unknown")
    .describe("Whether security vetting or clearance is required. unknown unless stated"),
  requiresUkDrivingLicence: tri.describe("Whether a UK driving licence is required. unknown unless stated"),
  relocationSupport: tri.describe("Whether relocation support is offered. unknown unless stated"),
  workMode: z.enum(["onsite", "hybrid", "remote", "unknown"]).default("unknown"),
  officeDaysPerWeek: z.number().min(0).max(7).optional().describe("Days per week in the office, only if stated"),
  commuteMinutes: z
    .number()
    .min(0)
    .optional()
    .describe("Door-to-door commute from the user's home in minutes. Only pass a figure that was actually looked up, never a guess"),
  roleFit: z
    .enum(["ai-data-software", "other-tech", "non-tech", "unknown"])
    .default("unknown")
    .describe("How much the work is AI, data or software"),
  fixedWeekdayDaytimeShifts: z
    .boolean()
    .optional()
    .describe("True if the posting says fixed weekday daytime shifts, which may clash with classes"),
  zeroHours: tri.describe("Part-time: whether the contract is zero-hours. unknown unless stated"),
  shiftEndsAfterMidnight: tri.describe("Part-time: whether any shift ends after midnight. unknown unless stated"),
  heavyTrainingOrCertificates: tri.describe(
    "Part-time: whether the job needs heavy training or a certificate before starting (e.g. enhanced DBS, SIA licence). unknown unless stated"
  ),
  selfEmployedOrCommissionOnly: tri.describe("Part-time: whether the work is self-employed or paid by commission only. unknown unless stated"),
  seniorOrExperienceRequired: tri.describe(
    "Part-time: whether it is a senior, supervisor or team-leader role, or says previous experience is required. unknown unless stated"
  ),
  fixedShiftDays: z
    .array(z.enum(DAYS))
    .optional()
    .describe("Part-time: days the posting fixes shifts on, only if stated (e.g. a Fri-Sun rota). Leave out for flexible or unstated days"),
});

export type Facts = z.output<typeof factsSchema>;

export type Severity = "skip" | "warn" | "negotiate" | "check" | "bonus" | "note";
export interface Flag {
  severity: Severity;
  rule: string;
  message: string;
}
export type Verdict = "SKIP" | "CAUTION" | "OK";
export interface Evaluation {
  verdict: Verdict;
  flags: Flag[];
}

const ASSUMED_FULL_TIME_HOURS = 37.5;
const gbp = (n: number) => `£${n.toFixed(2)}`;

interface CommuteLimit {
  minutes: number;
  label: string;
}

function commuteLimit(facts: Facts, rules: Rules): CommuteLimit | null {
  const c = rules.commute;
  if (facts.workMode === "remote") return null;
  if (facts.workMode === "hybrid") {
    if (facts.officeDaysPerWeek === undefined) {
      return { minutes: c.hybridMaxMinutes, label: `hybrid (office days not stated, assuming up to ${c.hybridMaxOfficeDays})` };
    }
    if (facts.officeDaysPerWeek <= c.hybridMaxOfficeDays) {
      return { minutes: c.hybridMaxMinutes, label: `hybrid, ${facts.officeDaysPerWeek} office days` };
    }
    return { minutes: c.onsiteMaxMinutes, label: `hybrid with ${facts.officeDaysPerWeek} office days, treated as on site` };
  }
  if (facts.workMode === "onsite") return { minutes: c.onsiteMaxMinutes, label: "on site" };
  return { minutes: c.onsiteMaxMinutes, label: "work pattern not stated, assuming on site" };
}

/** Apply the user's rules to the facts of one posting. Pure: no network, no files. */
export function evaluate(facts: Facts, rules: Rules, today: string, scan?: PostingScan): Evaluation {
  const flags: Flag[] = [];
  const add = (severity: Severity, rule: string, message: string) => flags.push({ severity, rule, message });
  const placement = facts.search === "placement";
  const partTime = facts.search === "part-time";

  // 1. Visa sponsorship / Graduate Visa (placement search only)
  if (placement && rules.needsVisaSponsorship) {
    if (facts.sponsorship === "not_offered") add("skip", "visa-sponsorship", "The employer does not offer visa sponsorship.");
    if (facts.considersGraduateVisa === "no") {
      add("skip", "graduate-visa", "The employer does not consider Graduate Visa holders or applicants.");
    }
    if (facts.sponsorship === "unknown" && facts.considersGraduateVisa === "unknown") {
      add("check", "visa", "The posting does not say whether it sponsors visas or accepts Graduate Visa holders. Check before investing time.");
    }
  } else if (placement && facts.sponsorship === "not_offered") {
    // Say why a stated "no sponsorship" did not count, so a silent pass is not mistaken for a missed rule.
    add("note", "visa-sponsorship", "No visa sponsorship offered: not a problem, because your rules say you only need the right to work.");
  }

  // 2. UK residency and security vetting
  if (facts.requiredUkResidencyYears !== undefined && facts.requiredUkResidencyYears > rules.ukResidencyYears) {
    add(
      "skip",
      "uk-residency",
      `Requires ${facts.requiredUkResidencyYears} years of UK residency; your rules file says ${rules.ukResidencyYears}.`
    );
  }
  if (facts.securityVetting === "required") {
    add(
      "warn",
      "security-vetting",
      "Security vetting is required. A clean record helps, but vetting can also look at nationality and residency history, so read the eligibility section of the posting before applying."
    );
  }

  // 3. Driving licence
  if (facts.requiresUkDrivingLicence === "yes" && !rules.hasUkDrivingLicence) {
    add("skip", "driving-licence", "Requires a UK driving licence and your rules file says you do not have one.");
  }

  // 4. Type of role
  if (placement) {
    if (facts.kind === "fixed-term-contract" || facts.kind === "graduate-or-permanent") {
      add("skip", "role-type", `This is a ${facts.kind.replace(/-/g, " ")} role, not a placement or internship.`);
    } else if (facts.kind === "part-time" || facts.kind === "other") {
      add("warn", "role-type", "This does not clearly look like a placement or internship. Confirm what it is.");
    } else if (facts.kind === "placement" && facts.durationMonths !== undefined && facts.durationMonths < 12) {
      add(
        rules.shortPlacement,
        "short-placement",
        `A ${facts.durationMonths}-month placement is shorter than a full year: treat it as a fallback, and check with your placement team whether it meets your course's placement requirement.`
      );
    } else if (facts.kind === "internship") {
      add(
        rules.shortPlacement,
        "internship",
        "Internship, not a full placement year: treat it as a fallback, and check its dates against your placement year and course calendar."
      );
    }
  } else if (partTime && facts.kind !== "part-time") {
    add("warn", "role-type", "This does not look like a part-time role.");
  }

  // 5. Fit with AI / data / software (placement search)
  if (placement) {
    if (facts.roleFit === "ai-data-software") add("bonus", "role-fit", "The work is AI, data or software.");
    if (facts.roleFit === "other-tech") add("note", "role-fit", "Technical, but not clearly AI, data or software.");
    if (facts.roleFit === "non-tech") add("warn", "role-fit", "The work is not AI, data or software.");
  }

  // 6. Part-time hours versus the visa limit
  if (partTime) {
    const { maxHoursPerWeek: max, negotiableUpToHours: nego } = rules.partTime;
    const h = facts.hoursPerWeek;
    if (h === undefined) {
      add("check", "hours", `Weekly hours are not stated. Confirm they stay within your ${max}h limit.`);
    } else if (h > nego) {
      add("skip", "hours", `${h}h/week is above ${nego}h, too far over your ${max}h limit to negotiate.`);
    } else {
      if (h > max) {
        add(
          "negotiate",
          "hours",
          `${h}h/week is over your ${max}h limit. Worth asking the employer to cap the contract at ${max}h (an email can be drafted).`
        );
      }
      add("note", "combined-hours", "If you hold more than one job, check whether your visa's weekly limit counts them together.");
    }
  }

  // 6b. Part-time hard blockers. Unknown never blocks.
  if (partTime) {
    const blockers: [string, string, string][] = [
      [facts.zeroHours, "zero-hours", "Zero-hours contract."],
      [facts.shiftEndsAfterMidnight, "late-shift", "Shifts end after midnight."],
      [facts.heavyTrainingOrCertificates, "training", "Needs heavy training or a certificate (such as enhanced DBS) before starting."],
      [facts.selfEmployedOrCommissionOnly, "self-employed", "Self-employed or commission-only work."],
      [facts.seniorOrExperienceRequired, "seniority", "A senior, supervisor or team-leader role, or previous experience required."],
    ];
    for (const [value, rule, message] of blockers) if (value === "yes") add("skip", rule, message);
    const days = facts.fixedShiftDays ?? [];
    const never = days.filter((d) => rules.partTime.unavailableDays.includes(d));
    const unsure = days.filter((d) => rules.partTime.unconfirmedDays.includes(d) && !never.includes(d));
    if (never.length > 0) add("skip", "shift-days", `Fixed shifts on ${never.join(", ")}, a day you are not free.`);
    if (unsure.length > 0) add("warn", "shift-days", `Fixed shifts on ${unsure.join(", ")}: your availability that day is not confirmed yet.`);
  }

  // 7. Commute. For a placement (a year away, where moving is normal) it is a comparison point, never a limit:
  // over the daily limit means likely relocation, a note. Part-time keeps the limit.
  const limit = commuteLimit(facts, rules);
  if (placement && facts.workMode === "unknown") {
    add(
      "check",
      "work-mode",
      `Work pattern (on site, hybrid or remote) is not stated. It decides whether you would commute (up to ${rules.commute.hybridMaxMinutes} min for up to ${rules.commute.hybridMaxOfficeDays} office days, ${rules.commute.onsiteMaxMinutes} min otherwise) or more likely relocate.`
    );
  }
  if (limit) {
    if (facts.commuteMinutes === undefined) {
      const from = rules.homePostcode ? ` from ${rules.homePostcode}` : "";
      const use = placement ? "to compare locations; for a placement, moving is normal" : `limit ${limit.minutes} min, ${limit.label}`;
      add("check", "commute", `Commute${from} is not known (${use}). Look it up in a maps app.`);
    } else if (facts.commuteMinutes > limit.minutes) {
      if (placement) {
        add(
          "note",
          "commute",
          `Commute of about ${facts.commuteMinutes} min is over the ${limit.minutes} min you would do daily (${limit.label}): likely relocation. Compare the location with your other options; on its own it is no reason to skip.`
        );
      } else {
        add(
          rules.commute.overLimit,
          "commute",
          `Commute of about ${facts.commuteMinutes} min exceeds your ${limit.minutes} min limit (${limit.label}).`
        );
      }
    } else if (facts.commuteMinutes <= limit.minutes * rules.commute.bonusFraction) {
      add("bonus", "commute", `Short commute of about ${facts.commuteMinutes} min.`);
    }
  }

  // 8. Relocation support
  if (
    placement &&
    facts.relocationSupport === "no" &&
    facts.workMode !== "remote" &&
    !(limit && facts.commuteMinutes !== undefined && facts.commuteMinutes <= limit.minutes)
  ) {
    add("warn", "relocation", "No relocation support: you would have to arrange and pay for housing near the workplace yourself.");
  }

  // 9. Pay against the legal minimum
  let hourly: number | undefined;
  let assumption = "";
  if (facts.hourlyPayGbp !== undefined) {
    hourly = facts.hourlyPayGbp;
  } else if (facts.annualSalaryGbp !== undefined) {
    const hours = facts.hoursPerWeek ?? ASSUMED_FULL_TIME_HOURS;
    hourly = facts.annualSalaryGbp / 52 / hours;
    if (facts.hoursPerWeek === undefined) assumption = ` (assuming ${ASSUMED_FULL_TIME_HOURS}h/week)`;
  }
  const floor = payFloor(rules, facts.startDate ?? today);

  if (hourly === undefined) {
    add("check", "pay", `Pay is not stated. The floor is ${gbp(floor.rate)}/hour (${floor.label}).`);
  } else if (hourly < floor.rate) {
    const base = `About ${gbp(hourly)}/hour${assumption} is below ${gbp(floor.rate)}/hour (${floor.label}).`;
    if (partTime) {
      add("skip", "min-wage", base);
    } else if (facts.kind === "placement") {
      add(
        "warn",
        "min-wage",
        `${base} Work placements of up to one year that are a required part of a UK degree are exempt from the minimum wage, so this can be legal. Confirm with your placement team that it counts, then decide if the pay is acceptable.`
      );
    } else if (facts.kind === "internship") {
      add(
        "warn",
        "min-wage",
        `${base} The course-placement exemption does not cover internships that are not part of your course, so ask the employer how this pay is lawful.`
      );
    } else {
      add("warn", "min-wage", base);
    }
  }

  // 10. Shifts versus classes
  if (facts.fixedWeekdayDaytimeShifts === true) {
    add("warn", "class-clash", "Fixed weekday daytime shifts may clash with your timetable. Compare against it before applying.");
  }

  // 11. The posting's own text (only when check_red_flags is given its postingId)
  if (scan && scan.aiPolicy.length > 0) {
    add("warn", "ai-use-policy", `${AI_POLICY_NOTE} The posting says: ${scan.aiPolicy.map((x) => `"${x}"`).join(" ")}`);
  }
  if (scan && scan.requiredCv.length > 0) {
    add("check", "cv-must-include", `The posting asks the CV to include something specific. Put each in the CV from your profile, or fill it in the profile first; never guess it: ${scan.requiredCv.map((x) => `"${x}"`).join(" ")}`);
  }

  const verdict: Verdict = flags.some((f) => f.severity === "skip")
    ? "SKIP"
    : flags.some((f) => f.severity === "warn" || f.severity === "negotiate")
      ? "CAUTION"
      : "OK";
  return { verdict, flags };
}

const SECTIONS: { severity: Severity; heading: string }[] = [
  { severity: "skip", heading: "Skip reasons" },
  { severity: "warn", heading: "Warnings" },
  { severity: "negotiate", heading: "Worth negotiating" },
  { severity: "check", heading: "To check" },
  { severity: "bonus", heading: "Good signs" },
  { severity: "note", heading: "Notes" },
];

export function formatEvaluation(facts: Facts, ev: Evaluation, source: string): string {
  const title = [facts.company, facts.role].filter(Boolean).join(" / ") || "(unnamed posting)";
  const lines = [`Red-flag check: ${title} [${facts.search} search]`, `Verdict: ${ev.verdict}`];
  for (const { severity, heading } of SECTIONS) {
    const items = ev.flags.filter((f) => f.severity === severity);
    if (items.length === 0) continue;
    lines.push("", `${heading}:`);
    for (const f of items) lines.push(`  - [${f.rule}] ${f.message}`);
  }
  if (ev.verdict === "SKIP") {
    lines.push("", "Suggested next step: skip it (no CV or cover letter) unless you want to override.");
  }
  lines.push("", `Rules: ${source}`);
  return lines.join("\n");
}
