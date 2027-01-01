import { tmpdir } from "node:os";
import { join } from "node:path";
import type * as z from "zod/v4";
import { parseProfile } from "../../src/profile/parse.ts";
import { rulesSchema } from "../../src/rules/schema.ts";
import type { Grid } from "../../src/sheets/port.ts";
import type { Config } from "../../src/config.ts";
import type { Deps } from "../../src/tools/shared.ts";
import { MemorySheetsPort } from "../../src/sheets/memorySheets.ts";

/** Synthetic data in the same layout as a real tracker: no real companies or people. */
export const FULL_TIME: Grid = [
  ["Placement year - applications"], // 1
  ["Updated 9 Nov 2026"], // 2
  [], // 3
  ["Overview"], // 4
  ["Total", "5"], // 5
  ["Action needed", "1"], // 6
  ["Waiting", "3"], // 7
  ["Rejected", "1"], // 8
  [], // 9
  ["Company", "Role", "Applied", "Status", "What happened / next step", "Date"], // 10
  ["Acme Robotics", "Software Placement, Leeds", "29 Oct", "Action needed", "Video interview invite. Prep answers.", "12 Nov"], // 11
  ["Birchwood Data", "Data Analyst Placement", "05 Nov", "Waiting", "Assessment done.", "13 Nov"], // 12
  ["Cedar Bank", "Tech Placement", "20 Oct", "Waiting", "No news yet."], // 13 (trailing Date cell trimmed, like Sheets does)
  ["Delta Energy", "IT Placement (ref 1)", "29 Oct", "Waiting", "Wait for outcome.", "02 Dec"], // 14
  ["Echo Systems", "Intern", "", "Rejected", "Rejected 8 Nov."], // 15
  [], // 16
  ["Not applied yet / watching"], // 17
  ["Foxtrot Labs", "Placement", "", "", "Watch: nothing open yet."], // 18
  ["Golf Systems", "Cyber Placement", "", "", "SKIP: needs 5 years UK residency."], // 19
  [], // 20
  ["Other dates"], // 21
  ["10 Nov", "Careers talk"], // 22
];

export const PART_TIME: Grid = [
  ["Part-time jobs - applications"],
  ["Updated 9 Nov 2026"],
  [],
  ["Overview"],
  ["Total", "2"],
  ["Action needed", "0"],
  ["Waiting", "2"],
  ["Rejected", "0"],
  [],
  ["Company", "Role", "Applied", "Status", "What happened / next step", "Date"],
  ["Gamma Cafe", "Barista", "03 Nov", "Waiting", "Reviewing."],
  ["Hotel Harbor", "Receptionist", "01 Nov", "Waiting", "No reply yet."],
];

export const TEST_CONFIG: Config = {
  store: "google",
  sheetId: "test-sheet",
  tabs: { "full-time": "Full-time placement", "part-time": "Part-time" },
  triageTab: "Triage",
};

export const TODAY = "2026-11-09";

/** Synthetic master profile used by the profile tests. */
export const SAMPLE_PROFILE = `# Master profile (sample)
<!-- comments are ignored -->
## Contact
- Name: Sam Example
- Email: sam@example.com

## Education
### BSc Computer Science | Example University | 2026 - 2030
- Studying data structures and web development #python #web

## Experience
### Data Analyst (freelance) | Example Analytics | Jun 2026 - Present #data
- Cleaned and validated client datasets with Python and pandas #python #pandas
- Built weekly dashboards in Power BI for non-technical stakeholders #power-bi #dashboards

### Shop Assistant | Example Store | 2025
- Served customers and handled cash #customer-service

## Projects
### Job Tracker MCP | TypeScript | 2026
- Built an MCP server in TypeScript with Zod validation #typescript #mcp
- Wrote unit tests for the parser and tools #testing

### Football Stats Explorer | Python | 2025
- Analysed match data and charted trends #python #data

## Skills
- Languages: Python, TypeScript, SQL
- Tools: Git, Power BI

## Never claim
- No UK driving licence
- No professional Java experience
`;

export function makeDeps(
  overrides: Partial<Record<string, Grid>> = {},
  rulesInput: z.input<typeof rulesSchema> = {},
  profileText: string = SAMPLE_PROFILE
): { deps: Deps; port: MemorySheetsPort } {
  const port = new MemorySheetsPort({
    "Full-time placement": overrides["Full-time placement"] ?? FULL_TIME,
    "Part-time": overrides["Part-time"] ?? PART_TIME,
  });
  const rules = rulesSchema.parse(rulesInput);
  return {
    deps: {
      port,
      config: TEST_CONFIG,
      loadRules: async () => ({ rules, source: "test rules" }),
      loadProfile: async () => ({ profile: parseProfile(profileText), source: "test profile" }),
      cvDir: () => {
        throw new Error("This test did not set cvDir");
      },
      // Content-addressed, so tests may share it.
      docDir: () => join(tmpdir(), "jt-test-docs"),
      today: () => TODAY,
    },
    port,
  };
}
