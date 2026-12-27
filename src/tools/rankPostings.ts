import type { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod/v4";
import type { Profile } from "../profile/parse.ts";
import { RANK_WEIGHTS, rankPostings, roundPoints, type Posting, type RankedPosting } from "../rank/engine.ts";
import { factsSchema } from "../redflags/engine.ts";
import { guard, type Deps, type Outcome } from "./shared.ts";

const postingSchema = z.object({
  id: z.string().min(1).describe('Short label shown in the ranking, e.g. "Acme - Data Placement"'),
  company: z.string().min(1).describe("Company name"),
  role: z.string().min(1).describe("Role title"),
  facts: factsSchema.describe("The same facts check_red_flags takes. Only what the posting states; unknown otherwise"),
  requiredKeywords: z
    .array(z.string().min(1))
    .max(60)
    .describe("Concrete skills, tools and methods the posting says are required, as written there. Empty if it names none"),
  niceKeywords: z
    .array(z.string().min(1))
    .max(60)
    .default([])
    .describe("Concrete skills, tools and methods the posting calls desirable or nice to have. May be empty"),
  softSkills: z
    .array(z.string().min(1))
    .max(60)
    .optional()
    .describe('Soft skills the posting asks for, such as "problem solving", "communication" or "teamwork". Shown, never scored'),
  closingDate: z.iso.date().optional().describe("Closing date as YYYY-MM-DD, only if stated"),
  evidence: z
    .enum(["jd", "title"])
    .default("jd")
    .describe('"jd" if the job description was read, "title" if only the title, company and location are known. A "title" posting is never OK'),
  listing: z
    .enum(["open", "closed", "unknown"])
    .default("unknown")
    .describe('"closed" if the page says the job expired, is closed or is not accepting applications; "open" if the page is live. A closed posting gets verdict CLOSED and is never ranked'),
  listingNote: z.string().optional().describe("For a closed listing, the page's own words, e.g. 'This job has expired on Indeed'"),
});

export const rankPostingsInput = z.object({
  postings: z.array(postingSchema).min(1).max(300).describe("The postings to compare, 1 to 300"),
  limit: z.number().int().min(1).optional().describe("Show only the top N ranked postings. Skipped and closed ones are always listed"),
});

const name = (p: Posting) => `${p.id} (${p.company} / ${p.role})`;

function closes(r: RankedPosting): string {
  if (r.daysLeft === undefined) return "not stated";
  const when = r.daysLeft === 0 ? "closes today" : `closes in ${r.daysLeft} day${r.daysLeft === 1 ? "" : "s"}`;
  return `${r.posting.closingDate} (${when})`;
}

/** "fit 0.80 x 70 = 56", with the share taken from RANK_WEIGHTS. */
function part(label: "fit" | "flags", value: number): string {
  const max = roundPoints(RANK_WEIGHTS[label] * 100);
  return `${label} ${value.toFixed(2)} x ${max} = ${roundPoints(value * max)}`;
}

export async function runRankPostings(deps: Deps, raw: z.input<typeof rankPostingsInput>): Promise<Outcome> {
  const input = rankPostingsInput.parse(raw);
  const { rules, source: rulesSource } = await deps.loadRules();

  let profile: Profile | null = null;
  let profileSource = "not loaded";
  let notice = "";
  try {
    ({ profile, source: profileSource } = await deps.loadProfile());
  } catch (err) {
    notice = `NOTICE: the profile could not be loaded, so fit is unknown for every posting and the order uses flags only. ${
      err instanceof Error ? err.message : String(err)
    }`;
  }

  const { ranked, skipped, closed } = rankPostings(input.postings, rules, profile, deps.today());
  const shown = ranked.slice(0, input.limit);
  const unknownFit = profile ? "fit unknown (no keywords)" : "fit unknown (no profile)";
  const score = (r: RankedPosting) => (r.fit === null ? `${r.score} (flags only)` : String(r.score));

  const lines = [`Ranked ${ranked.length} of ${input.postings.length} posting(s); ${skipped.length} skipped, ${closed.length} closed.`];
  if (notice) lines.push("", notice);

  if (shown.length > 0) {
    lines.push("", "| # | Posting | Verdict | Score | Closes |", "|---|---|---|---|---|");
    shown.forEach((r, i) =>
      lines.push(`| ${i + 1} | ${r.posting.id.replace(/\|/g, "/")} | ${r.verdict} | ${score(r)} | ${closes(r)} |`)
    );
    if (shown.length < ranked.length) lines.push("", `${ranked.length - shown.length} more ranked posting(s) not shown (limit ${input.limit}).`);
  }

  shown.forEach((r, i) => {
    lines.push(
      "",
      `${i + 1}. ${name(r.posting)}: ${r.verdict}, score ${score(r)}`,
      `   ${r.fit === null ? unknownFit : part("fit", r.fit)}; ${part("flags", r.flagScore)}`
    );
    if (r.gaps.length > 0) lines.push(`   Gaps (required, no evidence in the profile, never claim these): ${r.gaps.join(", ")}`);
    if (r.posting.softSkills?.length) lines.push(`   soft skills asked for: ${r.posting.softSkills.join(", ")}`);
    lines.push(`   Closing date: ${closes(r)}`);
    for (const severity of ["warn", "negotiate", "check"] as const) {
      for (const f of r.flags) if (f.severity === severity) lines.push(`   - ${severity} [${f.rule}] ${f.message}`);
    }
  });

  if (skipped.length > 0) {
    lines.push("", "Skipped (not ranked):");
    for (const s of skipped) {
      lines.push(`  - ${name(s.posting)}`, ...s.reasons.map((f) => `      [${f.rule}] ${f.message}`));
    }
  }
  if (closed.length > 0) {
    lines.push("", "Closed (not ranked):", ...closed.map((p) => `  - ${name(p)}: CLOSED, ${p.listing === "closed" ? `the page says "${p.listingNote ?? "closed"}"` : `closed on ${p.closingDate}`}`));
  }

  lines.push(
    "",
    `Order: OK before CAUTION, then score; within ${RANK_WEIGHTS.tiePoints} points the sooner closing date goes first. The deadline is not part of the score. Parts are rounded for display, so they can differ from the score by 1.`,
    `Rules: ${rulesSource}. Profile: ${profileSource}.`
  );
  return { ok: true, text: lines.join("\n") };
}

export function registerRankPostings(server: McpServer, deps: Deps): void {
  server.registerTool(
    "rank_postings",
    {
      description:
        "Read-only. Compare 1 to 300 job postings at once and return a ranked table that explains every score: the user's red-flag rules plus how well the master profile covers the skills asked for. Pass all postings in one call. Fill facts only from what each posting states: use unknown or leave a field out when it does not say, as for check_red_flags. Split skills into required and nice to have the way the posting does, using concrete skills, tools and methods only. Put things like problem solving, communication and teamwork in softSkills, which are shown but never scored. Keywords listed as gaps have no evidence in the profile: never treat one as a strength or claim it in a CV. This tool reads no web pages and writes nothing.",
      inputSchema: rankPostingsInput,
    },
    (input) => guard(() => runRankPostings(deps, input))
  );
}
