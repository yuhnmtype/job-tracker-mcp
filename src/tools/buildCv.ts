import type { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod/v4";
import { CV_FORMATS, writeCvFiles, type CvFormat } from "../cv/output.ts";
import { renderDocx } from "../cv/render/docx.ts";
import { renderPdf, unsupportedInPdf } from "../cv/render/pdf.ts";
import { renderTxt } from "../cv/render/txt.ts";
import { cvStats, resolveCv, type ResolvedCv } from "../cv/resolve.ts";
import { cvSchema } from "../cv/schema.ts";
import { validateCv, type Issue } from "../cv/validate.ts";
import { guard, type Deps, type Outcome } from "./shared.ts";

export const buildCvInput = z.object({
  cv: cvSchema,
  formats: z.array(z.enum(CV_FORMATS)).min(1).default([...CV_FORMATS]).describe("Which files to write"),
  jobKeywords: z
    .array(z.string().min(1))
    .max(60)
    .optional()
    .describe("The posting's keywords, as given to match_profile. A CV text using one with no evidence in the profile is refused"),
  dryRun: z.boolean().default(false).describe("Validate and return the plain-text CV without writing any file"),
});

const RENDER: Record<CvFormat, (cv: ResolvedCv) => string | Promise<Buffer>> = { docx: renderDocx, pdf: renderPdf, txt: renderTxt };

const list = (issues: Issue[]) => issues.map((i) => `  - [${i.where}] ${i.message}`);

export async function runBuildCv(deps: Deps, raw: z.input<typeof buildCvInput>): Promise<Outcome> {
  const input = buildCvInput.parse(raw);
  const { profile, source } = await deps.loadProfile();
  const { company, role } = input.cv.target;

  const { errors, warnings } = validateCv(input.cv, profile, input.jobKeywords);
  if (errors.length > 0) {
    const lines = [`CV refused: ${errors.length} error(s). No files were written.`, ...list(errors)];
    if (warnings.length > 0) lines.push("", `Warnings (${warnings.length}):`, ...list(warnings));
    lines.push("", `Fix the text or cite the right source; do not add facts to make it pass. Profile: ${source}.`);
    return { ok: false, text: lines.join("\n") };
  }

  const cv = resolveCv(input.cv, profile);
  const text = renderTxt(cv);
  const formats = [...new Set(input.formats)];
  const odd = formats.includes("pdf") ? unsupportedInPdf(text) : [];
  if (odd.length > 0) warnings.push({ where: "pdf", message: `The PDF font cannot show ${odd.join(" ")}; they are simplified there.` });

  const report = [
    `Words: ${cvStats(input.cv, profile).words}.`,
    ...(warnings.length > 0 ? [`Warnings (${warnings.length}):`, ...list(warnings)] : ["No warnings."]),
    "The check covers sources, numbers, forbidden terms, tag-only skills and leadership verbs, not meaning: read the CV before sending it.",
  ];
  if (input.dryRun) {
    return { ok: true, text: [`DRY RUN: CV for ${company} / ${role} is valid. Nothing was written.`, "", text, ...report].join("\n") };
  }

  // Render everything before writing, so a failed renderer leaves no half set behind.
  const files = await Promise.all(formats.map(async (format) => ({ format, data: await RENDER[format](cv) })));
  const paths = await writeCvFiles(deps.cvDir(), { name: cv.name, company, date: deps.today() }, files);
  return { ok: true, text: [`CV for ${company} / ${role} written:`, ...paths.map((p) => `  ${p}`), "", ...report].join("\n") };
}

export function registerBuildCv(server: McpServer, deps: Deps): void {
  server.registerTool(
    "build_cv",
    {
      description:
        "Validate a tailored CV against the user's master profile and write it as .docx, .pdf and .txt. Run match_profile first to choose the items, and get_profile for the ids. Cite the source ids for every bullet and line: you may select, shorten and reword, but never add a fact, number, date or skill the cited sources do not state, never name a skill the cited sources only carry as a #tag, and never say led, managed, owned or similar unless they do. Titles, organisations, dates, links and contact details are copied from the profile by id. Any error means no file is written; fix the text, never the facts. Pass the posting's keywords as jobKeywords, and use dryRun: true to preview. Never overwrites an existing CV.",
      inputSchema: buildCvInput,
    },
    (input) => guard(() => runBuildCv(deps, input))
  );
}
