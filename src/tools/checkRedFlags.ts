import type { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod/v4";
import { loadDoc } from "../cv/store.ts";
import { evaluate, factsSchema, formatEvaluation } from "../redflags/engine.ts";
import { scanPosting } from "../redflags/postingText.ts";
import { guard, type Deps, type Outcome } from "./shared.ts";

export const checkRedFlagsInput = factsSchema.extend({
  postingId: z
    .string()
    .trim()
    .optional()
    .describe("The postingId save_posting returned. When given, the posting's own text is also checked for limits on AI use in applications and for content the CV must include"),
});

export async function runCheckRedFlags(deps: Deps, raw: z.input<typeof checkRedFlagsInput>): Promise<Outcome> {
  const { postingId, ...facts } = checkRedFlagsInput.parse(raw);
  let scan;
  if (postingId !== undefined) {
    const doc = await loadDoc(deps.docDir(), postingId);
    if (doc?.kind !== "posting") return { ok: false, text: `Unknown postingId "${postingId}". Use the id exactly as save_posting returned it.` };
    scan = scanPosting(doc.text);
  }
  const { rules, source } = await deps.loadRules();
  const evaluation = evaluate(facts, rules, deps.today(), scan);
  return { ok: true, text: formatEvaluation(facts, evaluation, source) };
}

export function registerCheckRedFlags(server: McpServer, deps: Deps): void {
  server.registerTool(
    "check_red_flags",
    {
      description:
        "Read-only. Check ONE job posting against the user's personal rules (visa, UK residency, driving licence, role type, part-time hours and hard blockers such as zero-hours, late shifts, certificates, commission-only, seniority and shift days, commute, pay versus the UK minimum wage, class clashes) and return SKIP, CAUTION or OK with reasons. Pass only facts the posting actually states: use unknown or leave a field out when it does not say. With a postingId it also reads the saved posting for limits on AI use in applications (CAUTION, never SKIP) and for content the CV must include. This tool reads no web pages.",
      inputSchema: checkRedFlagsInput,
    },
    (input) => guard(() => runCheckRedFlags(deps, input))
  );
}
