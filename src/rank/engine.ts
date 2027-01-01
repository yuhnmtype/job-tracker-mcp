import { matchProfile, normKw } from "../profile/match.ts";
import type { Profile } from "../profile/parse.ts";
import { evaluate, type Facts, type Flag, type Severity } from "../redflags/engine.ts";
import type { Rules } from "../rules/schema.ts";
import { diffDays } from "../tracker/dates.ts";

/** Every number the ranking uses. Change the scoring here and nowhere else. */
export const RANK_WEIGHTS = {
  /** Share of the score that comes from fit and from flags (adds up to 1). */
  fit: 0.7,
  flags: 0.3,
  /** How much a required and a nice-to-have keyword weigh inside fit. */
  required: 2,
  nice: 1,
  /** Credit for a keyword that only appears in a skills list (evidence in an item counts 1, no evidence 0). */
  listedOnlyCredit: 0.5,
  /** Flags start here, move by flagStep per flag, and are clamped to 0..1. */
  flagStart: 0.5,
  flagStep: { bonus: 0.25, warn: -0.25, negotiate: -0.1, check: -0.05, note: 0, skip: 0 } satisfies Record<Severity, number>,
  /** Scores this close count as equal, and the sooner closing date goes first. */
  tiePoints: 5,
};

export interface Posting {
  id: string;
  company: string;
  role: string;
  facts: Facts;
  requiredKeywords: string[];
  niceKeywords: string[];
  /** Shown only: never scored and never a gap, even if the same words are also in a keyword list. */
  softSkills?: string[];
  /** YYYY-MM-DD */
  closingDate?: string;
  /** "title" when the job description was not read: never OK. Default "jd". */
  evidence?: "jd" | "title";
  /** "closed" when the page says the job is expired or not accepting applications: verdict CLOSED, never ranked. */
  listing?: "open" | "closed" | "unknown";
  /** The page's own words for a closed listing, shown as the reason. */
  listingNote?: string;
}

export interface RankedPosting {
  posting: Posting;
  verdict: "OK" | "CAUTION";
  /** 0..100. When fit is null this holds the flags part only. */
  score: number;
  /** 0..1, or null when there were no keywords or no profile to match them against. */
  fit: number | null;
  /** 0..1 */
  flagScore: number;
  /** Required keywords with no evidence in the profile: never claim these. */
  gaps: string[];
  flags: Flag[];
  /** Days until the closing date, when known. */
  daysLeft?: number;
}

export interface RankResult {
  ranked: RankedPosting[];
  skipped: { posting: Posting; reasons: Flag[] }[];
  closed: Posting[];
}

function scoreFit(posting: Posting, profile: Profile): { fit: number | null; gaps: string[] } {
  // Required first: the matcher drops repeats, so a keyword in both lists counts once, as required.
  const soft = new Set((posting.softSkills ?? []).map(normKw));
  const scored = [...posting.requiredKeywords, ...posting.niceKeywords].filter((k) => !soft.has(normKw(k)));
  const r = matchProfile(profile, scored, { maxItems: 0, bulletsPerItem: 0 });
  const required = new Set(posting.requiredKeywords.map(normKw));
  const isRequired = (k: string) => required.has(normKw(k));
  let earned = 0;
  let total = 0;
  for (const k of r.keywords) {
    const weight = isRequired(k) ? RANK_WEIGHTS.required : RANK_WEIGHTS.nice;
    const credit = r.gaps.includes(k) ? 0 : r.listedOnly.includes(k) ? RANK_WEIGHTS.listedOnlyCredit : 1;
    earned += weight * credit;
    total += weight;
  }
  return { fit: total > 0 ? earned / total : null, gaps: r.gaps.filter(isRequired) };
}

function scoreFlags(flags: Flag[]): number {
  const sum = flags.reduce((s, f) => s + RANK_WEIGHTS.flagStep[f.severity], RANK_WEIGHTS.flagStart);
  return Math.min(1, Math.max(0, sum));
}

/** Round to a whole number, ignoring float noise (78.49999999 is 78.5, so 79). */
export const roundPoints = (n: number): number => Math.round(Number(n.toFixed(6)));

/**
 * Order one tier. "Within 5 points" is not transitive (80, 76, 72), so a pairwise comparison could give a different
 * order for a different input order. Instead, each group starts at the highest score left and takes everything within
 * tiePoints of it; dates only reorder postings inside a group.
 */
function orderTier(tier: RankedPosting[]): RankedPosting[] {
  const byScore = [...tier].sort((a, b) => b.score - a.score);
  const out: RankedPosting[] = [];
  while (byScore.length > 0) {
    const top = byScore[0]!.score;
    const size = byScore.filter((p) => top - p.score <= RANK_WEIGHTS.tiePoints).length;
    const days = (p: RankedPosting) => p.daysLeft ?? Number.MAX_SAFE_INTEGER;
    out.push(...byScore.splice(0, size).sort((a, b) => days(a) - days(b) || b.score - a.score));
  }
  return out;
}

/** Score and order postings. Pure: no network, no files. A null profile means fit is unknown for every posting. */
export function rankPostings(postings: Posting[], rules: Rules, profile: Profile | null, today: string): RankResult {
  const ranked: RankedPosting[] = [];
  const skipped: RankResult["skipped"] = [];
  const closed: Posting[] = [];

  for (const posting of postings) {
    if (posting.listing === "closed") {
      closed.push(posting);
      continue;
    }
    const evaluation = evaluate(posting.facts, rules, today);
    const { flags } = evaluation;
    let { verdict } = evaluation;
    if (posting.evidence === "title" && verdict !== "SKIP") {
      verdict = "CAUTION";
      flags.push({ severity: "check", rule: "evidence", message: "title only: JD not read" });
    }
    const f = posting.facts;
    const payUnknown = f.hourlyPayGbp === undefined && f.annualSalaryGbp === undefined;
    if (posting.evidence !== "title" && f.search === "part-time" && (f.hoursPerWeek === undefined || payUnknown) && verdict !== "SKIP") {
      verdict = "SKIP";
      const missing = [f.hoursPerWeek === undefined && "hours", payUnknown && "pay"].filter(Boolean).join(" and ");
      const days = rules.partTime.unavailableDays.map((d) => `, no ${d}`).join("");
      flags.push({
        severity: "skip",
        rule: "jd-unclear",
        message: `The JD does not state ${missing}: review when the JD is clear (<=${rules.partTime.maxHoursPerWeek} h${days}, finishes before midnight).`,
      });
    }
    if (verdict === "SKIP") {
      skipped.push({ posting, reasons: flags.filter((f) => f.severity === "skip") });
      continue;
    }
    const daysLeft = posting.closingDate === undefined ? undefined : diffDays(posting.closingDate, today);
    if (daysLeft !== undefined && daysLeft < 0) {
      closed.push(posting);
      continue;
    }
    const { fit, gaps } = profile ? scoreFit(posting, profile) : { fit: null, gaps: [] };
    const flagScore = scoreFlags(flags);
    const score = roundPoints(100 * (RANK_WEIGHTS.fit * (fit ?? 0) + RANK_WEIGHTS.flags * flagScore));
    ranked.push({ posting, verdict, score, fit, flagScore, gaps, flags, daysLeft });
  }

  const tiers = (["OK", "CAUTION"] as const).flatMap((verdict) => {
    const tier = ranked.filter((r) => r.verdict === verdict);
    return [tier.filter((r) => r.fit !== null), tier.filter((r) => r.fit === null)];
  });
  return { ranked: tiers.flatMap(orderTier), skipped, closed };
}
