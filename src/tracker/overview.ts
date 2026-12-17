import type { SheetsPort } from "../sheets/port.ts";
import { parseTab, STATUSES, type OverviewEntry } from "./parse.ts";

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

/**
 * Keep the Overview block (Total / Action needed / Waiting / Interview / Offer / Rejected) in sync after a write.
 *
 * - A status that is in use but has no Overview row yet gets one inserted (e.g. the first Interview).
 *   Only rows INSIDE the Overview block are added; nothing else about the layout changes.
 * - Cells that already hold a formula are left alone, so this is safe if the sheet counts by itself.
 *
 * Returns human-readable notes about what changed.
 */
export async function syncOverview(port: SheetsPort, tab: string): Promise<string[]> {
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
  return notes;
}
