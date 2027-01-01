import type { Config } from "../config.ts";
import { GoogleSheetsPort } from "./googleSheets.ts";
import type { Grid, SheetsPort } from "./port.ts";
import { XlsxSheetsPort } from "./xlsxSheets.ts";

const README = "https://github.com/yuhnmtype/job-tracker-mcp#quick-start-no-accounts";

/** What to do when no tracker is set up. The tools that need none (CV, letter, screening, ranking) work either way. */
export const NO_TRACKER =
  "No tracker is set up, so this tool cannot run. For a local file run `node dist/cli.mjs init --data <path/to/tracker.xlsx>` " +
  `and register the server with JOB_TRACKER_DATA set to that path; for a Google Sheet set SHEET_ID. See ${README}.`;

/**
 * The store registry: one line per store name. A new store (a CSV folder, say) is one adapter class plus one line here.
 * A factory throws an Error whose message says what is missing; openStore turns that into a port that reports it.
 */
const STORES: Record<string, (config: Config) => SheetsPort> = {
  google: (c) => {
    if (!c.sheetId) throw new Error("JOB_TRACKER_STORE is google, but SHEET_ID is not set.");
    return new GoogleSheetsPort(c.sheetId);
  },
  xlsx: (c) => {
    if (!c.dataFile) throw new Error("JOB_TRACKER_STORE is xlsx, but JOB_TRACKER_DATA (the path of the tracker .xlsx) is not set.");
    return new XlsxSheetsPort(c.dataFile);
  },
};

export const STORE_NAMES = [...Object.keys(STORES), "none"];

/** A port that answers every call with the same message: how tracker tools report a missing or broken setup. */
export class UnavailablePort implements SheetsPort {
  constructor(readonly message: string) {}
  private fail(): Promise<never> {
    return Promise.reject(new Error(this.message));
  }
  getValues(): Promise<Grid> {
    return this.fail();
  }
  insertRowAfter(): Promise<void> {
    return this.fail();
  }
  deleteRow(): Promise<void> {
    return this.fail();
  }
  updateRange(): Promise<void> {
    return this.fail();
  }
}

/** The tracker port for this configuration. Never throws, so a bad setup cannot stop the server from starting. */
export function openStore(config: Config): SheetsPort {
  if (config.store === "none") return new UnavailablePort(NO_TRACKER);
  const make = STORES[config.store];
  if (!make) return new UnavailablePort(`JOB_TRACKER_STORE is "${config.store}"; use one of ${STORE_NAMES.join(", ")}. ${NO_TRACKER}`);
  try {
    return make(config);
  } catch (err) {
    return new UnavailablePort(`${(err as Error).message} ${NO_TRACKER}`);
  }
}
