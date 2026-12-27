import { stem } from "../profile/match.ts";
import type { Grid } from "../sheets/port.ts";
import type { AppRow } from "./parse.ts";

/** Headers the Triage tab must have in row 1, matched by name (case and any "(...)" part ignored), in any order. */
export const TRIAGE_HEADERS = {
  dateFound: "date found",
  company: "company",
  role: "role",
  location: "location",
  source: "source",
  link: "link",
  verdict: "verdict",
  evidence: "evidence",
  closingDate: "closing date",
  status: "status",
} as const;

type Field = keyof typeof TRIAGE_HEADERS;
export type TriageRow = { sheetRow: number } & Record<Field, string | null>;

export const TRIAGE_TYPES = ["part-time", "placement", "internship", "graduate", "any"] as const;
export type TriageType = (typeof TRIAGE_TYPES)[number];

const TYPE_PATTERNS: Record<Exclude<TriageType, "any">, RegExp> = {
  "part-time": /part[\s-]?time/i,
  placement: /placement|industrial|sandwich|year in industry/i,
  internship: /\bintern/i,
  graduate: /graduate|\bgrad\b/i,
};

const headerName = (h: string) => h.replace(/\(.*?\)/g, "").trim().toLowerCase();

/** Every row of the tab, fields trimmed and empty cells null. Throws if a header is missing. */
export function parseTriage(tab: string, grid: Grid): TriageRow[] {
  const header = (grid[0] ?? []).map(headerName);
  const missing = Object.values(TRIAGE_HEADERS).filter((h) => !header.includes(h));
  if (missing.length > 0) {
    throw new Error(`Tab "${tab}": row 1 has no header for ${missing.map((m) => `"${m}"`).join(", ")}. Found: ${grid[0]?.join(" | ") || "(empty)"}`);
  }
  const col = Object.fromEntries(Object.entries(TRIAGE_HEADERS).map(([k, h]) => [k, header.indexOf(h)])) as Record<Field, number>;
  return grid.slice(1).flatMap((cells, i) => {
    const row = { sheetRow: i + 2 } as TriageRow;
    for (const f of Object.keys(col) as Field[]) row[f] = (cells[col[f]] ?? "").trim() || null;
    // The alert task sometimes writes a site name ("uk.indeed.com (alert ...)") where no URL was given.
    if (row.link && !/^https?:\/\//i.test(row.link)) row.link = null;
    return row.company || row.role ? [row] : [];
  });
}

/** Company name for comparison: lower case, legal and group words dropped, then letters and digits only. */
export function normCompany(name: string): string {
  return name
    .toLowerCase()
    .replace(/\b(ltd|limited|plc|uk|group)\b\.?/g, " ")
    .replace(/[^a-z0-9]/g, "");
}

const STOP = new Set(["and", "the", "of", "for", "in", "at", "to", "a", "an", "with", "on"]);
/** Words that say what kind of job it is, not which job: "Campus Quant Researcher Internship" and "Campus Crypto Researcher Internship" differ. */
const GENERIC = new Set([
  "intern", "placement", "industrial", "industry", "year", "campus", "graduate", "scheme", "programme", "program", "start", "mid",
  "month", "temporary", "part", "full", "time", "fixed", "term", "hours", "hrs", "permanent", "position",
].map(stem));

/** Significant words of a role title: stems of letter words, stop words and numbers dropped ("internship" counts as "intern"). */
export function roleWords(role: string, dropGeneric = true): Set<string> {
  // A bracket about hours or the alert ("(part-time or job-share)", "(alert 'part time in BS1')") says nothing about the job.
  const core = role.replace(/\([^)]*\b(part[\s-]?time|job[\s-]?share|full[\s-]?time|alert)\b[^)]*\)/gi, " ");
  const words = (core.toLowerCase().match(/[a-z]+/g) ?? []).filter((w) => !STOP.has(w));
  const stems = words.map((w) => (/^intern(s|ship|ships)?$/.test(w) ? "intern" : stem(w)));
  return new Set(dropGeneric ? stems.filter((w) => !GENERIC.has(w)) : stems);
}

/** Shared significant words divided by the larger set, 0..1. Generic words count only when a title has nothing else. */
export function roleSimilarity(a: string, b: string): number {
  let x = roleWords(a);
  let y = roleWords(b);
  if (x.size === 0 || y.size === 0) [x, y] = [roleWords(a, false), roleWords(b, false)];
  const shared = [...x].filter((w) => y.has(w)).length;
  return shared === 0 ? 0 : shared / Math.max(x.size, y.size);
}

export const ROLE_MATCH = 0.6;

type Job = { company: string | null; role: string | null };
const sameCompany = (a: Job, b: Job) => !!a.company && !!b.company && normCompany(a.company) === normCompany(b.company);
const sameJob = (a: Job, b: Job) => sameCompany(a, b) && roleSimilarity(a.role ?? "", b.role ?? "") >= ROLE_MATCH;
// Alert emails sometimes give one search-page link for several jobs, so a shared link counts only for the same company.
const sameLink = (a: TriageRow, b: TriageRow) => !!a.link && a.link === b.link && sameCompany(a, b);

export interface TriageFilter {
  query?: string;
  type?: TriageType;
}

/** All words of query in company, role, location or source, and the type pattern in the role. */
export function matchesFilter(row: TriageRow, filter: TriageFilter): boolean {
  const hay = [row.company, row.role, row.location, row.source].join(" ").toLowerCase();
  const words = (filter.query ?? "").toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.every((w) => hay.includes(w))) return false;
  return !filter.type || filter.type === "any" || TYPE_PATTERNS[filter.type].test(row.role ?? "");
}

export interface Duplicate {
  row: TriageRow;
  reason: string;
}

export interface TriageResult {
  candidates: TriageRow[];
  duplicates: Duplicate[];
}

/**
 * Status "New" rows that pass the filter, split into candidates and duplicates. A duplicate matches an application
 * (same company and role) or an earlier Triage row of any status (same link and company, or same company and role).
 */
export function triage(rows: TriageRow[], apps: (AppRow & { tab: string })[], filter: TriageFilter): TriageResult {
  const out: TriageResult = { candidates: [], duplicates: [] };
  rows.forEach((row, i) => {
    if (row.status?.toLowerCase() !== "new" || !matchesFilter(row, filter)) return;
    const app = apps.find((a) => sameJob(row, a));
    if (app) {
      out.duplicates.push({ row, reason: `already in ${app.tab} row ${app.sheetRow}: ${app.company} / ${app.role} (${app.status || "no status"})` });
      return;
    }
    const earlier = rows.slice(0, i).find((e) => sameLink(row, e) || sameJob(row, e));
    if (earlier) {
      const how = sameLink(row, earlier) ? "same link as" : "same company and role as";
      out.duplicates.push({ row, reason: `${how} Triage row ${earlier.sheetRow}: ${earlier.company} / ${earlier.role}` });
      return;
    }
    out.candidates.push(row);
  });
  return out;
}
