import { quoteTab, type SheetsPort } from "../sheets/port.ts";
import { parseTab, STATUSES, type OverviewEntry, type ParsedTab } from "./parse.ts";

/** Display order of Overview rows: Total first, then statuses in pipeline order. */
const ORDER: readonly string[] = ["Total", ...STATUSES];

/** Row after which a missing label should be inserted: the nearest earlier label in ORDER, else the block's end. */
function insertionAnchor(overview: OverviewEntry[], label: string): OverviewEntry {
  for (let k = ORDER.indexOf(label) - 1; k >= 0; k--) {
    const found = overview.find((o) => o.label.toLowerCase() === ORDER[k]!.toLowerCase());
    if (found) return found;
  }
  return overview[overview.length - 1]!;
}

/** An A1 range with a last row, e.g. A11:A41 or 'My tab'!$A$11:$A$41. Open ranges (A11:A) always have room. */
const ROW_RANGE = /(?:('(?:[^']|'')+'|\w+)!)?\$?[A-Z]{1,3}\$?\d+:\$?[A-Z]{1,3}\$?(\d+)/gi;

/**
 * Overview formulas whose range stops inside the applications block, so the last row(s) are not counted.
 * Sheets does not widen a range when a row is inserted right below its end.
 */
function shortRanges(parsed: ParsedTab): string[] {
  const warnings: string[] = [];
  for (const { row, value } of parsed.overview) {
    if (!value.startsWith("=")) continue;
    const ends = [...value.matchAll(ROW_RANGE)]
      .filter(([, sheet]) => !sheet || sheet === parsed.tab || sheet === quoteTab(parsed.tab))
      .map((m) => Number(m[2]))
      // A range that ends above the header is about the Overview itself, e.g. =SUM(B6:B8).
      .filter((end) => end >= parsed.headerRow && end < parsed.lastAppRow);
    if (ends.length === 0) continue;
    warnings.push(
      `Overview cell B${row} (${value}) stops at row ${Math.min(...ends)}, but the applications now run to row ${parsed.lastAppRow}, so its count may be wrong. Widen the range in the sheet, ideally to a few rows below the last application.`
    );
  }
  return warnings;
}

/**
 * Keep the Overview block (Total / Action needed / Waiting / Interview / Offer / Rejected) in sync after a write.
 *
 * - A status that is in use but has no Overview row yet gets one inserted (e.g. the first Interview).
 *   Only rows INSIDE the Overview block are added; nothing else about the layout changes.
 * - Cells that already hold a formula are left alone, so this is safe if the sheet counts by itself.
 *   If such a formula does not reach the last application row, a warning says so.
 *
 * Returns human-readable notes about what changed, and warnings for the user.
 */
export async function syncOverview(port: SheetsPort, tab: string): Promise<{ notes: string[]; warnings: string[] }> {
  const notes: string[] = [];

  // Step 1: add Overview rows for statuses that are in use but missing (re-read after each insert: rows shift).
  for (let pass = 0; pass < STATUSES.length; pass++) {
    const parsed = parseTab(tab, await port.getValues(tab, { formulas: true }));
    if (parsed.overview.length === 0) break;
    const have = new Set(parsed.overview.map((o) => o.label.toLowerCase()));
    const missing = STATUSES.find(
      (s) => !have.has(s.toLowerCase()) && parsed.apps.some((a) => a.status.toLowerCase() === s.toLowerCase())
    );
    if (!missing) break;
    const anchor = insertionAnchor(parsed.overview, missing);
    await port.insertRowAfter(tab, anchor.row);
    await port.updateRange(tab, `A${anchor.row + 1}`, [[missing, "0"]]);
    notes.push(`added Overview row "${missing}"`);
  }

  // Step 2: refresh the counts.
  const parsed = parseTab(tab, await port.getValues(tab, { formulas: true }));
  const counts = new Map<string, number>([["total", parsed.apps.length]]);
  for (const s of STATUSES) {
    counts.set(s.toLowerCase(), parsed.apps.filter((a) => a.status.toLowerCase() === s.toLowerCase()).length);
  }
  for (const entry of parsed.overview) {
    const wanted = counts.get(entry.label.toLowerCase());
    if (wanted === undefined) continue;
    if (entry.value.startsWith("=")) continue; // the sheet computes it itself
    if (entry.value === String(wanted)) continue;
    await port.updateRange(tab, `B${entry.row}`, [[String(wanted)]]);
    notes.push(`${entry.label}: ${entry.value || "(empty)"} -> ${wanted}`);
  }
  return { notes, warnings: shortRanges(parsed) };
}
