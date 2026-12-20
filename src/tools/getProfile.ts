import type { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod/v4";
import { allTags } from "../profile/parse.ts";
import { neverClaimLines, renderSection, renderWarnings, selectSections } from "../profile/render.ts";
import { guard, type Deps, type Outcome } from "./shared.ts";

export const getProfileInput = z.object({
  sections: z
    .array(z.string())
    .optional()
    .describe('Only these sections, matched loosely (for example ["experience", "projects"]). Omit for all sections'),
  tags: z
    .array(z.string())
    .optional()
    .describe("Only items and bullets carrying one of these tags (for example [\"python\", \"data\"]). Omit for everything"),
  includeContact: z
    .boolean()
    .default(false)
    .describe("Include the Contact section (name, email, phone). Leave false unless the document needs a header"),
});

export async function runGetProfile(deps: Deps, raw: z.input<typeof getProfileInput>): Promise<Outcome> {
  const input = getProfileInput.parse(raw);
  const { profile, source } = await deps.loadProfile();

  const selected = selectSections(profile, input);
  if (selected.length === 0) {
    const names = profile.sections.map((s) => s.name).join(", ");
    const hint = input.tags?.length
      ? `Nothing in the profile carries the tag(s) ${input.tags.join(", ")}. Tags in use: ${allTags(profile).join(", ") || "(none)"}.`
      : `No section matches ${(input.sections ?? []).join(", ")}. Sections: ${names}.`;
    return { ok: false, text: hint };
  }

  const lines = [
    `Master profile (source: ${source})`,
    "Use ONLY the facts below. Select and reword freely, but never add employers, dates, numbers, grades or skills that are not written here.",
    "The [id] at the end of a line is what build_cv takes as ref (items) or sources (bullets and list lines).",
    "",
    selected.map(renderSection).join("\n\n"),
  ];
  const never = neverClaimLines(profile);
  if (never.length > 0) lines.push("", "## Never claim", ...never.map((n) => `- ${n}`));
  const warnings = renderWarnings(profile.warnings);
  if (warnings.length > 0) lines.push("", ...warnings);
  return { ok: true, text: lines.join("\n") };
}

export function registerGetProfile(server: McpServer, deps: Deps): void {
  server.registerTool(
    "get_profile",
    {
      description:
        "Read-only. Return the user's master profile: the only facts a CV or cover letter may draw on. Optionally filter by section or tag. Contact details are left out unless includeContact is true. Always shows the 'Never claim' list.",
      inputSchema: getProfileInput,
    },
    (input) => guard(() => runGetProfile(deps, input))
  );
}
