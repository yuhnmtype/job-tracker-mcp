import type { CallToolResult } from "@modelcontextprotocol/server";
import * as z from "zod/v4";
import type { Config } from "../config.ts";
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
  /** Injectable clock so tests are deterministic. Returns YYYY-MM-DD (Europe/London). */
  today: () => string;
}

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

/** Run a tool body and turn any thrown error into a readable isError result. */
export async function guard(fn: () => Promise<Outcome>): Promise<CallToolResult> {
  try {
    return toResult(await fn());
  } catch (err) {
    return toResult({ ok: false, text: err instanceof Error ? err.message : String(err) });
  }
}
