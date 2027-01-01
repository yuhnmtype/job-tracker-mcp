import type { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod/v4";
import { matchProfile, showKeyword } from "../profile/match.ts";
import { renderBullet, neverClaimLines, renderWarnings } from "../profile/render.ts";
import { guard, type Deps, type Outcome } from "./shared.ts";

export const matchProfileInput = z.object({
  keywords: z
    .array(z.string().min(1))
    .min(1)
    .max(60)
    .describe(
      'Skills, tools and requirements taken from the job posting, as written there (for example ["Python", "SQL", "Power BI", "stakeholder communication"]). Add common variants separately'
    ),
  maxItems: z.number().int().min(1).max(15).default(6).describe("How many best-matching items to return"),
  bulletsPerItem: z.number().int().min(1).max(8).default(3).describe("How many matching bullets to show per item"),
});

export async function runMatchProfile(deps: Deps, raw: z.input<typeof matchProfileInput>): Promise<Outcome> {
  const input = matchProfileInput.parse(raw);
  const { profile, source } = await deps.loadProfile();
  const r = matchProfile(profile, input.keywords, { maxItems: input.maxItems, bulletsPerItem: input.bulletsPerItem });

  const lines = [
    `Profile match for ${r.keywords.length} keyword(s) (source: ${source})`,
    `Evidence found for ${r.found.length} of ${r.keywords.length}.`,
    ...(r.items.some((i) => Object.keys(i.via).length > 0) || r.listed.some((l) => Object.keys(l.via).length > 0)
      ? ["\"via alias\": the profile names the product, not the vendor or practice the posting names. Name the product in a CV."]
      : []),
  ];

  if (r.gaps.length > 0) {
    lines.push(
      "",
      `No evidence in the profile for: ${r.gaps.join(", ")}`,
      "  -> Do not claim these. Leave them out, or mention them only if the user confirms they are true.",
    );
  }
  if (r.listedOnly.length > 0) {
    lines.push(
      "",
      `Only listed as a skill, with no project or job behind it: ${r.listedOnly.join(", ")}`,
      "  -> Mention briefly if at all; do not build a claim around them.",
    );
  }

  if (r.items.length === 0) {
    lines.push("", "No experience, education or project item matches these keywords.");
  } else {
    lines.push("", "Best-matching items:");
    r.items.forEach((m, i) => {
      const parts = [m.item.title, m.item.org, m.item.dates].filter(Boolean).join(" | ");
      lines.push(`${i + 1}. [${m.section}] ${parts}`, `   covers: ${m.covers.map((k) => showKeyword(k, m.via)).join(", ")} (${m.covers.length})`);
      if (m.headingOnly.length > 0) {
        lines.push(
          `   heading only (title, organisation, stack or item tags): ${m.headingOnly.map((k) => showKeyword(k, m.via)).join(", ")}`,
          "   -> True for the item as a whole, but no bullet says what was done with it. Do not attach it to a specific bullet."
        );
      }
      if (m.bullets.length === 0) lines.push("   (no bullet states any of these keywords)");
      for (const b of m.bullets) lines.push(`   ${renderBullet(b.bullet)}   <- ${b.matched.map((k) => showKeyword(k, b.via)).join(", ")}`);
    });
  }

  if (r.listed.length > 0) {
    lines.push("", "Matching lines in lists:");
    for (const l of r.listed) lines.push(`  - [${l.section}] ${l.text}   <- ${l.matched.map((k) => showKeyword(k, l.via)).join(", ")}`);
  }

  const never = neverClaimLines(profile);
  if (never.length > 0) lines.push("", "Never claim:", ...never.map((n) => `  - ${n}`));
  const warnings = renderWarnings(profile.warnings, 3);
  if (warnings.length > 0) lines.push("", ...warnings, "  (run get_profile to see all)");
  return { ok: true, text: lines.join("\n") };
}

export function registerMatchProfile(server: McpServer, deps: Deps): void {
  server.registerTool(
    "match_profile",
    {
      description:
        "Read-only. Rank the user's master-profile items against keywords from a job posting and list the keywords with NO evidence in the profile (gaps). Use it before tailoring a CV or cover letter: lead with the best-matching items and never claim a gap.",
      inputSchema: matchProfileInput,
    },
    (input) => guard(() => runMatchProfile(deps, input))
  );
}
