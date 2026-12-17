const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const MONTH_LABELS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** Today's date (YYYY-MM-DD) in Europe/London. */
export function todayLondon(now: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/London",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
}

function isValidYmd(y: number, m: number, d: number): boolean {
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

function toDayNumber(iso: string): number {
  const [y, m, d] = iso.split("-").map(Number) as [number, number, number];
  return Math.round(Date.UTC(y, m - 1, d) / 86_400_000);
}

/** a - b in whole days (both YYYY-MM-DD). */
export function diffDays(a: string, b: string): number {
  return toDayNumber(a) - toDayNumber(b);
}

/**
 * Parse a sheet date such as "29 Oct", "05 Nov 2026" or "2026-11-09" into YYYY-MM-DD.
 * When the year is missing, pick the year that lands closest to `today`.
 * Returns null when the text is not a date.
 */
export function parseSheetDate(text: string, today: string): string | null {
  const t = text.trim();
  if (!t) return null;

  const iso = /^(\d{4})-(\d{2})-(\d{2})/.exec(t);
  if (iso) {
    const [y, m, d] = [Number(iso[1]), Number(iso[2]), Number(iso[3])];
    return isValidYmd(y, m, d) ? `${iso[1]}-${iso[2]}-${iso[3]}` : null;
  }

  const m = /^(\d{1,2})\s+([A-Za-z]{3})[A-Za-z]*\.?(?:\s+(\d{4}))?/.exec(t);
  if (!m) return null;
  const day = Number(m[1]);
  const month = MONTHS.indexOf(m[2]!.toLowerCase()) + 1;
  if (month === 0) return null;

  const fmt = (y: number) => `${y}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
  if (m[3]) {
    const y = Number(m[3]);
    return isValidYmd(y, month, day) ? fmt(y) : null;
  }

  const thisYear = Number(today.slice(0, 4));
  let best: string | null = null;
  let bestGap = Infinity;
  for (const y of [thisYear - 1, thisYear, thisYear + 1]) {
    if (!isValidYmd(y, month, day)) continue;
    const gap = Math.abs(diffDays(fmt(y), today));
    if (gap < bestGap) {
      best = fmt(y);
      bestGap = gap;
    }
  }
  return best;
}

/** Format YYYY-MM-DD the way the tracker shows dates, e.g. "09 Nov". */
export function formatSheetDate(iso: string): string {
  const [, m, d] = iso.split("-").map(Number) as [number, number, number];
  return `${String(d).padStart(2, "0")} ${MONTH_LABELS[m - 1]}`;
}
