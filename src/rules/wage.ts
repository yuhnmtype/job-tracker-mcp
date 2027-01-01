import type { Rules } from "./schema.ts";

type AgeBand = Rules["ageBand"];

/**
 * UK National Living Wage / National Minimum Wage, GBP per hour.
 * Source: https://www.gov.uk/national-minimum-wage-rates (checked 2026-11-09).
 * The rates change every 1 April: re-check this table each spring.
 */
const RATE_TABLE: { from: string; rates: Record<AgeBand, number> }[] = [
  { from: "2027-04-01", rates: { "21+": 13.21, "18-20": 11.27, "under-18": 8.31 } },
  { from: "2026-04-01", rates: { "21+": 12.71, "18-20": 10.85, "under-18": 8.0 } },
];

export interface WageFloor {
  rate: number;
  /** Human-readable origin of the figure, used in messages. */
  label: string;
}

/** Legal minimum hourly rate for an age band on a given date (YYYY-MM-DD). */
export function wageFloor(ageBand: AgeBand, onDate: string): WageFloor {
  const row = RATE_TABLE.find((r) => onDate >= r.from) ?? RATE_TABLE[RATE_TABLE.length - 1]!;
  return { rate: row.rates[ageBand], label: `UK minimum wage for ${ageBand} from ${row.from}` };
}

/**
 * The pay floor on a date: the legal minimum for the band that applies then (21+ from turns21On, if set),
 * raised to the personal minimum when that is higher. The personal minimum never lowers the legal one.
 */
export function payFloor(rules: Rules, onDate: string): WageFloor {
  const band = rules.turns21On !== undefined && onDate >= rules.turns21On ? "21+" : rules.ageBand;
  const legal = wageFloor(band, onDate);
  if (rules.minHourlyWageGbp !== undefined && rules.minHourlyWageGbp > legal.rate) {
    return { rate: rules.minHourlyWageGbp, label: `your personal minimum; legal £${legal.rate.toFixed(2)}, ${legal.label}` };
  }
  return legal;
}
