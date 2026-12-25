import { createHash, randomBytes } from "node:crypto";
import { link, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { decodeEntities } from "./schema.ts";

/**
 * Documents by id, so agents pass "cv-1a2b3c4d5e6f" instead of copying text (copies were damaged three runs in a row).
 * One JSON file per id in the OS temp folder: every server process an agent starts sees the same store.
 */
export const KINDS = ["cv", "cover-letter", "indeed-message", "posting"] as const;
export type DocKind = (typeof KINDS)[number];

export interface StoredDoc {
  id: string;
  kind: DocKind;
  /** The document as accepted: a CV's `cv`, a letter's `{ letter, employerFacts }`, a posting's `{ text }`. */
  document: unknown;
  /** The plain text as build_cv / build_letter rendered it, or the posting text. */
  text: string;
  pages?: number;
  lastPageLines?: number;
  /** The checks' report as the build tool gave it: words, pages, warnings. */
  report?: string;
}

export const defaultDocDir = (): string => join(tmpdir(), "job-tracker-mcp-docs");

const ID = new RegExp(`^(?:${KINDS.join("|")})-[0-9a-f]{12}$`);

/** Every string with HTML entities decoded: what a writer meant by "Analysis &amp; Automation". */
export const decodeDeep = <T>(value: T): T => JSON.parse(JSON.stringify(value), (_, v) => (typeof v === "string" ? decodeEntities(v) : v));

/** Move `from` over `to`. Windows refuses (EPERM, EBUSY) while another save moves its own file there, so try again. */
async function replace(from: string, to: string): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await rename(from, to);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (attempt >= 20 || (code !== "EPERM" && code !== "EBUSY" && code !== "EACCES")) throw err;
      await new Promise((r) => setTimeout(r, 5 * attempt));
    }
  }
}

/** Save and return the id. The id is a hash of the document, so saving the same document twice is harmless. */
export async function saveDoc(dir: string, entry: Omit<StoredDoc, "id">): Promise<string> {
  const id = `${entry.kind}-${createHash("sha256").update(JSON.stringify(entry.document)).digest("hex").slice(0, 12)}`;
  const data = JSON.stringify({ id, ...entry }, null, 2);
  await mkdir(dir, { recursive: true });
  // Write a temporary file and move it into place: a build saving the same document at the same moment never reads half a file.
  const file = join(dir, `${id}.json`);
  const tmp = `${file}.${process.pid}-${randomBytes(4).toString("hex")}.tmp`;
  await writeFile(tmp, data);
  try {
    try {
      await link(tmp, file); // creates the file only if it does not exist yet
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
      // Same id: never replace a different document (a 48-bit clash is not worth more than a refusal). The same document is
      // written again, so its text and report are the current build's, not an older version's.
      const old = JSON.parse(await readFile(file, "utf8")) as StoredDoc;
      if (JSON.stringify(old.document) !== JSON.stringify(entry.document)) throw new Error(`Document store: ${id} already holds a different document.`);
      await replace(tmp, file);
    }
  } finally {
    await rm(tmp, { force: true });
  }
  return id;
}

/** The stored document, or undefined for an id that is malformed or not in the store. */
export async function loadDoc(dir: string, id: string): Promise<StoredDoc | undefined> {
  if (!ID.test(id)) return undefined;
  try {
    return JSON.parse(await readFile(join(dir, `${id}.json`), "utf8")) as StoredDoc;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw err;
  }
}
