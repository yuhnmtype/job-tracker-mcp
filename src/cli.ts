import { readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { defaultDocDir } from "./cv/store.ts";
import { loadProfile } from "./profile/load.ts";
import { runBuildCv } from "./tools/buildCv.ts";
import { runBuildLetter } from "./tools/buildLetter.ts";
import type { BuildDeps, Outcome } from "./tools/shared.ts";
import { loadConfig } from "./config.ts";
import { todayLondon } from "./tracker/dates.ts";
import { createTracker } from "./tracker/template.ts";
import { VERSION } from "./version.ts";

export const USAGE = `job-tracker CLI v${VERSION}
Usage: node dist/cli.mjs init --data <path/to/tracker.xlsx>
       node dist/cli.mjs build-cv|build-letter --profile <profile.md> --doc <document.json> [--out <dir>] [--dry-run]
         [--keywords "Python,SQL"] [--max-pages 1|2]
init creates a new tracker workbook (it never overwrites one) and prints the line that registers the server with it.
--doc is the document as get_document stores it (a CV; or {letter, employerFacts}), or a whole build_cv / build_letter input.
build-cv and build-letter: the same checks and renderers as the MCP tools. No Sheet, no Google credentials.`;

/** The repository folder: this file is src/cli.ts, or dist/cli.mjs once bundled. */
const repoRoot = () => resolve(dirname(fileURLToPath(import.meta.url)), "..");
const quote = (p: string) => (/[\s"]/.test(p) ? `"${p.replace(/"/g, '\\"')}"` : p);

/** The `claude mcp add` line for a local tracker: no Google values. */
export const registerLine = (data: string, root = repoRoot()) =>
  [
    "claude mcp add job-tracker --scope user",
    `--env JOB_TRACKER_DATA=${quote(data)}`,
    "--env JOB_TRACKER_PROFILE=<path/to/profile.md> --env JOB_TRACKER_RULES=<path/to/rules.json>",
    `-- npx tsx ${quote(resolve(root, "src", "index.ts"))}`,
  ].join(" ");

export interface Io {
  out: (text: string) => void;
  err: (text: string) => void;
}

/** Exit codes: 0 built or valid, 1 refused or failed, 2 bad arguments or unreadable files. */
export async function runCli(argv: string[], io: Io, today: () => string = todayLondon): Promise<number> {
  const usage = (message: string) => (io.err(`${message}\n\n${USAGE}`), 2);
  const parse = () =>
    parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        data: { type: "string" },
        profile: { type: "string" },
        doc: { type: "string" },
        out: { type: "string" },
        "dry-run": { type: "boolean" },
        keywords: { type: "string" },
        "max-pages": { type: "string" },
        help: { type: "boolean" },
      },
    });
  let args: ReturnType<typeof parse>;
  try {
    args = parse();
  } catch (err) {
    return usage((err as Error).message);
  }
  const { values: v, positionals } = args;
  if (v.help) return (io.out(USAGE), 0);
  const [command, ...extra] = positionals;
  if (command !== "init" && command !== "build-cv" && command !== "build-letter") {
    return usage(`Unknown command "${command ?? ""}": use init, build-cv or build-letter.`);
  }
  if (extra.length > 0) return usage(`Unexpected argument(s): ${extra.join(" ")}`);
  if (command === "init") {
    if (!v.data) return usage("Missing --data <path/to/tracker.xlsx>.");
    if (!/\.xlsx$/i.test(v.data)) return usage(`--data must name an .xlsx file: ${v.data}`);
    const file = resolve(v.data);
    const { tabs, triageTab } = loadConfig();
    try {
      await createTracker(file, { ...tabs, triage: triageTab }, today());
    } catch (err) {
      io.err((err as Error).message);
      return 1;
    }
    io.out(
      [
        `Created ${file} with the tabs ${tabs["full-time"]}, ${tabs["part-time"]} and ${triageTab}.`,
        "Keep it in a synced folder (OneDrive, Google Drive, Dropbox) to see it on your phone: sync only that folder, never a whole drive",
        "or a project folder (that uploads .git and private keys). Close it in Excel before a tool writes to it.",
        "Register the server with it (replace the two <...> paths, or leave those --env parts out):",
        "",
        registerLine(file),
      ].join("\n")
    );
    return 0;
  }
  if (!v.profile) return usage("Missing --profile <profile.md>.");
  if (!v.doc) return usage("Missing --doc <document.json>.");
  if (v["max-pages"] !== undefined && command !== "build-cv") return usage("--max-pages is only for build-cv.");

  let json: Record<string, unknown>;
  try {
    json = JSON.parse((await readFile(v.doc, "utf8")).replace(/^\uFEFF/, ""));
  } catch (err) {
    return usage(`Could not read --doc ${v.doc} as JSON: ${(err as Error).message}`);
  }
  if (typeof json !== "object" || json === null || Array.isArray(json)) return usage(`--doc ${v.doc} must hold a JSON object.`);

  const profilePath = resolve(v.profile);
  const deps: BuildDeps = {
    loadProfile: () => loadProfile(profilePath),
    cvDir: () => resolve(v.out ?? "."),
    docDir: () => defaultDocDir(),
    today,
    generator: `job-tracker CLI v${VERSION}`,
  };
  const flags = {
    ...(v.keywords !== undefined ? { jobKeywords: v.keywords.split(",").map((k) => k.trim()).filter(Boolean) } : {}),
    ...(v["dry-run"] ? { dryRun: true } : {}),
  };

  let outcome: Outcome;
  try {
    if (command === "build-cv") {
      const input = "cv" in json ? json : { cv: json };
      const maxPages = v["max-pages"] === undefined ? {} : { maxPages: Number(v["max-pages"]) };
      outcome = await runBuildCv(deps, { ...input, ...flags, ...maxPages } as Parameters<typeof runBuildCv>[1]);
    } else {
      const input = "letter" in json ? json : { letter: json };
      outcome = await runBuildLetter(deps, { ...input, ...flags } as Parameters<typeof runBuildLetter>[1]);
    }
  } catch (err) {
    // The same text the MCP tools return for a thrown error (see guard in tools/shared.ts).
    io.err(err instanceof Error ? err.message : String(err));
    return 1;
  }
  (outcome.ok ? io.out : io.err)(outcome.text);
  return outcome.ok ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  process.exitCode = await runCli(process.argv.slice(2), {
    out: (t) => process.stdout.write(`${t}\n`),
    err: (t) => process.stderr.write(`${t}\n`),
  });
}
