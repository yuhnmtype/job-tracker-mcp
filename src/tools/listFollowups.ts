import type { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod/v4";
import { diffDays, parseSheetDate } from "../tracker/dates.ts";
import { parseTab, type AppRow } from "../tracker/parse.ts";
import { guard, type Deps, type Outcome } from "./shared.ts";

export const listFollowupsInput = z.object({
  tab: z.enum(["full-time", "part-time", "all"]).default("all").describe("Which tab to check"),
  minDaysWaiting: z.number().int().min(0).default(7).describe("Flag Waiting applications at least this many days old"),
  deadlineWithinDays: z
    .number()
    .int()
    .min(0)
    .default(7)
    .describe("Flag dates (deadlines, interviews, assessments) up to this many days ahead, plus recently overdue ones"),
});

const OVERDUE_LOOKBACK_DAYS = 14;

const snippet = (text: string, max = 110) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

interface DateItem {
  tab: string;
  app: AppRow;
  iso: string;
  daysUntil: number;
}
interface StaleItem {
  tab: string;
  app: AppRow;
  ageDays: number;
}

export async function runListFollowups(deps: Deps, raw: z.input<typeof listFollowupsInput>): Promise<Outcome> {
  const input = listFollowupsInput.parse(raw);
  const today = deps.today();
  const keys = input.tab === "all" ? (["full-time", "part-time"] as const) : ([input.tab] as const);

  const dated: DateItem[] = [];
  const stale: StaleItem[] = [];
  let undated = 0;

  for (const key of keys) {
    const tab = deps.config.tabs[key];
    const parsed = parseTab(tab, await deps.port.getValues(tab));
    for (const app of parsed.apps) {
      const status = app.status.toLowerCase();
      if (status === "rejected") continue;

      const iso = parseSheetDate(app.date, today);
      if (iso) {
        const daysUntil = diffDays(iso, today);
        if (daysUntil <= input.deadlineWithinDays && daysUntil >= -OVERDUE_LOOKBACK_DAYS) {
          dated.push({ tab, app, iso, daysUntil });
        }
      }

      if (status === "waiting") {
        const applied = parseSheetDate(app.applied, today);
        if (!applied) {
          undated++;
          continue;
        }
        const ageDays = diffDays(today, applied);
        if (ageDays >= input.minDaysWaiting) stale.push({ tab, app, ageDays });
      }
    }
  }

  dated.sort((a, b) => a.daysUntil - b.daysUntil);
  stale.sort((a, b) => b.ageDays - a.ageDays);

  const lines: string[] = [`Follow-up check for ${today} (Europe/London).`];

  lines.push("", `Dates coming up or overdue (${dated.length}):`);
  if (dated.length === 0) lines.push("  none");
  for (const d of dated) {
    const when =
      d.daysUntil < 0 ? `OVERDUE by ${-d.daysUntil}d` : d.daysUntil === 0 ? "TODAY" : `in ${d.daysUntil}d`;
    lines.push(`  - [${d.tab}] ${d.app.company} / ${d.app.role}: ${d.app.date} (${when}) [${d.app.status}] ${snippet(d.app.notes)}`);
  }

  lines.push("", `Waiting for at least ${input.minDaysWaiting} days (${stale.length}):`);
  if (stale.length === 0) lines.push("  none");
  for (const s of stale) {
    lines.push(`  - [${s.tab}] ${s.app.company} / ${s.app.role}: applied ${s.app.applied}, ${s.ageDays}d ago. ${snippet(s.app.notes)}`);
  }

  if (undated > 0) lines.push("", `${undated} Waiting row(s) have no readable Applied date and were skipped.`);
  return { ok: true, text: lines.join("\n") };
}

export function registerListFollowups(server: McpServer, deps: Deps): void {
  server.registerTool(
    "list_followups",
    {
      description:
        "Read-only. List applications that need attention: dates coming up or recently overdue, and Waiting applications with no news for N days. Rejected rows are ignored.",
      inputSchema: listFollowupsInput,
    },
    (input) => guard(() => runListFollowups(deps, input))
  );
}
