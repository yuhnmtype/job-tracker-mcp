import type { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod/v4";
import { sanitizeCell } from "../sheets/port.ts";
import { formatSheetDate } from "../tracker/dates.ts";
import { syncOverview } from "../tracker/overview.ts";
import { buildRow, colLetter, normalise, parseTab, parseWatching, STATUSES } from "../tracker/parse.ts";
import { describeRow, guard, tabSchema, type Deps, type Outcome, type RowFields } from "./shared.ts";

export const addApplicationInput = z.object({
  tab: tabSchema,
  company: z.string().min(1).describe("Company name as it should appear in the sheet"),
  role: z.string().min(1).describe("Role title, optionally with location or ref number"),
  status: z.enum(STATUSES).default("Waiting").describe("Initial status"),
  applied: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional()
    .describe("Date applied as YYYY-MM-DD. Defaults to today (Europe/London)"),
  notes: z.string().optional().describe('Text for "What happened / next step"'),
  date: z.string().optional().describe('Deadline or next-step date as shown in the sheet, e.g. "12 Nov"'),
  dryRun: z.boolean().default(false).describe("Preview the new row without writing to the sheet"),
});

export async function runAddApplication(deps: Deps, raw: z.input<typeof addApplicationInput>): Promise<Outcome> {
  const input = addApplicationInput.parse(raw);
  const tab = deps.config.tabs[input.tab];
  const grid = await deps.port.getValues(tab);
  const parsed = parseTab(tab, grid);
  const watching = parseWatching(parsed, grid)?.rows.find((w) => normalise(w.company) === normalise(input.company));

  const sameCompany = parsed.apps.filter((a) => normalise(a.company) === normalise(input.company));
  const duplicate = sameCompany.find((a) => normalise(a.role) === normalise(input.role));
  if (duplicate) {
    return {
      ok: false,
      text:
        `Already tracked: ${duplicate.company} / ${duplicate.role} (row ${duplicate.sheetRow}, status ${duplicate.status}). ` +
        `Use update_status to change it instead of adding a duplicate.`,
    };
  }

  const applied = formatSheetDate(input.applied ?? deps.today());
  const fields: RowFields = {
    company: sanitizeCell(input.company),
    role: sanitizeCell(input.role),
    applied,
    status: input.status,
    notes: sanitizeCell(input.notes ?? ""),
    date: sanitizeCell(input.date ?? ""),
  };
  const row = buildRow(parsed.columns, fields);
  const newRow = parsed.lastAppRow + 1;
  const warning =
    (sameCompany.length
      ? ` Note: ${input.company} already has ${sameCompany.length} other role(s) in this tab (${sameCompany
          .map((a) => a.role)
          .join("; ")}).`
      : "") +
    (watching
      ? ` Heads up: ${watching.company} is also in the watching list (row ${watching.sheetRow}); mark_applied would move it instead of leaving a duplicate there.`
      : "");

  if (input.dryRun) {
    return {
      ok: true,
      text: `[dry run] Would insert at row ${newRow} of "${tab}": ${input.company} | ${input.role} | ${applied} | ${input.status}.${warning}\nCells as they would be written:\n${describeRow(fields)}`,
    };
  }

  await deps.port.insertRowAfter(tab, parsed.lastAppRow);
  await deps.port.updateRange(tab, `${colLetter(0)}${newRow}`, [row]);
  const overview = await syncOverview(deps.port, tab);

  return {
    ok: true,
    text:
      `Added row ${newRow} in "${tab}": ${input.company} | ${input.role} | ${applied} | ${input.status}.` +
      (overview.notes.length ? ` Overview updated (${overview.notes.join(", ")}).` : "") +
      warning +
      overview.warnings.map((w) => `\nWarning: ${w}`).join(""),
  };
}

export function registerAddApplication(server: McpServer, deps: Deps): void {
  server.registerTool(
    "add_application",
    {
      description:
        "Add a new job application row at the end of the applications block of a tracker tab, then refresh the Overview counts. Refuses exact duplicates (same company and role).",
      inputSchema: addApplicationInput,
    },
    (input) => guard(() => runAddApplication(deps, input))
  );
}
