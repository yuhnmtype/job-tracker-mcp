import type { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod/v4";
import { isSkipped, normalise, parseTab, parseWatching, STATUSES, type AppRow, type ParsedTab } from "../tracker/parse.ts";
import type { Grid } from "../sheets/port.ts";
import { guard, tabSchema, type Deps, type Outcome } from "./shared.ts";

export const listApplicationsInput = z.object({
  tab: tabSchema.optional().describe("Which tab to list. Omit to list both"),
  section: z
    .enum(["applications", "watching", "both"])
    .default("both")
    .describe('"applications" (the tracked block), "watching" (Not applied yet / watching) or both'),
  status: z.enum(STATUSES).optional().describe("Only applications with this status"),
  company: z.string().optional().describe("Only rows whose company contains this text"),
  notes: z.enum(["short", "full", "none"]).default("short").describe("How much of each note to show (short = first 120 characters)"),
});

const SHORT = 120;

function noteText(note: string, mode: "short" | "full" | "none"): string {
  if (mode === "none" || !note) return "";
  const text = mode === "short" && note.length > SHORT ? `${note.slice(0, SHORT).trimEnd()}...` : note;
  return ` | ${text}`;
}

/**
 * Rows after the applications block (and before the watching section) that look like applications:
 * a company and a known status. The tools stop at the first blank row, so these are invisible to them.
 */
export function findStrayRows(parsed: ParsedTab, grid: Grid, stopRow: number): AppRow[] {
  const { columns } = parsed;
  const out: AppRow[] = [];
  const known = new Set(STATUSES.map((s) => s.toLowerCase()));
  for (let i = parsed.lastAppRow; i < Math.min(grid.length, stopRow - 1); i++) {
    const row = grid[i] ?? [];
    const get = (c: number) => (row[c] ?? "").trim();
    const company = get(columns.company);
    const status = get(columns.status);
    if (company && known.has(status.toLowerCase())) {
      out.push({ sheetRow: i + 1, company, role: get(columns.role), applied: get(columns.applied), status, notes: get(columns.notes), date: get(columns.date) });
    }
  }
  return out;
}

export async function runListApplications(deps: Deps, raw: z.input<typeof listApplicationsInput>): Promise<Outcome> {
  const input = listApplicationsInput.parse(raw);
  const tabs = input.tab ? [input.tab] : (["full-time", "part-time"] as const);
  const matchesCompany = (c: string) => !input.company || normalise(c).includes(normalise(input.company));
  const blocks: string[] = [];

  for (const key of tabs) {
    const tab = deps.config.tabs[key];
    const grid = await deps.port.getValues(tab);
    const parsed = parseTab(tab, grid);
    const watch = parseWatching(parsed, grid);
    const lines: string[] = [`## ${tab}`];

    if (input.section !== "watching") {
      const apps = parsed.apps.filter((a) => (!input.status || a.status === input.status) && matchesCompany(a.company));
      lines.push(`Applications (${apps.length} of ${parsed.apps.length}):`);
      for (const a of apps) {
        lines.push(
          `  row ${a.sheetRow} | ${a.company} | ${a.role} | applied ${a.applied || "?"} | ${a.status || "(no status)"}` +
            (a.date ? ` | date ${a.date}` : "") +
            noteText(a.notes, input.notes)
        );
      }
      if (apps.length === 0) lines.push("  (none)");

      const strays = findStrayRows(parsed, grid, watch?.titleRow ?? grid.length + 1).filter((a) => matchesCompany(a.company));
      if (strays.length > 0) {
        lines.push(
          `Outside the applications block (after a blank row), so the other tools do not see them (${strays.length}):`,
          ...strays.map((a) => `  row ${a.sheetRow} | ${a.company} | ${a.role} | ${a.status}`),
          "  -> To include them, move them up above the blank row that ends the block."
        );
      }
    }

    if (input.section !== "applications") {
      if (!watch) {
        lines.push("Watching: no \"Not applied yet / watching\" section in this tab.");
      } else {
        const rows = watch.rows.filter((w) => matchesCompany(w.company));
        lines.push(`Watching (${rows.length} of ${watch.rows.length}):`);
        for (const w of rows) {
          const flag = isSkipped(w) ? " [SKIP]" : "";
          lines.push(`  row ${w.sheetRow} | ${w.company} | ${w.role}${flag}${noteText(w.notes, input.notes)}`);
        }
        if (rows.length === 0) lines.push("  (none)");
        if (watch.notCompanies.length > 0) {
          lines.push(
            `Not read as companies (the first cell is a date), ${watch.notCompanies.length} row(s):`,
            ...watch.notCompanies.map((r) => `  row ${r.sheetRow} | ${r.text}`),
            "  -> If these are a separate list (e.g. events), put a blank row above them."
          );
        }
      }
    }
    blocks.push(lines.join("\n"));
  }

  return { ok: true, text: blocks.join("\n\n") };
}

export function registerListApplications(server: McpServer, deps: Deps): void {
  server.registerTool(
    "list_applications",
    {
      description:
        'Read-only. List tracked applications and/or the "Not applied yet / watching" section, with sheet row numbers, status, date and notes. Filter by tab, status or company. Also reports application-like rows that sit outside the applications block, which the other tools cannot see.',
      inputSchema: listApplicationsInput,
    },
    (input) => guard(() => runListApplications(deps, input))
  );
}
