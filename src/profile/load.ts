import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { parseProfile, type Profile } from "./parse.ts";

export interface LoadedProfile {
  profile: Profile;
  /** Path the profile was read from, shown in tool output. */
  source: string;
}

export function defaultProfilePath(env: NodeJS.ProcessEnv = process.env): string {
  return env.JOB_TRACKER_PROFILE?.trim() || join(homedir(), ".config", "job-tracker-mcp", "profile.md");
}

/**
 * Load the private master profile. Called on every request, so edits apply without restarting the server.
 * Unlike the rules file there is no default: a profile with invented content would be worse than none.
 */
export async function loadProfile(path: string = defaultProfilePath()): Promise<LoadedProfile> {
  let text: string;
  try {
    // Strip a UTF-8 byte-order mark: Windows PowerShell 5.1 adds one with Set-Content -Encoding utf8.
    text = (await readFile(path, "utf8")).replace(/^\uFEFF/, "");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") {
      throw new Error(
        `No profile file at ${path}. Copy profile.example.md there (or set JOB_TRACKER_PROFILE) and fill in your own facts.`
      );
    }
    throw new Error(`Could not read the profile file at ${path}: ${(err as Error).message}`);
  }
  const profile = parseProfile(text);
  if (profile.sections.length === 0) {
    throw new Error(`The profile file at ${path} has no "## Section" headings. See profile.example.md for the format.`);
  }
  return { profile, source: path };
}
