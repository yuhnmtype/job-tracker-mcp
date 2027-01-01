export interface Config {
  /**
   * Where the tracker lives: a name in the store registry (src/sheets/stores.ts), e.g. "xlsx", "google" or "none".
   * Kept as given, so an unknown name is reported when a tracker tool runs, not as a crash at startup.
   */
  store: string;
  /** Google store: the spreadsheet id. */
  sheetId?: string;
  /** xlsx store: absolute path of the tracker workbook. */
  dataFile?: string;
  tabs: {
    "full-time": string;
    "part-time": string;
  };
  /** Read-only inbox of jobs found by the daily alert task. */
  triageTab: string;
}

/**
 * Read the configuration from the environment. Never throws: the CV, letter and screening tools need no tracker, so the
 * server must start without one. JOB_TRACKER_STORE picks the store; unset, it is google when SHEET_ID is set, else xlsx
 * when JOB_TRACKER_DATA is set, else none.
 */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const sheetId = env.SHEET_ID?.trim() || undefined;
  const dataFile = env.JOB_TRACKER_DATA?.trim() || undefined;
  const store = env.JOB_TRACKER_STORE?.trim().toLowerCase() || (sheetId ? "google" : dataFile ? "xlsx" : "none");
  return {
    store,
    sheetId,
    dataFile,
    tabs: {
      "full-time": env.TAB_FULLTIME?.trim() || "Full-time placement",
      "part-time": env.TAB_PARTTIME?.trim() || "Part-time",
    },
    triageTab: env.TAB_TRIAGE?.trim() || "Triage",
  };
}
