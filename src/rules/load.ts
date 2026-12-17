import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { defaultRules, rulesSchema, type Rules } from "./schema.ts";

export interface LoadedRules {
  rules: Rules;
  /** Where the rules came from, shown in tool output so the user knows what was applied. */
  source: string;
}

export function defaultRulesPath(env: NodeJS.ProcessEnv = process.env): string {
  return env.JOB_TRACKER_RULES?.trim() || join(homedir(), ".config", "job-tracker-mcp", "rules.json");
}

/**
 * Load the private rules file. Called on every check, so edits take effect without restarting the server.
 * A missing file is fine (built-in defaults); an unreadable or invalid file is an error with a clear message.
 */
export async function loadRules(path: string = defaultRulesPath()): Promise<LoadedRules> {
  let text: string;
  try {
    // Strip a UTF-8 byte-order mark: Windows PowerShell 5.1 adds one with Set-Content -Encoding utf8.
    text = (await readFile(path, "utf8")).replace(/^\uFEFF/, "");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") {
      return { rules: defaultRules(), source: `built-in defaults (no rules file at ${path})` };
    }
    throw new Error(`Could not read the rules file at ${path}: ${(err as Error).message}`);
  }

  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch (err) {
    throw new Error(`The rules file at ${path} is not valid JSON: ${(err as Error).message}`);
  }

  const parsed = rulesSchema.safeParse(json);
  if (!parsed.success) {
    const problems = parsed.error.issues.map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`).join("; ");
    throw new Error(`The rules file at ${path} is invalid: ${problems}`);
  }
  return { rules: parsed.data, source: path };
}
