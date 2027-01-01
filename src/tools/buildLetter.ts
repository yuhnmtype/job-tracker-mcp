import type { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod/v4";
import { letterSchema, letterWords, resolveLetter, validateLetter } from "../cv/letter.ts";
import { writeCvFiles } from "../cv/output.ts";
import { renderLetterDocx } from "../cv/render/docx.ts";
import { pdfTooSmall, renderLetterPdf, unsupportedInPdf } from "../cv/render/pdf.ts";
import { renderLetterBody, renderLetterTxt } from "../cv/render/txt.ts";
import { decodeDeep, saveDoc } from "../cv/store.ts";
import { jobKeywordsInput } from "./buildCv.ts";
import { guard, refusal, type BuildDeps, type Outcome } from "./shared.ts";

export const buildLetterInput = z.object({
  letter: letterSchema,
  employerFacts: z
    .array(z.string().trim().min(1))
    .max(30)
    .default([])
    .describe("Everything the letter says about the employer, quoted from the posting text. Never from memory or a guess. A number or a recipient's name must be in here"),
  jobKeywords: jobKeywordsInput,
  dryRun: z.boolean().default(false).describe("Validate and return the text without writing any file"),
});

export async function runBuildLetter(deps: BuildDeps, raw: z.input<typeof buildLetterInput>): Promise<Outcome> {
  const input = buildLetterInput.parse(raw);
  const { jobKeywords, dryRun } = input;
  const { letter: doc, employerFacts } = decodeDeep({ letter: input.letter, employerFacts: input.employerFacts });
  const { profile, source } = await deps.loadProfile();
  const { company, role } = doc.target;

  const errors = validateLetter(doc, profile, employerFacts, jobKeywords);
  if (errors.length > 0) return refusal("Letter", errors, [], source);

  const resolved = resolveLetter(doc, profile);
  const report = [
    `Words: ${letterWords(doc)}.`,
    "The check covers sources, numbers, forbidden terms, unsourced skills and leadership verbs, not meaning: read it before sending it.",
  ];
  if (doc.kind === "indeed-message") {
    const body = renderLetterBody(resolved);
    report.unshift(`docId: ${await saveDoc(deps.docDir(), { kind: "indeed-message", document: { letter: doc, employerFacts }, text: body, report: report.join("\n") })} (get_document reads it back)`);
    return { ok: true, text: [`Indeed message for ${company} / ${role} is valid. No file is written for a message.`, "", body, ...report].join("\n") };
  }

  const txt = renderLetterTxt(resolved);
  const odd = unsupportedInPdf(txt);
  if (odd.length > 0) report.unshift(`Warning: the PDF font cannot show ${odd.join(" ")}; they are simplified there.`);
  const pdf = await renderLetterPdf(resolved, deps.generator);
  if (pdf.pages > 1) {
    const message = `The PDF has ${pdf.pages} A4 pages; the limit is 1. Use fewer or shorter paragraphs.`;
    return refusal("Letter", [{ where: "length", message }], [], source);
  }
  const small = pdfTooSmall(pdf);
  if (small) return refusal("Letter", [small], [], source);
  report.unshift(`PDF pages: ${pdf.pages}.`);
  report.unshift(`docId: ${await saveDoc(deps.docDir(), { kind: "cover-letter", document: { letter: doc, employerFacts }, text: txt, pages: pdf.pages, report: report.join("\n") })} (get_document reads it back)`);
  if (dryRun) {
    return { ok: true, text: [`DRY RUN: cover letter for ${company} / ${role} is valid. Nothing was written.`, "", txt, ...report].join("\n") };
  }
  const paths = await writeCvFiles(deps.cvDir(), { name: resolved.name, kind: "Cover_Letter", company, date: deps.today() }, [
    { format: "docx", data: await renderLetterDocx(resolved) },
    { format: "pdf", data: pdf.data },
    { format: "txt", data: txt },
  ]);
  return { ok: true, text: [`Cover letter for ${company} / ${role} written:`, ...paths.map((p) => `  ${p}`), "", ...report].join("\n") };
}

export function registerBuildLetter(server: McpServer, deps: BuildDeps): void {
  server.registerTool(
    "build_letter",
    {
      description:
        "Validate a cover letter or a short Indeed message against the user's master profile, by the same rules as build_cv: every paragraph cites profile ids, and no fact, number, skill, leadership verb or \"Never claim\" term may go beyond them. Say something about the employer only when it is quoted in employerFacts, taken from the posting. A cover letter (250-400 words, one A4 page) is written as .docx, .pdf and .txt next to the CV; an Indeed message (60-120 words) is returned as text only. Any error means no file is written; fix the text, never the facts. A cover letter may carry one gap sentence (gap: keyword and sentence) about a required job keyword the profile has no evidence for: one sentence of at most 30 words that says it is not yet used or is being learned; refused in an Indeed message and for any claim. Use dryRun: true to preview. Never overwrites an existing letter.",
      inputSchema: buildLetterInput,
    },
    (input) => guard(() => runBuildLetter(deps, input))
  );
}
