import { createHash, randomBytes } from "node:crypto";
import { mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { replaceFile } from "../fsutil.ts";
import { noteForAnswer } from "../notes.ts";
import { parseProfile, type Profile } from "./parse.ts";

export interface LoadedProfile {
  profile: Profile;
  /** Path the profile was read from, shown in tool output. */
  source: string;
  /** Set when the profile could not be read and its last-good copy was used: the warning every answer shows. */
  cacheWarning?: string;
}

export function defaultProfilePath(env: NodeJS.ProcessEnv = process.env): string {
  return env.JOB_TRACKER_PROFILE?.trim() || join(homedir(), ".config", "job-tracker-mcp", "profile.md");
}

/**
 * Folder of last-good profile copies: beside the document store (in the temp folder), never in the repo or in the synced
 * folder that holds the profile. One file per profile path, so a test's profile never replaces the real one's copy.
 */
export const defaultProfileCacheDir = (): string => join(tmpdir(), "job-tracker-mcp-profile-cache");

interface CacheEntry {
  source: string;
  /** The profile file's modification time when it was copied. */
  mtime: string;
  text: string;
}

const cacheFile = (dir: string, path: string) =>
  join(dir, `${createHash("sha256").update(resolve(path).toLowerCase()).digest("hex").slice(0, 16)}.json`);

async function readCache(dir: string, path: string): Promise<CacheEntry | null> {
  try {
    const entry = JSON.parse(await readFile(cacheFile(dir, path), "utf8")) as CacheEntry;
    return resolve(entry.source).toLowerCase() === resolve(path).toLowerCase() && typeof entry.text === "string" ? entry : null;
  } catch {
    return null;
  }
}

/** Keep the copy current. A failure here never stops the tool: the profile itself was read. */
async function writeCache(dir: string, path: string, text: string): Promise<void> {
  try {
    const old = await readCache(dir, path);
    const mtime = (await stat(path)).mtime.toISOString();
    if (old?.text === text && old.mtime === mtime) return;
    await mkdir(dir, { recursive: true });
    const file = cacheFile(dir, path);
    const tmp = `${file}.${process.pid}-${randomBytes(4).toString("hex")}.tmp`;
    await writeFile(tmp, JSON.stringify({ source: path, mtime, text } satisfies CacheEntry));
    await replaceFile(tmp, file).catch(async (err) => {
      await rm(tmp, { force: true });
      throw err;
    });
  } catch (err) {
    console.error(`job-tracker: could not update the profile cache: ${(err as Error).message}`);
  }
}

/**
 * Load the private master profile. Called on every request, so edits apply without restarting the server.
 * Unlike the rules file there is no default: a profile with invented content would be worse than none.
 * When the file cannot be read (a sync drive offline) its last-good copy is used, with a warning in every answer; the
 * copy is only ever read back, never written over the profile. With no copy the error stands.
 */
export async function loadProfile(
  path: string = defaultProfilePath(),
  cacheDir: string | null = defaultProfileCacheDir()
): Promise<LoadedProfile> {
  let text: string;
  let cacheWarning: string | undefined;
  try {
    // Strip a UTF-8 byte-order mark: Windows PowerShell 5.1 adds one with Set-Content -Encoding utf8.
    text = (await readFile(path, "utf8")).replace(/^\uFEFF/, "");
  } catch (err) {
    const cached = cacheDir ? await readCache(cacheDir, path) : null;
    if (!cached) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") {
        throw new Error(
          `No profile file at ${path}. Copy profile.example.md there (or set JOB_TRACKER_PROFILE) and fill in your own facts.`
        );
      }
      throw new Error(`Could not read the profile file at ${path}: ${(err as Error).message}`);
    }
    text = cached.text;
    cacheWarning =
      `WARNING: profile read from cache of ${cached.mtime.slice(0, 16).replace("T", " ")} UTC: ${path} was not reachable ` +
      `(${(err as NodeJS.ErrnoException).code ?? (err as Error).message}). Edits made since then are not in it; reconnect the drive to use the file.`;
    noteForAnswer(cacheWarning);
  }
  const profile = parseProfile(text);
  if (profile.sections.length === 0) {
    throw new Error(`The profile file at ${path} has no "## Section" headings. See profile.example.md for the format.`);
  }
  if (cacheDir && !cacheWarning) await writeCache(cacheDir, path, text);
  return { profile, source: path, ...(cacheWarning ? { cacheWarning } : {}) };
}
