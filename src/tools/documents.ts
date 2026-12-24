import type { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod/v4";
import { decodeEntities } from "../cv/schema.ts";
import { loadDoc, saveDoc, type StoredDoc } from "../cv/store.ts";
import { guard, type Deps, type Outcome } from "./shared.ts";

export const getDocumentInput = z.object({ docId: z.string().trim().describe('The docId build_cv or build_letter returned, e.g. "cv-1a2b3c4d5e6f"') });
export const savePostingInput = z.object({ text: z.string().trim().min(1).describe("The whole posting text, as the user gave it") });
export const getPostingInput = z.object({ postingId: z.string().trim().describe('The postingId save_posting returned, e.g. "posting-1a2b3c4d5e6f"') });

const unknown = (id: string): Outcome => ({ ok: false, text: `Unknown id "${id}". Use the id exactly as the tool returned it; nothing else is stored.` });

/** The stored JSON first (to revise and send back), then the plain text (to read), then the build report. All exactly as stored. */
export async function runGetDocument(deps: Deps, raw: z.input<typeof getDocumentInput>): Promise<Outcome> {
  const { docId } = getDocumentInput.parse(raw);
  const doc = await loadDoc(deps.docDir(), docId);
  if (!doc || doc.kind === "posting") return unknown(docId);
  const pages = doc.pages === undefined ? "" : ` PDF pages: ${doc.pages}.${doc.lastPageLines === undefined ? "" : ` Last page: about ${doc.lastPageLines} lines.`}`;
  const report = doc.report === undefined ? [] : ["", "Report:", doc.report];
  return { ok: true, text: [`docId: ${doc.id} (${doc.kind}).${pages}`, "", "JSON:", JSON.stringify(doc.document, null, 2), "", "Text:", doc.text, ...report].join("\n") };
}

export async function runSavePosting(deps: Deps, raw: z.input<typeof savePostingInput>): Promise<Outcome> {
  const text = decodeEntities(savePostingInput.parse(raw).text);
  const id = await saveDoc(deps.docDir(), { kind: "posting", document: { text }, text });
  return { ok: true, text: `postingId: ${id} (get_posting reads it back; ${text.length} characters saved)` };
}

export async function runGetPosting(deps: Deps, raw: z.input<typeof getPostingInput>): Promise<Outcome> {
  const { postingId } = getPostingInput.parse(raw);
  const doc: StoredDoc | undefined = await loadDoc(deps.docDir(), postingId);
  if (doc?.kind !== "posting") return unknown(postingId);
  return { ok: true, text: [`postingId: ${doc.id}`, "", doc.text].join("\n") };
}

export function registerDocuments(server: McpServer, deps: Deps): void {
  server.registerTool(
    "get_document",
    {
      description:
        "Read-only. Return a CV or letter that build_cv or build_letter accepted, by its docId: the JSON exactly as accepted (a CV's `cv`; a letter's `letter` and `employerFacts`: revise it and send it back), its plain text, and the build report (pages, warnings). Pass docIds between agents instead of copying documents.",
      inputSchema: getDocumentInput,
    },
    (input) => guard(() => runGetDocument(deps, input))
  );
  server.registerTool(
    "save_posting",
    {
      description: "Save a job posting's text once and get a postingId, so agents read it with get_posting instead of copying it. Writes only a temp file; the same text always gets the same id.",
      inputSchema: savePostingInput,
    },
    (input) => guard(() => runSavePosting(deps, input))
  );
  server.registerTool(
    "get_posting",
    {
      description: "Read-only. Return a posting's text exactly as save_posting stored it.",
      inputSchema: getPostingInput,
    },
    (input) => guard(() => runGetPosting(deps, input))
  );
}
