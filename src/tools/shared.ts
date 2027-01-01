import type { CallToolResult } from "@modelcontextprotocol/server";
import * as z from "zod/v4";
import type { Config } from "../config.ts";
import { withNotes } from "../notes.ts";
import type { Issue } from "../cv/validate.ts";
import type { LoadedProfile } from "../profile/load.ts";
import type { LoadedRules } from "../rules/load.ts";
import type { SheetsPort } from "../sheets/port.ts";

export interface Deps {
  port: SheetsPort;
  config: Config;
  /** Loads the user's private rules each time it is called, so edits apply without a restart. */
  loadRules: () => Promise<LoadedRules>;
  /** Loads the user's private master profile each time it is called. Throws if the file is missing. */
  loadProfile: () => Promise<LoadedProfile>;
  /** Folder that build_cv and build_letter write into. */
  cvDir: () => string;
  /** Folder of the document store (build_cv, build_letter, get_document, postings). Only temp files go there. */
  docDir: () => string;
  /** Injectable clock so tests are deterministic. Returns YYYY-MM-DD (Europe/London). */
  today: () => string;
  /** Written into each PDF's Creator field, e.g. "job-tracker MCP v0.9.3", so a file can be traced to what built it. */
  generator?: string;
}

/** What build_cv and build_letter need: no Sheet, no rules. The CLI builds only this. */
export type BuildDeps = Pick<Deps, "loadProfile" | "cvDir" | "docDir" | "today" | "generator">;

/** Result of running a tool, independent of the MCP wire format. */
export interface Outcome {
  ok: boolean;
  text: string;
}

export const tabSchema = z.enum(["full-time", "part-time"]).describe("Which tracker tab: full-time (placement year) or part-time");

export function toResult(outcome: Outcome): CallToolResult {
  return {
    content: [{ type: "text", text: outcome.text }],
    ...(outcome.ok ? {} : { isError: true }),
  };
}

export const listIssues = (issues: Issue[]): string[] => issues.map((i) => `  - [${i.where}] ${i.message}`);

/** The answer when a generated document breaks a rule. */
export function refusal(what: "CV" | "Letter", errors: Issue[], warnings: Issue[], source: string): Outcome {
  const lines = [`${what} refused: ${errors.length} error(s). No files were written.`, ...listIssues(errors)];
  if (warnings.length > 0) lines.push("", `Warnings (${warnings.length}):`, ...listIssues(warnings));
  lines.push("", `Fix the text or cite the right source; do not add facts to make it pass. Profile: ${source}.`);
  return { ok: false, text: lines.join("\n") };
}

/**
 * Run a tool body and turn any thrown error into a readable isError result. Warnings noted during the call (such as a
 * profile read from its cache) go at the top of the answer.
 */
export async function guard(fn: () => Promise<Outcome>): Promise<CallToolResult> {
  return toResult(await withNotes(fn));
}

/** Cell values of one tracker row, as written to the sheet. */
export interface RowFields {
  company: string;
  role: string;
  applied: string;
  status: string;
  notes: string;
  date: string;
}

/** Multi-line description of the exact cell text a write will produce, for dry-run previews. */
export function describeRow(f: RowFields): string {
  const show = (v: string) => (v ? v : "(empty)");
  return [
    `  Company: ${show(f.company)}`,
    `  Role: ${show(f.role)}`,
    `  Applied: ${show(f.applied)}`,
    `  Status: ${show(f.status)}`,
    `  Note: ${f.notes ? `"${f.notes}"` : "(empty)"}`,
    `  Date: ${show(f.date)}`,
  ].join("\n");
}
