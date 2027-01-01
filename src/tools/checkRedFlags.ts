import type { McpServer } from "@modelcontextprotocol/server";
import type * as z from "zod/v4";
import { evaluate, factsSchema, formatEvaluation } from "../redflags/engine.ts";
import { guard, type Deps, type Outcome } from "./shared.ts";

export async function runCheckRedFlags(deps: Deps, raw: z.input<typeof factsSchema>): Promise<Outcome> {
  const facts = factsSchema.parse(raw);
  const { rules, source } = await deps.loadRules();
  const evaluation = evaluate(facts, rules, deps.today());
  return { ok: true, text: formatEvaluation(facts, evaluation, source) };
}

export function registerCheckRedFlags(server: McpServer, deps: Deps): void {
  server.registerTool(
    "check_red_flags",
    {
      description:
        "Read-only. Check ONE job posting against the user's personal rules (visa, UK residency, driving licence, role type, part-time hours and hard blockers such as zero-hours, late shifts, certificates, commission-only, seniority and shift days, commute, pay versus the UK minimum wage, class clashes) and return SKIP, CAUTION or OK with reasons. Pass only facts the posting actually states: use unknown or leave a field out when it does not say. This tool reads no web pages; it only applies rules to the facts given.",
      inputSchema: factsSchema,
    },
    (input) => guard(() => runCheckRedFlags(deps, input))
  );
}
