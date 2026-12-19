import type { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod/v4";
import { sanitizeCell } from "../sheets/port.ts";
import { syncOverview } from "../tracker/overview.ts";
import { colLetter, parseTab, pickByCompany, STATUSES } from "../tracker/parse.ts";
import { guard, tabSchema, type Deps, type Outcome } from "./shared.ts";

export const updateStatusInput = z.object({
  tab: tabSchema,
  company: z.string().min(1).describe('Company to update. Partial names work, e.g. "Renishaw"'),
  roleContains: z
    .string()
    .optional()
    .describe("Only needed when the company has several roles: a word from the role title"),
  status: z.enum(STATUSES).optional().describe("New status"),
  note: z.string().optional().describe('New text for "What happened / next step"'),
  noteMode: z.enum(["replace", "append"]).default("replace").describe("Replace the note or append to the existing one"),
  date: z
    .string()
    .nullable()
    .optional()
    .describe('Deadline/next-step date as shown in the sheet, e.g. "12 Nov". null clears it; omit to leave unchanged'),
  dryRun: z.boolean().default(false).describe("Preview the change without writing to the sheet"),
});

export async function runUpdateStatus(deps: Deps, raw: z.input<typeof updateStatusInput>): Promise<Outcome> {
  const input = updateStatusInput.parse(raw);
  if (input.status === undefined && input.note === undefined && input.date === undefined) {
    return { ok: false, text: "Nothing to update: give at least one of status, note or date." };
  }

  const tab = deps.config.tabs[input.tab];
  const parsed = parseTab(tab, await deps.port.getValues(tab));
  const matches = pickByCompany(parsed.apps, input.company, input.roleContains);

  if (matches.length === 0) {
    const names = parsed.apps.map((a) => a.company).join(", ");
    return { ok: false, text: `No application matches "${input.company}" in "${tab}". Companies there: ${names}.` };
  }
  if (matches.length > 1) {
    const list = matches.map((a) => `row ${a.sheetRow}: ${a.company} / ${a.role}`).join("; ");
    return { ok: false, text: `"${input.company}" matches ${matches.length} rows (${list}). Repeat with roleContains to pick one.` };
  }

  const app = matches[0]!;
  const changes: string[] = [];
  const writes: { col: number; value: string }[] = [];

  if (input.status !== undefined && input.status !== app.status) {
    changes.push(`status ${app.status || "(empty)"} -> ${input.status}`);
    writes.push({ col: parsed.columns.status, value: input.status });
  }
  let noteAfter = "";
  if (input.note !== undefined) {
    const next = input.noteMode === "append" && app.notes ? `${app.notes} ${input.note}` : input.note;
    noteAfter = sanitizeCell(next);
    changes.push(input.noteMode === "append" ? "note appended" : "note replaced");
    writes.push({ col: parsed.columns.notes, value: noteAfter });
  }
  if (input.date !== undefined) {
    const next = input.date ?? "";
    changes.push(input.date === null ? "date cleared" : `date ${app.date || "(empty)"} -> ${next}`);
    writes.push({ col: parsed.columns.date, value: sanitizeCell(next) });
  }

  const label = `${app.company} / ${app.role} (row ${app.sheetRow})`;
  if (changes.length === 0) return { ok: true, text: `No change needed for ${label}: already up to date.` };
  if (input.dryRun) {
    const after: string[] = [];
    if (input.note !== undefined) {
      after.push(`  Note before: ${app.notes ? `"${app.notes}"` : "(empty)"}`);
      after.push(`  Note after:  ${noteAfter ? `"${noteAfter}"` : "(empty)"}`);
    }
    return { ok: true, text: `[dry run] ${label}: ${changes.join("; ")}.` + (after.length ? `\n${after.join("\n")}` : "") };
  }

  for (const w of writes) {
    await deps.port.updateRange(tab, `${colLetter(w.col)}${app.sheetRow}`, [[w.value]]);
  }
  const overview = await syncOverview(deps.port, tab);
  return {
    ok: true,
    text:
      `Updated ${label}: ${changes.join("; ")}.` +
      (overview.notes.length ? ` Overview updated (${overview.notes.join(", ")}).` : "") +
      overview.warnings.map((w) => `\nWarning: ${w}`).join(""),
  };
}

export function registerUpdateStatus(server: McpServer, deps: Deps): void {
  server.registerTool(
    "update_status",
    {
      description:
        "Update the status, note and/or date of one existing application, found by company name. Fails (without writing) if the company matches zero or several rows. Refreshes the Overview counts.",
      inputSchema: updateStatusInput,
    },
    (input) => guard(() => runUpdateStatus(deps, input))
  );
}
