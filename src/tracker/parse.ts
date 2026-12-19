import type { Grid } from "../sheets/port.ts";

/** Statuses used in the tracker (matches the Overview block). */
export const STATUSES = ["Action needed", "Waiting", "Interview", "Offer", "Rejected"] as const;
export type Status = (typeof STATUSES)[number];

export interface Columns {
  company: number;
  role: number;
  applied: number;
  status: number;
  notes: number;
  date: number;
}

export interface AppRow {
  /** 1-based row number in the sheet. */
  sheetRow: number;
  company: string;
  role: string;
  applied: string;
  status: string;
  notes: string;
  date: string;
}

export interface OverviewEntry {
  label: string;
  /** 1-based row number of the label. */
  row: number;
  value: string;
}

export interface ParsedTab {
  tab: string;
  /** 1-based row number of the header row. */
  headerRow: number;
  columns: Columns;
  apps: AppRow[];
  /** 1-based row of the last application row (equals headerRow when there are none). */
  lastAppRow: number;
  overview: OverviewEntry[];
}

const cell = (row: string[] | undefined, i: number): string => (row?.[i] ?? "").trim();

/** Zero-based column index -> A1 letters (0 -> A, 26 -> AA). */
export function colLetter(index: number): string {
  let n = index + 1;
  let out = "";
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

function findColumns(header: string[]): Columns | null {
  const find = (pred: (h: string) => boolean) => header.findIndex((h) => pred(h.trim().toLowerCase()));
  const columns: Columns = {
    company: find((h) => h === "company"),
    role: find((h) => h === "role"),
    applied: find((h) => h === "applied"),
    status: find((h) => h === "status"),
    notes: find((h) => h.startsWith("what happened")),
    date: find((h) => h === "date"),
  };
  return Object.values(columns).some((i) => i < 0) ? null : columns;
}

/**
 * Parse one tracker tab. Layout expected (as in Placement_Tracker_Compact):
 *   title rows, an "Overview" block of label/value pairs, a header row
 *   (Company, Role, Applied, Status, What happened..., Date), application rows
 *   until the first blank row, then free-form sections that are ignored.
 */
export function parseTab(tab: string, grid: Grid): ParsedTab {
  let headerIdx = -1;
  let columns: Columns | null = null;
  for (let i = 0; i < grid.length; i++) {
    const found = findColumns(grid[i] ?? []);
    if (found) {
      headerIdx = i;
      columns = found;
      break;
    }
  }
  if (headerIdx < 0 || !columns) {
    throw new Error(
      `Could not find the header row in tab "${tab}". Expected columns: Company, Role, Applied, Status, What happened / next step, Date.`
    );
  }

  const overview: OverviewEntry[] = [];
  const overviewIdx = grid.findIndex((r) => cell(r, 0).toLowerCase() === "overview");
  if (overviewIdx >= 0 && overviewIdx < headerIdx) {
    for (let i = overviewIdx + 1; i < headerIdx; i++) {
      const label = cell(grid[i], 0);
      if (!label) break;
      overview.push({ label, row: i + 1, value: cell(grid[i], 1) });
    }
  }

  const apps: AppRow[] = [];
  let lastAppRow = headerIdx + 1;
  for (let i = headerIdx + 1; i < grid.length; i++) {
    const row = grid[i];
    const company = cell(row, columns.company);
    if (!company) break;
    apps.push({
      sheetRow: i + 1,
      company,
      role: cell(row, columns.role),
      applied: cell(row, columns.applied),
      status: cell(row, columns.status),
      notes: cell(row, columns.notes),
      date: cell(row, columns.date),
    });
    lastAppRow = i + 1;
  }

  return { tab, headerRow: headerIdx + 1, columns, apps, lastAppRow, overview };
}

/** Lowercase and strip everything except letters and digits, for fuzzy company matching. */
export function normalise(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9]/g, "");
}

/** Build a full row (array) for a new application, honouring the real column order. */
export function buildRow(
  columns: Columns,
  values: { company: string; role: string; applied: string; status: string; notes: string; date: string }
): string[] {
  const width = Math.max(...Object.values(columns)) + 1;
  const row: string[] = Array.from({ length: width }, () => "");
  row[columns.company] = values.company;
  row[columns.role] = values.role;
  row[columns.applied] = values.applied;
  row[columns.status] = values.status;
  row[columns.notes] = values.notes;
  row[columns.date] = values.date;
  return row;
}

/** Pick rows by company: an exact (normalised) match wins, otherwise a partial one; optionally narrowed by role text. */
export function pickByCompany<T extends { company: string; role: string }>(
  rows: T[],
  company: string,
  roleContains?: string
): T[] {
  const wanted = normalise(company);
  const exact = rows.filter((r) => normalise(r.company) === wanted);
  let matches = exact.length ? exact : rows.filter((r) => normalise(r.company).includes(wanted));
  if (roleContains) {
    const needle = roleContains.toLowerCase();
    matches = matches.filter((r) => r.role.toLowerCase().includes(needle));
  }
  return matches;
}

export interface WatchRow {
  /** 1-based row number in the sheet. */
  sheetRow: number;
  company: string;
  role: string;
  /** Whatever is in the Status column; some tabs mark skipped roles there ("SKIP"). */
  status: string;
  notes: string;
}

export interface WatchSection {
  titleRow: number;
  rows: WatchRow[];
  /** Rows inside the section whose first cell is a date (e.g. an events list typed straight below), so not companies. */
  notCompanies: { sheetRow: number; text: string }[];
}

/** True when a watching row is marked as skipped, in its note or in its Status column. */
export function isSkipped(w: Pick<WatchRow, "notes" | "status">): boolean {
  return /^skip\b/i.test(w.notes) || /^skip\b/i.test(w.status);
}

const DATE_LIKE = /^\d{1,2}\s+(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\b/i;

/**
 * Find the "Not applied yet / watching" section below the applications block.
 * Returns null when the tab has no such section (e.g. the part-time tab).
 */
export function parseWatching(parsed: ParsedTab, grid: Grid): WatchSection | null {
  for (let i = parsed.lastAppRow; i < grid.length; i++) {
    const row = grid[i];
    const first = cell(row, 0);
    const onlyTitle = (row ?? []).slice(1).every((c) => !c.trim());
    if (!first || !onlyTitle || !/watching|not applied/i.test(first)) continue;

    const rows: WatchRow[] = [];
    const notCompanies: WatchSection["notCompanies"] = [];
    for (let j = i + 1; j < grid.length; j++) {
      const company = cell(grid[j], parsed.columns.company);
      if (!company) break;
      if (DATE_LIKE.test(company)) {
        const text = (grid[j] ?? []).map((c) => c.trim()).filter(Boolean).join(" | ");
        notCompanies.push({ sheetRow: j + 1, text });
        continue;
      }
      rows.push({
        sheetRow: j + 1,
        company,
        role: cell(grid[j], parsed.columns.role),
        status: cell(grid[j], parsed.columns.status),
        notes: cell(grid[j], parsed.columns.notes),
      });
    }
    return { titleRow: i + 1, rows, notCompanies };
  }
  return null;
}
