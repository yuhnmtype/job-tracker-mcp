import type { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod/v4";
import { sanitizeCell } from "../sheets/port.ts";
import { formatSheetDate } from "../tracker/dates.ts";
import { syncOverview } from "../tracker/overview.ts";
import { buildRow, colLetter, isSkipped, normalise, parseTab, parseWatching, pickByCompany, STATUSES } from "../tracker/parse.ts";
import { describeRow, guard, tabSchema, type Deps, type Outcome, type RowFields } from "./shared.ts";

export const markAppliedInput = z.object({
  tab: tabSchema.default("full-time"),
  company: z.string().min(1).describe('Company in the "Not applied yet / watching" section. Partial names work'),
  roleContains: z.string().optional().describe("Only needed when the company appears more than once: a word from the role"),
  status: z.enum(STATUSES).default("Waiting").describe("Status of the new application row"),
  applied: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional()
    .describe("Date applied as YYYY-MM-DD. Defaults to today (Europe/London)"),
  notes: z
    .string()
    .optional()
    .describe('New note. The old watching note is kept in brackets after it. Without a note, the row says "Moved from watching on <date>." followed by the old note'),
  date: z.string().optional().describe('Deadline or next-step date as shown in the sheet, e.g. "12 Nov"'),
  force: z.boolean().default(false).describe('Move it even if the watching note starts with "SKIP"'),
  dryRun: z.boolean().default(false).describe("Preview the move without writing to the sheet"),
});

export async function runMarkApplied(deps: Deps, raw: z.input<typeof markAppliedInput>): Promise<Outcome> {
  const input = markAppliedInput.parse(raw);
  const tab = deps.config.tabs[input.tab];
  const grid = await deps.port.getValues(tab);
  const parsed = parseTab(tab, grid);
  const watch = parseWatching(parsed, grid);
  if (!watch) {
    return { ok: false, text: `No "Not applied yet / watching" section found below the applications in "${tab}".` };
  }

  const matches = pickByCompany(watch.rows, input.company, input.roleContains);
  if (matches.length === 0) {
    const names = watch.rows.map((w) => w.company).join(", ") || "(empty)";
    return { ok: false, text: `"${input.company}" is not in the watching list of "${tab}". Watching: ${names}.` };
  }
  if (matches.length > 1) {
    const list = matches.map((w) => `row ${w.sheetRow}: ${w.company} / ${w.role}`).join("; ");
    return { ok: false, text: `"${input.company}" matches ${matches.length} watching rows (${list}). Repeat with roleContains to pick one.` };
  }
  const watched = matches[0]!;

  const duplicate = parsed.apps.find(
    (a) => normalise(a.company) === normalise(watched.company) && normalise(a.role) === normalise(watched.role)
  );
  if (duplicate) {
    return {
      ok: false,
      text: `${duplicate.company} / ${duplicate.role} is already in the applications block (row ${duplicate.sheetRow}, ${duplicate.status}). Nothing moved.`,
    };
  }

  if (isSkipped(watched) && !input.force) {
    const reason = watched.notes || watched.status;
    return {
      ok: false,
      text: `${watched.company} is marked SKIP in your watching list: "${reason.replace(/[.\s]+$/, "")}". Not moved. Run again with force: true if you still want to apply.`,
    };
  }

  // Same company already applied to with a different role: allowed, but say so, because the
  // watching row may be a leftover (for example one marked "MOVED to the applications table").
  const otherRoles = parsed.apps.filter((a) => normalise(a.company) === normalise(watched.company));
  const otherNote = otherRoles.length
    ? ` Heads up: ${watched.company} already has ${otherRoles.length} application(s) here (${otherRoles
        .map((a) => `row ${a.sheetRow}: ${a.role}`)
        .join("; ")}). Check this is a different role, not a leftover watching row.`
    : "";

  const applied = formatSheetDate(input.applied ?? deps.today());
  // Keep the history readable: an old watching note such as "Not applied yet." would contradict the new status on its own.
  const notes = input.notes
    ? watched.notes
      ? `${input.notes} (Earlier note: ${watched.notes})`
      : input.notes
    : watched.notes
      ? `Moved from watching on ${applied}. Earlier note: ${watched.notes}`
      : `Moved from watching on ${applied}.`;
  const fields: RowFields = {
    company: sanitizeCell(watched.company),
    role: sanitizeCell(watched.role),
    applied,
    status: input.status,
    notes: sanitizeCell(notes),
    date: sanitizeCell(input.date ?? ""),
  };
  const row = buildRow(parsed.columns, fields);
  const newRow = parsed.lastAppRow + 1;
  const summary = `${watched.company} | ${watched.role} | ${applied} | ${input.status}`;

  if (input.dryRun) {
    return {
      ok: true,
      text:
        `[dry run] Would insert at row ${newRow} of "${tab}": ${summary}, then delete watching row ${watched.sheetRow + 1}.${otherNote}\n` +
        `Cells as they would be written:\n${describeRow(fields)}`,
    };
  }

  // Insert first, delete second: if the delete fails, the company is listed twice instead of lost.
  await deps.port.insertRowAfter(tab, parsed.lastAppRow);
  await deps.port.updateRange(tab, `${colLetter(0)}${newRow}`, [row]);
  await deps.port.deleteRow(tab, watched.sheetRow + 1); // +1: the insert above pushed it down one row
  const overview = await syncOverview(deps.port, tab);

  return {
    ok: true,
    text:
      `Moved ${watched.company} from watching to applications (row ${newRow} of "${tab}"): ${summary}.${otherNote}` +
      (overview.notes.length ? ` Overview: ${overview.notes.join(", ")}.` : "") +
      overview.warnings.map((w) => `\nWarning: ${w}`).join(""),
  };
}

export function registerMarkApplied(server: McpServer, deps: Deps): void {
  server.registerTool(
    "mark_applied",
    {
      description:
        'Move a company from the "Not applied yet / watching" section into the applications block, then delete the old watching row and refresh the Overview. The old note is kept after "Moved from watching on <date>." (or after your new note). Refuses rows whose watching note starts with "SKIP" unless force is true.',
      inputSchema: markAppliedInput,
    },
    (input) => guard(() => runMarkApplied(deps, input))
  );
}
