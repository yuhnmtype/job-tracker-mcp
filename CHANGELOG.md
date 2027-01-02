# Changelog

What changed in each version, newest first, and why. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/);
versions follow [Semantic Versioning](https://semver.org/).

## [0.9.6] - 2027-01-01

**Why:** the first real end-to-end run (a placement JD) was compared with a CV and letter made by hand for the same job.

### Added
- `/apply` retries a writer that `build_cv` or `build_letter` refused, passing back the exact errors (at most 2 extra
  attempts per document), and stops on a step that returns nothing instead of waiting.
- One polish pass after the last review when 3 or more `[style]` points are open. The validator checks it again; it
  adds no fact, and the reviews stay at most 3.
- A last-good copy of the profile in the temp folder. When the profile cannot be read (a sync drive offline), tools use
  the copy and start every answer with a warning that gives the copy's date. With no copy, the error stands.
- `match_profile` counts a vendor or practice through the product the profile names (Claude Code for Anthropic, GitHub
  Actions for CI), shown as "via alias". It works one way only, and never in the CV validator.
- `check_red_flags` with a `postingId` reads the saved posting for two generic things seen in real postings: wording
  that limits AI use in applications ("own work", "in your own words", AI-use guidelines) is a CAUTION with a note,
  never SKIP; lines that say what the CV must include (grades, A Levels, UCAS, modules) go to the CV writer, and an
  item the profile has no source for is shown as a gap to fill in, never invented.

### Changed
- The CV title and Profile use the job title's own key words where the profile supports them. The Profile has 2 or 3
  sentences: the role sought, the start and length when they agree, and one or two concrete strengths. The reviewer
  labels a generic headline `[content]`.
- The letter's main examples must be on the final CV; the reviewer labels a mismatch `[content]`. The reason for
  wanting the role must be tied to the posting.
- For a placement, a commute over the daily limit is a note ("likely relocation"), never CAUTION or SKIP on its own.
  Part-time keeps the limit.

## [0.9.5] - 2027-01-01

**Why:** user feedback: someone without a Google Cloud project could not use the tool at all.

### Added
- A local `.xlsx` tracker by default. `node dist/cli.mjs init --data <file.xlsx>` creates it. Writes are atomic, refused
  while Excel holds the file, and refused when the file changed since it was read.
- `JOB_TRACKER_STORE` (`xlsx`, `google` or `none`) with a store registry; Google Sheets becomes optional.

### Changed
- The server starts with no tracker; only the six tracker tools say that none is set up.

## [0.9.4] - 2027-01-01

**Why:** upload portals may refuse tiny files, and the PDFs were about 2 KB.

### Changed
- PDFs embed Liberation Sans, with the same line breaks as before and real text extraction, so a CV is about 20 KB.
  `build_cv` and `build_letter` refuse a PDF under 8 KB, with no padding.

## [0.9.3] - 2027-01-01

**Why:** to build CVs from another machine with the same checks.

### Added
- `dist/cli.mjs`, a one-file CLI for `build_cv` and `build_letter` with the same checks and renderers; an availability
  line for part-time CVs; PDFs record what built them.

## [0.9.2] - 2027-01-01

**Why:** the pay floor and the part-time limits were out of date against the job-search hub.

### Changed
- Pay floor = the higher of a personal minimum and the legal minimum for the age band on the date. Part-time hard
  blockers apply. A part-time JD that was read but states no hours or pay is skipped. `/apply` no longer writes the Sheet.

## Earlier versions

See the [Roadmap](README.md#roadmap) in the README, which lists every version up to 0.9.1 with what it did.
