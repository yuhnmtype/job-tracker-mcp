# job-tracker-mcp

[![tests](https://github.com/yuhnmtype/job-tracker-mcp/actions/workflows/test.yml/badge.svg)](https://github.com/yuhnmtype/job-tracker-mcp/actions/workflows/test.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

An [MCP](https://modelcontextprotocol.io) server, written in TypeScript, that lets Claude run a UK job search from a spreadsheet (a local `.xlsx` file, or a Google Sheet): track applications, screen postings against your own rules, and keep CVs grounded in a profile of things you have actually done.

Claude is the "brain" (reading postings, writing CVs and cover letters). This server is the "hands": it reads and writes the tracker and applies the same rules every time, with tests behind them.

> **Status: v0.9.6.** Fifteen tools and a CLI, 365 tests, CI on Ubuntu and Windows. Every tool that writes to the sheet has been run against a real tracker. See [Limitations](#limitations).

## Why

General job-search tools assume you can take any job. An international student in the UK often cannot:

- some roles ask for years of UK residency, security clearance or a UK driving licence, and some ask for visa sponsorship that a given student may or may not need;
- part-time work during term on a Student visa is capped at 20 hours a week;
- pay must meet the National Minimum Wage, which changes every April and differs by age band;
- a placement that needs a driving licence or years of UK residency is a non-starter, and one far away means moving for a year.

Checking every posting by hand is slow and easy to get wrong. This project encodes those checks once, in code that is tested, and keeps the results in a Google Sheet you can open on your phone.

## What it looks like

Output below is real, produced by the tools against the synthetic tracker in `test/fixtures/` (fictional companies).

**"Is this barista job worth applying for?"** (22 h/week, £11.50/h, 15-minute commute)

```
Red-flag check: Example Coffee Co / Barista [part-time search]
Verdict: SKIP

Skip reasons:
  - [min-wage] About £11.50/hour is below £12.71/hour (UK minimum wage for 21+ from 2026-04-01).

Worth negotiating:
  - [hours] 22h/week is over your 20h limit. Worth asking the employer to cap the contract at 20h (an email can be drafted).

Good signs:
  - [commute] Short commute of about 15 min.
```

**"Which applications need a follow-up this week?"**

```
Dates coming up or overdue (2):
  - [Full-time placement] Acme Robotics / Software Placement, Leeds: 12 Nov (in 3d) [Action needed] Video interview invite. Prep answers.
  - [Full-time placement] Birchwood Data / Data Analyst Placement: 13 Nov (in 4d) [Waiting] Assessment done.

Waiting for at least 7 days (3):
  - [Full-time placement] Cedar Bank / Tech Placement: applied 20 Oct, 20d ago. No news yet.
  ...
```

## Tools

| Tool | What it does | Writes? |
|---|---|---|
| `add_application` | Adds a row at the end of the applications block, refuses exact duplicates (same company and role), refreshes the Overview counts. | yes |
| `update_status` | Finds one application by company and updates its status, note and/or date. Refuses without writing if the name matches zero or several rows. | yes |
| `mark_applied` | Moves a company from the "watching" section into the applications block, keeps its note after "Moved from watching on <date>.", deletes the old row. Refuses rows marked `SKIP` (in the note or the Status column) unless `force: true`, and warns when the company already has an application with another role. | yes |
| `check_red_flags` | Applies your personal rules (visa, UK residency, driving licence, role type, part-time hours, commute, minimum wage, class clashes) to one posting. Returns `SKIP`, `CAUTION` or `OK` with reasons. | no |
| `rank_postings` | Compares up to 300 postings at once: your rules plus how well your profile covers the skills asked for. Returns a ranked table that explains every score. A posting whose JD was not read (`evidence: "title"`) is never `OK`; one whose page says it is expired or not accepting applications (`listing: "closed"`) is `CLOSED` and never ranked. See [Ranking](#ranking). | no |
| `get_profile` | Returns your master profile (the only facts a CV may use), filtered by section or tag. Contact details only on request; the "Never claim" list is always shown. | no |
| `match_profile` | Ranks profile items against keywords from a posting and lists keywords with **no evidence**, so a CV leads with real strengths and never claims a gap. A bullet is only credited with keywords it states itself; a tech stack in the heading is reported separately. | no |
| `list_followups` | Lists dates coming up or overdue, and `Waiting` applications with no news for N days. | no |
| `list_applications` | Lists applications and the watching section with row numbers, status, date and notes; filters by tab, status or company. Also reports application rows stranded below the block, which the other tools cannot see. | no |
| `list_triage` | Lists the `New` rows of the Triage tab (jobs your alert task found), with duplicates of tracked applications or earlier Triage rows listed apart, each with its reason. Filters by words and job type. See [/find](#find). | no |
| `build_cv` | Checks a tailored CV against your profile, then writes it as `.docx`, `.pdf` and `.txt`. Refuses any line without a source, any number the source does not state and anything on the "Never claim" list. See [CV builder](#cv-builder). | files only |
| `build_letter` | Checks a cover letter or a short Indeed message by the same rules. Writes a cover letter as `.docx`, `.pdf` and `.txt`; returns an Indeed message as text. See [Letters](#letters). | files only |
| `get_document` | Returns a CV or letter that `build_cv` or `build_letter` accepted, by the `docId` they return: its JSON, plain text and report. | no |
| `save_posting` / `get_posting` | Save a posting's text once and read it back by `postingId`, so agents pass ids instead of copies. | temp file only |

Every write tool accepts `dryRun: true` to preview the change without writing. For the sheet, the preview shows the exact cell text; for a CV or letter, the plain text.

## How it works

```
Claude (Code / desktop)
   │  MCP over stdio
   ▼
job-tracker-mcp ── tools/          one file per tool, input validated with Zod
   │               redflags/       pure rules engine: facts + rules → verdict
   │               profile/        markdown profile parser and keyword matcher
   │               rank/           pure ranking engine: verdict + fit → ordered list
   │               cv/             CV and letter validator and the .docx, .pdf and .txt renderers
   │               tracker/        sheet layout parser, dates, Overview sync
   ▼
SheetsPort (interface)       picked by JOB_TRACKER_STORE (sheets/stores.ts)
   ├── XlsxSheetsPort     local .xlsx file (exceljs), the default: no account
   ├── GoogleSheetsPort   Google Sheets REST client (service account), optional
   └── MemorySheetsPort   in-memory fake used by the tests
One contract test suite runs against the xlsx and in-memory stores.
```

Design choices:

- **Rules in code, not in a prompt.** The same posting always gets the same verdict, and every rule has tests.
- **Personal data stays outside the repo.** Your rules (postcode, visa situation) and profile (CV facts) live in private files that are re-read on every call and are listed in `.gitignore`.
- **The tools depend on an interface, not on Google**, so the tracker can be a local file or a Google Sheet, and the whole suite runs without network access or credentials.
- **Safe writes.** Dry runs, duplicate checks, refusal on ambiguous matches, and formula-injection escaping for anything written to the sheet.

## Quick start (no accounts)

Requires **Node.js 22 or later** (CI runs 22 and 24). The tracker is a local `.xlsx` file: no Google account, no key.

```sh
git clone https://github.com/yuhnmtype/job-tracker-mcp.git
cd job-tracker-mcp
npm install
node dist/cli.mjs init --data /absolute/path/to/tracker.xlsx
```

`init` creates the workbook with the tabs `Full-time placement`, `Part-time` and `Triage` laid out as in [Expected sheet layout](#expected-sheet-layout). It never overwrites an existing file, and it prints the line that registers the server:

```sh
claude mcp add job-tracker --scope user \
  --env JOB_TRACKER_DATA=/absolute/path/to/tracker.xlsx \
  --env JOB_TRACKER_PROFILE=/absolute/path/to/profile.md \
  --env JOB_TRACKER_RULES=/absolute/path/to/rules.json \
  -- npx tsx /absolute/path/to/job-tracker-mcp/src/index.ts
```

On Windows, put it on one line in PowerShell, with paths like `D:\path\to\tracker.xlsx`.

Then copy `profile.example.md` and `rules.example.json` somewhere outside the repo, edit them, and point `JOB_TRACKER_PROFILE` and `JOB_TRACKER_RULES` at them (see [Personal rules](#personal-rules-private-file) and [Master profile](#master-profile-private-file)). Check with `claude mcp list` (it should say **Connected**), then ask Claude:

> "Which applications need a follow-up this week?"

**On your phone.** Keep the `.xlsx` in a synced folder (OneDrive, Google Drive, Dropbox, iCloud Drive) and open it in the Excel or Sheets app. Keep in mind:

- **Sync only the folder that holds `tracker.xlsx`** (and your profile, if you like). Never back up a whole drive or a project folder with Google Drive or OneDrive: they upload everything in it, including `.git`, `.venv` and private files such as keys.
- **Close the file in Excel before a tool writes to it.** Excel locks an open workbook; the tool then stops with "close it and try again" and writes nothing.
- **Don't edit on the phone while a tool is writing.** Each write checks that the file is unchanged since the tool read it; if a sync brought in your phone edit meanwhile, the tool refuses with "the tracker changed since it was read" and you ask again. It cannot see a phone edit that has not synced yet: then whichever save reaches the file last wins (some sync apps keep the other as a conflict copy). Nothing merges two edits.
- Every write goes to a temporary file that then replaces the tracker, so a crash or a locked file never leaves half a workbook.
- The Overview counts are formulas that the file does not store calculated. Excel and Sheets recalculate them when they open the file.

Without `JOB_TRACKER_DATA` or `SHEET_ID` the server still starts: the CV, letter, screening and ranking tools work, and the six tracker tools answer that no tracker is set up.

| Env var | Meaning |
|---|---|
| `JOB_TRACKER_STORE` | `xlsx`, `google` or `none`. Unset: `google` when `SHEET_ID` is set, else `xlsx` when `JOB_TRACKER_DATA` is set, else `none`. |
| `JOB_TRACKER_DATA` | Absolute path of the tracker `.xlsx` (xlsx store). |
| `SHEET_ID`, `GOOGLE_APPLICATION_CREDENTIALS` | The Google store, below. |
| `TAB_FULLTIME`, `TAB_PARTTIME`, `TAB_TRIAGE` | Tab names, if yours differ (also used by `init`). |
| `JOB_TRACKER_OUTPUT` | Folder for CVs and letters (see `.env.example`). |

For development: `npm test` runs the 365 unit tests (no account needed) and `npm run typecheck` the types.

## Optional: use a Google Sheet instead

The same tools work on a Google Sheet through the Sheets API. It needs a Google Cloud project and a service account, but several devices can edit the sheet at once.

### 1. Give the server access to your sheet

1. In [Google Cloud Console](https://console.cloud.google.com/), create a project and enable the **Google Sheets API**.
2. Create a **service account** with no project roles, and download a JSON key. Store it **outside this repo**.
3. Copy the key's `client_email` and **share your sheet with that address as Editor**. The account can then reach that one sheet and nothing else.
4. Copy the sheet ID from its URL (the part between `/d/` and `/edit`).

### 2. Register it in Claude Code

macOS / Linux:

```sh
claude mcp add job-tracker --scope user \
  --env SHEET_ID=<your-sheet-id> \
  --env GOOGLE_APPLICATION_CREDENTIALS=/absolute/path/to/service-account.json \
  --env JOB_TRACKER_RULES=/absolute/path/to/rules.json \
  --env JOB_TRACKER_PROFILE=/absolute/path/to/profile.md \
  -- npx tsx /absolute/path/to/job-tracker-mcp/src/index.ts
```

Windows (PowerShell, one line):

```powershell
claude mcp add job-tracker --scope user --env SHEET_ID=<your-sheet-id> --env GOOGLE_APPLICATION_CREDENTIALS=D:\path\to\service-account.json --env JOB_TRACKER_RULES=D:\path\to\rules.json --env JOB_TRACKER_PROFILE=D:\path\to\profile.md -- npx tsx D:\path\to\job-tracker-mcp\src\index.ts
```

The profile and rules are as in the quick start. Create the tabs by hand as in [Expected sheet layout](#expected-sheet-layout), or run `init` and import the `.xlsx` into Google Sheets.

## Expected sheet layout

One tab per list (defaults: `Full-time placement`, `Part-time`). `init` creates this layout:

```
Title row(s)
Overview                 <- label / value pairs: Total, Action needed, Waiting, Interview, Offer, Rejected
Total          8
...
(blank)
Company | Role | Applied | Status | What happened / next step | Date     <- header row
...application rows...
(blank row ends the applications block)
Not applied yet / watching   <- optional section (ends at a blank row)
...anything else below is ignored
```

Columns are found by header name, so their order can change. Statuses: `Action needed`, `Waiting`, `Interview`, `Offer`, `Rejected`. The first time a status without an Overview row is used, the server inserts that row inside the Overview block and changes nothing else. Formula cells in the Overview are left alone, but a write warns you when a formula's row range (such as `=COUNTA(A11:A41)`) stops before the last application, because Sheets does not widen it. The `.xlsx` store does not rewrite formula references at all when rows move, so `init` writes whole-column counts such as `=COUNTIF(D:D,"Waiting")`, and Total adds up the rows above it.

The `Triage` tab is an inbox with the headers `Date found`, `Company`, `Role`, `Location`, `Source`, `Link`, `Verdict`, `Reason`, `Evidence (JD read / title only)`, `Closing date` and `Status`. `list_triage` reads it and nothing here writes it.

## Personal rules (private file)

`check_red_flags` reads a JSON file that is **not** part of this repo: the path in `JOB_TRACKER_RULES`, or `~/.config/job-tracker-mcp/rules.json` (Windows: `%USERPROFILE%\.config\job-tracker-mcp\rules.json`). Start from `rules.example.json`.

Every field has a default and unknown keys are rejected, so a typo is reported instead of silently ignored. The file is re-read on every check.

| Rule | Behaviour |
|---|---|
| Visa sponsorship / Graduate Visa not accepted | skip (placement search only). With `needsVisaSponsorship: false` a note says why it did not count |
| More years of UK residency required than you have | skip |
| Security vetting required | warning |
| UK driving licence required and you have none | skip |
| Fixed-term or permanent role in the placement search | skip |
| Placement shorter than 12 months, or an internship | warning (a fallback, never a skip); set `shortPlacement` to `note` to keep it OK |
| Work not AI, data or software | warning (a bonus when it is) |
| No relocation support and not within commuting range | warning |
| Part-time hours over your limit but within the negotiable range | "worth negotiating" |
| Part-time hours above the negotiable range | skip |
| Part-time: zero-hours, shifts ending after midnight, heavy training or certificates (such as enhanced DBS), self-employed or commission-only, senior or "experience required" | skip when the posting says so; unknown never blocks |
| Part-time: fixed shifts on a day in `partTime.unavailableDays` / `partTime.unconfirmedDays` | skip / warning |
| Posting limits AI use in applications ("own work", "in your own words", AI-use guidelines; needs `postingId`) | warning with a note: draft only, rewrite in your own words, read their policy. Never a skip |
| Posting says what the CV must include (grades, A Levels, UCAS, modules; needs `postingId`) | to check: `/apply` passes each line to the CV writer, and an item with no profile source is a gap to fill in |
| Commute over your limit (separate limits for hybrid and on-site) | part-time: warning, or skip via `commute.overLimit`. Placement: a note ("likely relocation") to compare locations, never a warning or skip. A short commute is a bonus |
| Pay below the floor: the legal minimum for your age band on that date (21+ from `turns21On`), raised to `minHourlyWageGbp` if that is higher | skip for part-time, warning for placements and internships |
| Fixed weekday daytime shifts | warning |

In `rank_postings`, a part-time posting whose JD was read (`evidence: "jd"`) but states no hours or no pay is skipped with "review when the JD is clear"; a title-only one stays `CAUTION`.

Minimum-wage rates are a table in `src/rules/wage.ts`, taken from [gov.uk](https://www.gov.uk/national-minimum-wage-rates) on 2026-11-09. They change every 1 April, so the table needs checking each spring.

The tool does not read web pages. Claude fills in only the facts the posting states and leaves the rest `unknown`; anything unknown appears under "To check" instead of being guessed.

## Ranking

`rank_postings` answers "which of these should I apply to first?". In Claude Code, opened in this repo, `/rank` followed by links, pasted postings or screenshots does the reading and calls it.

```
fit   = sum(weight x credit) / sum(weight)      required skill = 2, nice to have = 1
        credit: 1 with evidence in a bullet or heading, 0.5 if only in a skills list, 0 if none
flags = 0.5 + 0.25 per good sign - 0.25 per warning - 0.10 per "worth negotiating" - 0.05 per "to check", kept within 0..1
score = round(100 x (0.7 x fit + 0.3 x flags))
```

- `SKIP` postings and postings past their closing date are listed separately, not ranked.
- `OK` always comes before `CAUTION`; the score orders postings within each. Postings with unknown fit (no keywords) come last in their group.
- **The deadline is not in the score**: a near deadline must not lift a poor fit. It only breaks near-ties: scores within 5 points of the highest one in the group go soonest closing date first.
- Required skills with no evidence in your profile are listed as gaps, never to be claimed.
- Soft skills ("problem solving", "teamwork") are shown with the posting but never scored and never listed as gaps.
- Unknown facts ("to check") lower the flags part slightly on purpose, because there is less certainty; this will be reviewed on real postings.
- Without a profile file it still ranks, by flags only, and says so.

The weights are one constant, `RANK_WEIGHTS` in `src/rank/engine.ts`.

## /find

`/find` (optionally followed by words such as `part-time Bristol` or `search the web`) turns the Triage tab into a short list. It is read-only and runs on Sonnet without sub-agents:

1. `list_triage` reads the `New` rows by header name (columns may be in any order) and sets duplicates apart: the same company (ignoring Ltd, Plc, Limited, UK, Group) with a role sharing at least 60% of its significant words, or the same link at the same company. Words such as "Internship", "Placement" or "2027" do not count, so two different internships at one firm stay apart.
2. A cheap pass ranks every candidate on its title alone (`evidence: "title"`, so never `OK`).
3. Job pages are read in that order, skipping rows with no link, until 5 jobs are confirmed open or 15 pages have been tried (web search results included). Bright Network, LinkedIn and Indeed are read in the built-in browser, since they refuse plain fetches; a tracking link that fails is tried once in its plain form. A page that says the job expired makes it `CLOSED`; one that cannot be read stays "title only".
4. It shows the top 8, the skips, rows with no link, and where its verdict differs from the one in the sheet, and ends with "Pick one and run /apply <link>".

## Master profile (private file)

`get_profile` and `match_profile` read a markdown file of facts a CV may use: `JOB_TRACKER_PROFILE`, or `~/.config/job-tracker-mcp/profile.md`. Start from `profile.example.md`. There is deliberately no default: invented content would be worse than none.

```
## Experience                                     <- a section
### Data Analyst | Example Ltd | Remote | Jun 2026 - Now   <- title, then organisation, location, dates, link (#tags tag the whole item)
- Cleaned client datasets with Python and pandas #python #pandas   <- a fact; tags go at the END of the line
## Skills
- Languages: Python, TypeScript, SQL
## Never claim
- No UK driving licence                          <- things a CV must never say
```

After the title, heading parts are recognised by what they look like: a part with a year or "present" is the dates, a URL is the link, the first other part is the organisation (or tech stack) and anything else is the location.

The parser reports problems (missing sections, items without bullets or dates, leftover `TODO` or `<...>` placeholders, untagged bullets) as warnings instead of failing. Matching is by whole word or phrase, ignoring spaces, dots and hyphens in tags (`Power BI` = `power-bi`). Common word forms match too (`statistics` = `statistical`, `model` = `modelling`): one ending is dropped when at least 4 letters remain. Words that name a field of their own, such as `marketing`, `engineering` or `training`, are never shortened, so `marketing` does not match `market`. It does not know synonyms, so `JS` and `JavaScript` are separate keywords. A short alias list in `src/profile/match.ts` lets `match_profile` and ranking count a vendor or practice through the product the profile names (`Anthropic` through `Claude Code`, `CI` through `GitHub Actions`), shown as "via alias"; it works one way only, and the CV validator ignores it, so a CV still names the product.

If the profile cannot be read (for example a Google Drive or OneDrive folder that is offline), the tools use the last copy they read, kept in the temp folder (`job-tracker-mcp-profile-cache`, one file per profile path), and every answer starts with `WARNING: profile read from cache of <date>`. The copy is never written back over the profile. With no copy the error stands.

## CV builder

Claude chooses and rewords facts; `build_cv` decides whether the result may become a file. `get_profile` shows an id at the end of every line (`[projects/job-tracker-mcp#1]`), and every CV line must cite the ids it is based on. Titles, organisations, dates, links and contact details are copied from the profile by id, never written by Claude.

The CV is **refused**, and no file is written, when:

- a line has no source, cites an unknown id, or credits an item with another item's work;
- a number, percentage, amount, year or month is not in the cited sources (`1,500` = `1500`, `£25,878` = `25878`). The headline may use any item or line that is in the CV, plus your Target and Work authorisation lines. A Skills line the CV does not show cannot back it;
- a text uses a term from your "Never claim" list that its sources do not state. Terms come from what each line denies: "No UK driving licence" gives `driving licence` and `licence`. A term the text itself denies within the 3 words before it is allowed ("not a real-world predictor", but not "not only Azure");
- a line, bullet or headline names a skill that the text of its sources does not state. The skills it knows are your own `#tags`, the terms in your Skills section and the posting's `jobKeywords`; other words are not checked. So "with Docker" needs a source that says Docker, even if your Skills section lists it. A source that only carries the `#tag` is not enough: tags help matching, they do not license wording. The title and tech stack of the cited item do count;
- a text says led, managed, owned, headed, spearheaded, directed, supervised, mentored, architected or founded, in any form, and its sources do not use that verb;
- a text uses one of the posting's `jobKeywords` that has no evidence in the profile;
- the short title under the name ("Data / AI Placement Student") uses a word that is not in your Target, Education or Work authorisation lines. The degree after it is copied from your first Education item.

The layout follows a one-page "General CV": name, title and contact line centred at the top (email, phone, location, LinkedIn, GitHub), then Profile (the headline), Skills, Experience, Projects, and Education and certifications, each under a bold heading with a thin rule; 10.5 pt Liberation Sans on 13.6 pt lines, 17 mm side margins. The sections and their order are fixed by the layout (a "Certifications" section joins Education; other sections go last); Claude chooses the items and bullets inside each.

It is built **with a warning** when its PDF is over two A4 pages or its last page holds fewer than about 10 lines, a source is used by two bullets, or an item has no bullets. The PDF is rendered on a dry run too, so the page count in the report is the real one (Word may break pages slightly differently). With `maxPages` (1 or 2) a longer CV is refused instead.

A part-time CV may add an **availability line** (`availability`: text and sources), shown as "Availability: ..." under the contact line. It cites a profile line, usually under Target, and is checked like any other line, so "25 hours" is refused when the line says 20. An item may have as many bullets as the profile backs (3-4 for a part-time job is fine). Each PDF records what built it in its Creator field ("job-tracker MCP v0.9.3" or "job-tracker CLI v0.9.3").

**PDF fonts and size.** The PDF embeds a subset of Liberation Sans Regular and Bold (SIL Open Font License 1.1, files and licence in `assets/fonts/`), which has Helvetica's and Arial's widths, so lines break where the built-in Helvetica broke them. Embedding gives the PDF a ToUnicode map, so application tracking systems extract the text as written, Vietnamese and other accented letters included. Some upload portals refuse very small files, so `build_cv` and `build_letter` refuse a PDF under 8 KB (`MIN_PDF_BYTES`); a CV is normally about 20 KB. Nothing is padded to reach the size.

Files go to `JOB_TRACKER_OUTPUT`, or a `cv` folder next to your profile file, as `<date>-<company>/<Name>_CV_<Company>.docx` (and `.pdf`, `.txt`). An existing CV is never overwritten; the next one gets `-2`. The layout is A4, one column, with no tables, photo or date of birth.

The validator checks sources, numbers, terms, skills and those verbs, **not meaning**: it cannot tell that "helped build" became "built". Read the CV before you send it.

## Letters

`build_letter` takes a letter as paragraphs, each citing the profile ids it is based on, and applies **the same rules as the CV**: numbers, "Never claim" terms, unsourced skills, leadership verbs and gap keywords. It knows two kinds:

| | Cover letter | Indeed message |
|---|---|---|
| Body length (without greeting and sign-off) | 250 to 400 words, one A4 page | 60 to 120 words |
| Output | `<Name>_Cover_Letter_<Company>` as `.docx`, `.pdf` and `.txt`, in the same folder as the CV | text only, ready to paste |
| Sign-off | "Yours sincerely" to a named person, otherwise "Yours faithfully" | "Kind regards" |

A letter outside its length is refused, not just warned about. What differs from a CV:

- Facts about the employer go in `employerFacts`, quoted from the posting. A number about the employer must appear there. These facts never back a skill: "We use Azure" in the posting does not let the letter say "I use Azure".
- The greeting is "Dear Hiring Manager" unless `employerFacts` contains the recipient's name exactly as written, so a title such as "Ms" is never guessed.
- The company and role may be named even when they contain a gap keyword.
- A paragraph may state the title, organisation and dates of the item it cites, because a letter does not print them separately.
- A cover letter (never an Indeed message) may carry one `gap` sentence about a job keyword the profile has no evidence for: exactly one sentence of at most 30 words that names it as not yet used or being learned ("I have not yet used X and plan to learn it ..."). A claim of use or experience is refused, and every other check still applies to the sentence. It is added at the end of the paragraph before the closing one. The writer uses it only for a skill the posting calls required.

The validator cannot tell whether a sentence about the employer is in the posting, or whether an employer's number is used as yours. The reviewer agent checks that, and so should you.

## Sub-agents and `/apply`

In Claude Code, opened in this repo, `/apply` followed by a posting (link, text or screenshot) turns it into a checked CV and letter:

```
posting -> check_red_flags -> match_profile -> cv-writer -> cv-reviewer -> you: CV right? Indeed?
            (SKIP stops)                          ^  changes, once  |              |
                                                  +-----------------+              v
           files  <- you: yes  <-  cv-reviewer  <-  letter-writer  (Indeed message or cover letter)
```

| Who | Model | Does | Tools |
|---|---|---|---|
| `cv-writer` | Sonnet | Picks the items that suit this posting, builds the title and a 2-3 sentence Profile from the job title's own key words, words the bullets, cites an id for each, and fixes the CV until `build_cv` accepts it as a dry run (3 tries at most) | `get_profile`, `match_profile`, `build_cv`, `get_posting`, `get_document` |
| `letter-writer` | Sonnet | Writes the cover letter or Indeed message to go with that CV, the same way, using only examples the CV shows | `get_profile`, `match_profile`, `build_letter`, `get_posting`, `get_document` |
| `cv-reviewer` | Opus | Compares every line with its source for meaning, then checks relevance, gaps, spelling and length; for a letter also the tone, the facts about the employer and that it does not repeat the CV. Answers `PASS` or `CHANGES` | `get_profile`, `match_profile`, `get_document`, `get_posting` |
| You | | Read the final texts, the verdicts and the gaps, say whether it is an Indeed application, and whether to write the files and the tracker row | |

The two writers run on Sonnet, because they use the most tokens and `build_cv` and `build_letter` refuse their factual mistakes; the reviewer always runs on Opus, because it is the only check of meaning.

Each document gets at most two reviews, and the reviewer labels every point `content` (wrong meaning, unsupported claim, contradiction with the posting) or `style`. Only content points still open after the second review start a third and last round, in which each such line is deleted or put back into its source's own words. If 3 or more style points are still open after the last review, the writer makes one polish pass on only those points (rewording, reordering or cutting; no new fact, source or item), checked again by the validator but not reviewed; you are told which points it applied. Fewer style points are shown to you as suggestions.

A writer that `build_cv` or `build_letter` refuses is called again with the exact errors, at most twice more per document, before `/apply` stops and shows them. A step that returns nothing (a tool failed) stops the run with what came back, instead of waiting.

**Who writes the Sheet.** `/apply` and `/find` never write it. `/apply` ends with a ready-made tracker row; the JOB SEARCH chat records "Applied" once you say you applied and the confirmation email arrives. The `add_application` tool stays (tested) but no command calls it.

`/apply` also takes an optional screen block after the link (`Screen:`, `Site:`, `Must show:`, `Suggested projects:`, `Avoid:`). These are hints for the writers and for Indeed or not; no fact comes from them, every line still cites the profile, and a hint that conflicts with the profile is named and ignored.

Agents never copy a posting or a document to each other. Every accepted `build_cv` or `build_letter` call (dry run too) saves the document in a temp-folder store and returns a `docId` made from its content; agents pass ids and read with `get_document` and `get_posting`. Before writing files, `/apply` checks that the copy it sends gives the same `docId` as the one you saw.

The reviewer is separate because a writer tends to agree with its own wording. It sees the posting and the document, not the writer's reasons, and it cannot build or change anything.

`build_cv` and `build_letter` stay the final gate: whatever the agents say, a CV or letter with an unsourced line, an invented number or a forbidden term is never written. The agents' judgement is not covered by the tests, so read both before you send them.

The agents live in `.claude/agents/` and the command in `.claude/commands/`. They expect the server to be registered as `job-tracker`.

## Privacy and security

- With the `.xlsx` store the tracker never leaves your computer (or your sync folder), and no account is involved.
- With the Google store the service account has no project roles; its only access is the one sheet you share with it.
- Keys, rules, profile and `.env` files are ignored by git, and the repo has GitHub push protection on.
- CVs and letters are written outside the repo by default, and git ignores `.docx`, `.pdf`, `*_CV_*` and `*_Cover_Letter_*` files.
- With the Google store the server talks only to Google (to sign in with the key and to call the Sheets API); with the `.xlsx` store it makes no network calls. It logs to stderr and sends your data nowhere else.

## Building from another machine

`dist/cli.mjs` is `init`, `build_cv` and `build_letter` in one committed file (about 4.9 MB, most of it exceljs and the fonts): the same schema, checks, renderers and page count, with no Sheet access and no Google credentials. It needs only Node 22 or later, not `npm install`, so a sandbox that can reach GitHub can use it:

```sh
git clone https://github.com/yuhnmtype/job-tracker-mcp.git
node job-tracker-mcp/dist/cli.mjs build-cv --profile /path/to/profile.md --doc cv.json --dry-run
node job-tracker-mcp/dist/cli.mjs build-cv --profile /path/to/profile.md --doc cv.json --out ./out
node job-tracker-mcp/dist/cli.mjs build-letter --profile /path/to/profile.md --doc letter.json --keywords "Python,SQL"
```

- `--doc` is the document as `get_document` stores it (a CV; or `{letter, employerFacts}`), or a whole `build_cv` / `build_letter` input. `--keywords` and `--max-pages` are the tools' `jobKeywords` and `maxPages`.
- Exit 0: valid (or written). Exit 1: refused, with the same message the tool gives. Exit 2: bad arguments or an unreadable file.
- The profile is yours and stays outside the repo: keep one copy (for example in a synced folder) and pass its path. Nothing private is in the repo.
- Try it with the examples: `node dist/cli.mjs build-cv --profile profile.example.md --doc examples/part-time-cv.example.json --dry-run`.
- After changing `src/`, run `npm run build:cli` and commit `dist/cli.mjs`; `npm run verify` and CI fail when it differs from a fresh build.

## Development

```sh
npm test                 # node:test via tsx, runs on Windows too
npm run typecheck
npm run verify           # all of the above, a stdio smoke test and, with a private config, read-only checks on real data
SHEET_ID=... GOOGLE_APPLICATION_CREDENTIALS=... npm run inspect   # MCP Inspector, call tools by hand
```

The live part of `npm run verify` needs a private JSON file, `../job-tracker-private/verify.json` or the path in `JOB_TRACKER_VERIFY`, with `sheetId`, `credentials`, `rules`, `profile` and `acceptance` (example postings with the expected verdicts); without it those checks are skipped. It never writes to the sheet.

`npm run verify` also fails when the suite has been weakened: fewer unit tests than `test/verify-baseline.json` records, a check named there that did not run, or a skipped, focused or to-do test. New tests and checks are fine. `npm run verify:baseline` rewrites the baseline, but only from a run that already passes against it, so it can only go up.

CI runs typecheck and tests on Ubuntu and Windows with Node 22 and 24 on every push. Dependabot proposes grouped dependency updates weekly, and CodeQL scans the code.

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
  rank/                 pure ranking engine behind rank_postings
  cv/                   CV schema, provenance validator, letters, renderers and file output behind build_cv and build_letter
  tools/                one file per tool + shared helpers
test/                   one test file per module, synthetic fixtures only
```

## Limitations

- The Google store needs a service account (or Application Default Credentials with the Sheets scope); there is no browser sign-in flow yet. The `.xlsx` store needs nothing.
- The `.xlsx` store is one file, one writer: close it in Excel before a tool writes, and don't edit it elsewhere at the same moment (see the quick start).
- Dates like `29 Oct` get the nearest year to today, because the sheet does not store one.
- `mark_applied` inserts the new row before deleting the old one, so a failure in between leaves a duplicate, never a lost row.
- `check_red_flags` is only as good as the facts it is given; it cannot look up a commute time.
- The placement-pay note reflects the gov.uk rule that a required course placement of up to one year is exempt from the minimum wage. It is a prompt to check, not legal advice.
- `match_profile` is keyword matching, not understanding, and the profile is only as honest as you make it.
- The PDF font covers Latin (Vietnamese included), Greek and Cyrillic. Other characters, such as CJK or emoji, are simplified in the PDF (you get a warning); the `.docx` and `.txt` keep them.
- The server runs locally over stdio. Cloud scheduled tasks cannot use a server registered with `claude mcp add`.

## Roadmap

What changed in each version from 0.9.2 on, and why, is in [CHANGELOG.md](CHANGELOG.md).

- **v0.4.2** (done): CI, safer profile parsing and matching, short placements flagged as a fallback, every write tool tested on a real sheet.
- **v0.4.3** (done): `list_applications`, dry-run previews that show the exact cell text, clearer notes when a company moves from watching.
- **v0.4.4** (done): fixes from running v0.4.3 on the real tracker: `SKIP` in the Status column is respected, date rows typed under the watching list are not read as companies, and a warning when moving a company that already has an application.
- **v0.5** (done): `rank_postings` and the `/rank` command, one explained score combining `check_red_flags` and `match_profile`; a warning when an Overview formula stops short of the last application.
- **v0.5.1** (done): word forms in keyword matching, soft skills shown but never scored.
- **v0.6a** (done, released as 0.6.0): `build_cv`, a CV builder that refuses claims not in the profile and writes `.docx`, PDF and plain text from one structured CV.
- **v0.6.1** (done): `npm run verify`, whole-word matching for fields such as marketing, and headlines that may use the Target section.
- **v0.6.2** (done): stricter headline sources, and no leadership verbs the sources do not use.
- **v0.6b** (done, released as 0.6.3): a writer sub-agent, an independent reviewer sub-agent and the `/apply` command.
- **v0.6.4** (done): tag-only skills are refused, and a denied "Never claim" term is allowed.
- **v0.6c** (done, released as 0.7.0): `build_letter`, and a cover letter or Indeed message in `/apply`, under the same rules as the CV.
- **v0.7.1** (done): every skill named must be in the cited text, the PDF's real page count, and a third review round only for content.
- **v0.7.2** (done): a model for each sub-agent, writers on Sonnet and the reviewer on Opus.
- **v0.7.3** (done): text passed to agents verbatim, a warning for a nearly empty last CV page, and AI-assisted work never written as a bare "Built".
- **v0.7.4** (done): "directed" only where the source says it, and every build call counts toward the writers' limit.
- **v0.7.5** (done): the CV writer chooses items by what the work did and aims for one page, /apply ends with a short read-before-sending list, and `npm run verify` fails when tests or checks are weakened.
- **v0.7.6** (done): a letter may name the job by a part of its title ("the Data Analysis & Automation Internship"), `build_cv` warns when the CV leaves out an Experience item, and /apply asks "Indeed or not?" only when the source is unknown.
- **v0.7.7** (done): documents and the posting passed between agents by id, HTML entities such as `&amp;` decoded in all incoming text, and a last review round that only deletes a line or restores its source's wording.
- **v0.7.8** (done): the CV in the General CV layout with a title line and fixed section order, one honest gap sentence allowed in a cover letter, and the document store safe when two builds save the same document at once.
- **v0.9.0** (done): `/find` and `list_triage`: the Triage tab read by header, duplicates set apart, job pages read for the top 10 only, and a title-only posting never ranked OK.
- **v0.9.1** (done): a page that says the job expired or is not accepting applications makes it `CLOSED`, never ranked; /find reads past rows with no link until 5 jobs are confirmed open; tracking links retried in their plain form; hours and alert brackets ignored in duplicate checks.
- **v0.9.2** (done): the rules match the Job Search Hub: pay floor = max(personal minimum, legal minimum by age on the date), part-time hard blockers, a read part-time JD with no hours or pay is skipped; /apply no longer writes the Sheet and takes screen notes as hints.
- **v0.9.3** (done): `dist/cli.mjs`, a one-file CLI for `build_cv` and `build_letter` so the JOB SEARCH chat builds part-time CVs with the same code; an availability line; the PDF records what built it.
- **v0.9.4** (done): the PDF embeds Liberation Sans (same line breaks as before, real text extraction), so it is about 20 KB; `build_cv` and `build_letter` refuse a PDF under 8 KB, with no padding.
- **v0.9.5** (done): local-first tracker: a `.xlsx` file by default (`init` creates it, no account), Google Sheets optional via `SHEET_ID`; the server starts with no tracker and only the tracker tools say so.
- **v0.9.6** (done): from the first real run compared with a hand-made CV: writer retry on refusal, one polish pass for open style points, a Profile and title from the job title's key words, a letter that uses the CV's examples, a profile cache for an offline drive, vendor aliases in `match_profile`, and a placement commute as a note. Details and reasons in [CHANGELOG.md](CHANGELOG.md).
- **v0.8** (next): a Listings tab for postings you are watching, and a check against the UK register of licensed visa sponsors.
- **Later**: interview preparation, suggesting tracker updates from Gmail, packaging as a Claude plugin.

## Acknowledgements

The overall workflow (profile → find → rank → apply → track) is inspired by [ai-job-search](https://github.com/ai-job-search-dev/ai-job-search) (MIT). This project shares no code with it; it focuses on UK rules, a spreadsheet as the tracker, and tested, deterministic checks.

## License

[MIT](LICENSE)
