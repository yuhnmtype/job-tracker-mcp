import type { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod/v4";
import { parseTab } from "../tracker/parse.ts";
import { parseTriage, triage, TRIAGE_TYPES, type TriageRow } from "../tracker/triage.ts";
import { guard, type Deps, type Outcome } from "./shared.ts";

export const listTriageInput = z.object({
  query: z
    .string()
    .optional()
    .describe("Free text from the user, e.g. \"Bristol\". Keeps rows whose company, role, location or source contain all its words"),
  type: z.enum(TRIAGE_TYPES).default("any").describe("Kind of job, matched on the role title"),
});

const show = (v: string | null) => v ?? "?";
const line = (r: TriageRow) =>
  `  row ${r.sheetRow} | ${show(r.company)} | ${show(r.role)} | ${show(r.location)} | closes ${show(r.closingDate)} | ` +
  `JOB SEARCH: ${show(r.verdict)} (${show(r.evidence)}) | ${r.link ?? "no link (open the alert email)"}`;

/** Read-only: it takes only the read half of the port, so no write can be reached from here. */
export async function runListTriage(
  deps: Pick<Deps, "config"> & { port: Pick<Deps["port"], "getValues"> },
  raw: z.input<typeof listTriageInput>
): Promise<Outcome> {
  const input = listTriageInput.parse(raw);
  const tab = deps.config.triageTab;
  const rows = parseTriage(tab, await deps.port.getValues(tab));
  const apps = await Promise.all(
    (["full-time", "part-time"] as const).map(async (key) => {
      const name = deps.config.tabs[key];
      return parseTab(name, await deps.port.getValues(name)).apps.map((a) => ({ ...a, tab: name }));
    })
  );
  const { candidates, duplicates } = triage(rows, apps.flat(), input);
  const filter = input.query || input.type !== "any" ? ` matching ${JSON.stringify({ query: input.query, type: input.type })}` : "";
  const lines = [
    `${candidates.length} candidate(s) and ${duplicates.length} duplicate(s) among the "New" rows of ${tab}${filter}.`,
    "",
    "Candidates:",
    ...(candidates.length ? candidates.map(line) : ["  (none)"]),
  ];
  if (duplicates.length > 0) {
    lines.push("", "Duplicates (not candidates):", ...duplicates.map((d) => `  row ${d.row.sheetRow} | ${show(d.row.company)} | ${show(d.row.role)}: ${d.reason}`));
  }
  return { ok: true, text: lines.join("\n") };
}

export function registerListTriage(server: McpServer, deps: Deps): void {
  server.registerTool(
    "list_triage",
    {
      description:
        'Read-only. List the "New" rows of the Triage tab (jobs found by the daily alert task) with their sheet row, link and the verdict that task wrote. Rows that repeat a tracked application or an earlier Triage row are listed apart as duplicates, with the reason. Filter by free-text query and job type. Writes nothing.',
      inputSchema: listTriageInput,
    },
    (input) => guard(() => runListTriage(deps, input))
  );
}
