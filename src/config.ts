export interface Config {
  sheetId: string;
  tabs: {
    "full-time": string;
    "part-time": string;
  };
  /** Read-only inbox of jobs found by the daily alert task. */
  triageTab: string;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const sheetId = env.SHEET_ID?.trim();
  if (!sheetId) {
    throw new Error(
      "SHEET_ID is not set. Copy .env.example, set SHEET_ID and register the server with the env var (see README)."
    );
  }
  return {
    sheetId,
    tabs: {
      "full-time": env.TAB_FULLTIME?.trim() || "Full-time placement",
      "part-time": env.TAB_PARTTIME?.trim() || "Part-time",
    },
    triageTab: env.TAB_TRIAGE?.trim() || "Triage",
  };
}
