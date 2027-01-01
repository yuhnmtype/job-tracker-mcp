import type { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod/v4";
import { CV_FORMATS, writeCvFiles } from "../cv/output.ts";
import { renderDocx } from "../cv/render/docx.ts";
import { pdfTooSmall, renderPdf, unsupportedInPdf } from "../cv/render/pdf.ts";
import { renderTxt } from "../cv/render/txt.ts";
import { countWords, resolveCv } from "../cv/resolve.ts";
import { cvSchema } from "../cv/schema.ts";
import { decodeDeep, saveDoc } from "../cv/store.ts";
import { validateCv } from "../cv/validate.ts";
import { guard, listIssues, refusal, type BuildDeps, type Outcome } from "./shared.ts";

/** A page holds about 60 body lines; under 10 (a sixth) reads as a spill, not a page: one short section or its tail. */
const SPARSE_LINES = 10;

export const jobKeywordsInput = z
  .array(z.string().min(1))
  .max(60)
  .optional()
  .describe("The posting's keywords, as given to match_profile. A text using one with no evidence in the profile is refused");

export const buildCvInput = z.object({
  cv: cvSchema,
  formats: z.array(z.enum(CV_FORMATS)).min(1).default([...CV_FORMATS]).describe("Which files to write"),
  jobKeywords: jobKeywordsInput,
  maxPages: z
    .number()
    .int()
    .min(1)
    .max(2)
    .optional()
    .describe("Refuse a CV whose PDF is longer: 1 for a one-page CV, 2 for an Indeed application. Left out, a CV over 2 pages only gets a warning"),
  dryRun: z.boolean().default(false).describe("Validate and return the plain-text CV without writing any file"),
});

export async function runBuildCv(deps: BuildDeps, raw: z.input<typeof buildCvInput>): Promise<Outcome> {
  const input = buildCvInput.parse(raw);
  const { profile, source } = await deps.loadProfile();
  const doc = decodeDeep(input.cv);
  const { company, role } = doc.target;

  const { errors, warnings } = validateCv(doc, profile, input.jobKeywords);
  if (errors.length > 0) return refusal("CV", errors, warnings, source);

  // Paid work is the evidence a first CV most lacks: every Experience item stays, if only as one line.
  const cites = new Set(
    doc.sections
      .flatMap((s) => [...s.items.flatMap((it) => [it.ref, ...it.bullets.flatMap((b) => b.sources)]), ...s.lines.flatMap((l) => l.sources)])
      .map((id) => id.split("#")[0]!)
  );
  for (const it of profile.sections.filter((s) => s.key.includes("experience")).flatMap((s) => s.items)) {
    if (!cites.has(it.id)) {
      warnings.push({ where: "experience", message: `Experience item ${[it.title, it.org].filter(Boolean).join(" | ")} is not in the CV; add it, with one line if space is short.` });
    }
  }

  const cv = resolveCv(doc, profile);
  const text = renderTxt(cv);
  const formats = [...new Set(input.formats)];
  const odd = formats.includes("pdf") ? unsupportedInPdf(text) : [];
  if (odd.length > 0) warnings.push({ where: "pdf", message: `The PDF font cannot show ${odd.join(" ")}; they are simplified there.` });

  const pdf = await renderPdf(cv, deps.generator);
  const small = formats.includes("pdf") ? pdfTooSmall(pdf) : null;
  if (small) return refusal("CV", [small], warnings, source);
  if (pdf.pages > (input.maxPages ?? 2)) {
    const issue = { where: "length", message: `The PDF has ${pdf.pages} A4 pages; the limit is ${input.maxPages ?? 2}. Shorten or drop the least relevant lines.` };
    if (input.maxPages !== undefined) return refusal("CV", [issue], warnings, source);
    warnings.push(issue);
  }
  if (pdf.pages > 1 && pdf.lastPageLines < SPARSE_LINES) {
    const n = pdf.pages;
    warnings.push({ where: "length", message: `Page ${n} holds only about ${pdf.lastPageLines} lines; cut to ${n - 1} page${n - 1 > 1 ? "s" : ""} (drop the least relevant lines) or fill it.` });
  }

  const report = [
    `Words: ${countWords(text)}. PDF pages: ${pdf.pages}. Last page: about ${pdf.lastPageLines} lines.`,
    ...(warnings.length > 0 ? [`Warnings (${warnings.length}):`, ...listIssues(warnings)] : ["No warnings."]),
    "The check covers sources, numbers, forbidden terms, unsourced skills and leadership verbs, not meaning: read the CV before sending it.",
  ];
  const docId = await saveDoc(deps.docDir(), { kind: "cv", document: doc, text, pages: pdf.pages, lastPageLines: pdf.lastPageLines, report: report.join("\n") });
  report.unshift(`docId: ${docId} (get_document reads it back)`);
  if (input.dryRun) {
    return { ok: true, text: [`DRY RUN: CV for ${company} / ${role} is valid. Nothing was written.`, "", text, ...report].join("\n") };
  }

  // Render everything before writing, so a failed renderer leaves no half set behind.
  const files = await Promise.all(formats.map(async (format) => ({ format, data: format === "pdf" ? pdf.data : format === "docx" ? await renderDocx(cv) : text })));
  const paths = await writeCvFiles(deps.cvDir(), { name: cv.name, kind: "CV", company, date: deps.today() }, files);
  return { ok: true, text: [`CV for ${company} / ${role} written:`, ...paths.map((p) => `  ${p}`), "", ...report].join("\n") };
}

export function registerBuildCv(server: McpServer, deps: BuildDeps): void {
  server.registerTool(
    "build_cv",
    {
      description:
        "Validate a tailored CV against the user's master profile and write it as .docx, .pdf and .txt. Run match_profile first to choose the items, and get_profile for the ids. Cite the source ids for every bullet and line: you may select, shorten and reword, but never add a fact, number, date or skill the cited sources do not state, never name a skill the text of the cited sources does not name (a #tag is not text), and never say led, managed, owned or similar unless they do. Titles, organisations, dates, links and contact details are copied from the profile by id. Any error means no file is written; fix the text, never the facts. Pass the posting's keywords as jobKeywords, and use dryRun: true to preview. Never overwrites an existing CV.",
      inputSchema: buildCvInput,
    },
    (input) => guard(() => runBuildCv(deps, input))
  );
}
