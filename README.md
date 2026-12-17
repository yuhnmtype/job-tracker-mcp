# job-tracker-mcp

A small [Model Context Protocol](https://modelcontextprotocol.io) server, written in TypeScript, that lets Claude read and update a job-application tracker kept in Google Sheets.

Claude stays the "brain" (writing CVs, cover letters, judging a role). This server is the "hands": it reads and writes the tracker and applies a few rules consistently.

> Status: **v0.4.1**. Seven tools, tested against an in-memory fake of the Sheets API. See [Limitations](#limitations).

## Tools

| Tool | What it does | Writes? |
|---|---|---|
| `add_application` | Inserts a row at the end of the applications block, refuses exact duplicates (same company and role), refreshes the Overview counts. | yes |
| `update_status` | Finds one application by company name and updates its status, note and/or date. Fails without writing if the name matches zero or several rows. | yes |
| `mark_applied` | Moves a company from the "Not applied yet / watching" section into the applications block, carries its note over, and deletes the old watching row. Refuses rows whose note starts with `SKIP` unless `force: true`. | yes |
| `check_red_flags` | Read-only. Applies your personal rules (visa, UK residency, driving licence, role type, part-time hours, commute, pay versus the UK minimum wage, class clashes) to the facts of one posting and returns `SKIP`, `CAUTION` or `OK` with reasons. | no |
| `get_profile` | Read-only. Returns your master profile (the only facts a CV or cover letter may use), optionally filtered by section or tag. Contact details are left out unless asked for, and the "Never claim" list is always shown. | no |
| `match_profile` | Read-only. Ranks your profile items against keywords from a job posting and lists the keywords with **no evidence** in your profile, so the CV leads with real strengths and never claims a gap. | no |
| `list_followups` | Read-only. Lists dates that are coming up or overdue, and `Waiting` applications with no news for N days. | no |

Both write tools accept `dryRun: true` to preview the change without touching the sheet.

## Expected sheet layout

One tab per list (defaults: `Full-time placement`, `Part-time`), laid out like this:

```
Title row(s)
Overview                 <- label / value pairs: Total, Action needed, Waiting, Rejected
Total          8
...
(blank)
Company | Role | Applied | Status | What happened / next step | Date     <- header row
...application rows...
(blank row ends the applications block)
Not applied yet / watching   <- optional section: Company | Role | ... | note (ends at a blank row)
...anything else below is ignored
```

Columns are found by header name, so their order can change.

Statuses: `Action needed`, `Waiting`, `Interview`, `Offer`, `Rejected`. The first time a status is used that has no row in the Overview block (for example the first `Interview`), the server inserts that row inside the Overview block. It never changes the layout anywhere else. If an Overview cell holds a formula, the server leaves it alone.

## Personal rules (private file)

`check_red_flags` reads your rules from a JSON file that is **not** part of this repo, because it describes your own situation (visa, home postcode, working hours). Copy `rules.example.json` to one of:

- the path in the `JOB_TRACKER_RULES` environment variable, or
- `~/.config/job-tracker-mcp/rules.json` (on Windows: `%USERPROFILE%\.config\job-tracker-mcp\rules.json`).

Every field has a default and unknown keys are rejected, so a typo is reported instead of silently ignored. The file is re-read on every check, so edits apply without restarting the server. `rules.json` is in `.gitignore`.

| Rule | Behaviour |
|---|---|
| Visa sponsorship / Graduate Visa not accepted | skip (placement search) |
| More years of UK residency required than you have | skip |
| Security vetting required | warning |
| UK driving licence required and you have none | skip |
| Fixed-term or permanent role in the placement search | skip. A 6-month placement or a summer internship is accepted with a note |
| Work not AI, data or software | warning (a bonus when it is) |
| No relocation support and the job is not within commuting range | warning |
| Part-time hours: over your limit but within the negotiable range | "worth negotiating" (ask the employer to cap the contract) |
| Part-time hours above the negotiable range | skip |
| Commute: up to 60 min for hybrid with up to 3 office days, 30 min otherwise | warning (or skip, via `commute.overLimit`); a short commute is a bonus |
| Pay below the UK minimum wage | skip for part-time, warning for placements and internships |
| Fixed weekday daytime shifts | warning |

Minimum-wage rates are a table in `src/rules/wage.ts`, taken from [gov.uk](https://www.gov.uk/national-minimum-wage-rates) on 2026-11-09. They change every 1 April, so re-check the table each spring.

**How Claude uses it.** The tool does not read web pages. Claude reads the posting, fills in only the facts the posting states (`unknown` otherwise), and calls `check_red_flags`. A `SKIP` means "do not write the CV and cover letter unless the user overrides". Anything the posting did not say shows up under "To check" instead of being guessed.

## Master profile (private file)

`get_profile` and `match_profile` read a markdown file with the facts a CV or cover letter may use. Like the rules file it is **not** part of this repo (it holds your contact details). Copy `profile.example.md` to one of:

- the path in the `JOB_TRACKER_PROFILE` environment variable, or
- `~/.config/job-tracker-mcp/profile.md` (on Windows: `%USERPROFILE%\.config\job-tracker-mcp\profile.md`).

The file is re-read on every call, so you can edit it while the server runs. There is deliberately no default profile: invented content would be worse than none.

```
## Experience                                     <- a section
### Data Analyst | Example Ltd | Jun 2026 - Now  <- an item: title | organisation | dates  (add #tags to tag the whole item)
- Cleaned client datasets with Python and pandas #python #pandas   <- a fact; tags go at the END of the line
## Skills
- Languages: Python, TypeScript, SQL             <- loose lines are fine too
## Never claim
- No UK driving licence                          <- things the CV must never say
```

Write only what is true and what you could explain in an interview. The server reports problems (missing sections, items without bullets or dates, leftover `TODO` or `<...>` placeholders, untagged bullets) as warnings instead of failing.

**How Claude uses it.** For a job posting, Claude passes the skills and requirements as `keywords` to `match_profile`. The result lists the best-matching items, the keywords with no evidence (never to be claimed), and the keywords that appear only in a skills list with nothing behind them (to be mentioned lightly). Claude then calls `get_profile` for the chosen items and writes the CV and cover letter from those facts only.

Matching is by whole word or phrase (a plural "s" is allowed) and by tag, ignoring spaces, dots and hyphens, so `Power BI`, `power-bi` and `power_bi` match each other. It does not know synonyms: pass variants such as `JS` and `JavaScript` as separate keywords.

## Setup

Requires Node.js 20 or later.

```sh
npm install
npm test            # unit tests, no Google account needed
npm run typecheck
```

### 1. Give the server access to your sheet (service account)

1. In [Google Cloud Console](https://console.cloud.google.com/), create a project and enable the **Google Sheets API**.
2. Create a **service account** and download a JSON key. Store it **outside this repo**.
3. Open the key file, copy the `client_email` value, and **share your sheet with that address as Editor**.
4. Copy the sheet ID from its URL (the part between `/d/` and `/edit`).

### 2. Register it in Claude Code

```sh
claude mcp add job-tracker \
  --env SHEET_ID=<your-sheet-id> \
  --env GOOGLE_APPLICATION_CREDENTIALS=/absolute/path/to/service-account.json \
  -- npx tsx /absolute/path/to/job-tracker-mcp/src/index.ts
```

Then start Claude Code and run `/mcp`: `job-tracker` should show as connected with seven tools. Try:

> "Which applications need a follow-up this week?"

Optional env vars: `TAB_FULLTIME`, `TAB_PARTTIME` if your tabs are named differently (see `.env.example`).

### Debugging

```sh
SHEET_ID=... GOOGLE_APPLICATION_CREDENTIALS=... npm run inspect
```

opens the MCP Inspector so you can call each tool by hand. The server logs to stderr only, because stdout carries the protocol.

## Project layout

```
src/
  index.ts              entry point (stdio)
  server.ts             registers the tools
  config.ts             env vars
  sheets/               SheetsPort interface, Google REST client, in-memory fake
  tracker/              date parsing, tab parser, Overview sync
  rules/                rules schema, private-file loader, minimum-wage table
  redflags/             pure rules engine behind check_red_flags
  profile/              markdown profile parser, private-file loader, keyword matching
  tools/                one file per tool + shared helpers
test/                   one test file per module, synthetic fixture only
```

The tools only depend on the `SheetsPort` interface, which is why they can be tested without network access.

## Limitations

- Needs a service account (or Application Default Credentials with the Sheets scope). There is no browser OAuth flow yet.
- Only the five statuses above are supported.
- Years are inferred for dates like `29 Oct` (nearest year to today), because the sheet does not store one.
- `mark_applied` inserts the new row first and deletes the watching row second, so a failure in between leaves a duplicate, never a lost row.
- Inserting an Overview row relies on Google Sheets adjusting any formulas that point at the rows below it.
- `check_red_flags` is only as good as the facts it is given. It cannot look up a commute time, so that stays under "To check" until a figure is supplied.
- The placement-pay note reflects the gov.uk rule that a required course placement of up to one year is exempt from the minimum wage. It is a prompt to check, not legal advice.
- Commute limits treat hybrid with up to 3 office days as "hybrid" and everything else as on site. Change the numbers in your rules file if that reading is wrong.
- `match_profile` is keyword matching, not understanding: it finds evidence for the words it is given and nothing else. Claude still has to pick good keywords from the posting.
- The profile is only as honest as you make it. The server cannot check that a fact is true.
- The server runs locally over stdio, and the rules and profile files live on your machine. Cloud scheduled tasks cannot use a server registered with `claude mcp add`, so a scheduled task would need this server declared in a repo `.mcp.json` (or hosted as a connector) and its secrets supplied another way.
- Tested against an in-memory fake, not a live sheet. Run `add_application` with `dryRun: true` first on your own sheet.

## Roadmap

- v0.2 (done): `mark_applied`, Interview and Offer statuses, automatic Overview rows.
- v0.3 (done): `check_red_flags`, with rules in a private file that is not committed.
- v0.4 (done): master profile with `get_profile` and `match_profile`.
- v0.5: render tailored CV / cover letter to PDF or docx.
- Later: package as a plugin (MCP + skill + slash command) and try sub-agents.
