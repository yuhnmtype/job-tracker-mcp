import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { MIN_PDF_BYTES, pdfTooSmall, renderLetterPdf, renderPdf } from "../src/cv/render/pdf.ts";
import { contactOf } from "../src/cv/resolve.ts";
import { loadProfile } from "../src/profile/load.ts";
import { runBuildCv } from "../src/tools/buildCv.ts";
import { LAYOUT_CV, LAYOUT_LETTER } from "./fixtures/pdfLayout.ts";
import { pdfLines } from "./helpers/pdfLines.ts";

// Rendered by v0.9.3 (built-in Helvetica) from the same LAYOUT_CV and LAYOUT_LETTER; see test/fixtures/pdfLayout.ts.
const V093 = JSON.parse(await readFile(new URL("./fixtures/pdf-lines-v0.9.3.json", import.meta.url), "utf8")) as Record<"cv" | "letter", { pages: number; lines: string[] }>;

const embedsFonts = (pdf: Buffer) => {
  const s = pdf.toString("latin1");
  assert.match(s, /\/FontFile2/, "an embedded TrueType font");
  assert.match(s, /\/BaseFont \/[A-Z]{6}\+LiberationSans\b/, "the regular subset");
  assert.match(s, /\/ToUnicode/, "a ToUnicode map for text extraction");
  assert.doesNotMatch(s, /\/BaseFont \/Helvetica/, "no built-in Helvetica");
};

describe("PDF fonts and size", () => {
  let dir: string;
  before(async () => void (dir = await mkdtemp(join(tmpdir(), "jt-pdf-"))));
  after(() => rm(dir, { recursive: true, force: true }));

  it("builds the example part-time CV as a PDF of at least MIN_PDF_BYTES with embedded fonts", async () => {
    const example = JSON.parse(await readFile("examples/part-time-cv.example.json", "utf8"));
    const deps = { loadProfile: () => loadProfile("profile.example.md"), cvDir: () => dir, docDir: () => join(dir, "docs"), today: () => "2027-01-02" };
    const out = await runBuildCv(deps, { cv: example, formats: ["pdf"] });
    assert.equal(out.ok, true, out.text);
    const file = (await readdir(dir, { recursive: true })).find((f) => f.endsWith(".pdf"))!;
    const pdf = await readFile(join(dir, file));
    assert.ok(pdf.length >= MIN_PDF_BYTES, `${pdf.length} bytes`);
    embedsFonts(pdf);
  });

  it("renders a letter with the example profile's name and contact at least MIN_PDF_BYTES, fonts embedded", async () => {
    const { name, line } = contactOf((await loadProfile("profile.example.md")).profile);
    const pdf = await renderLetterPdf({ ...LAYOUT_LETTER, name, contact: line });
    assert.ok(pdf.data.length >= MIN_PDF_BYTES, `${pdf.data.length} bytes`);
    embedsFonts(pdf.data);
  });

  it("breaks every line where v0.9.3 did, on the same number of pages", async () => {
    for (const [kind, pdf] of [["cv", await renderPdf(LAYOUT_CV)], ["letter", await renderLetterPdf(LAYOUT_LETTER)]] as const) {
      assert.deepEqual(pdfLines(pdf.data), V093[kind].lines, kind);
      assert.equal(pdf.pages, V093[kind].pages, kind);
    }
    assert.equal(V093.cv.pages, 2, "the CV fixture crosses a page");
  });

  it("refuses a PDF under MIN_PDF_BYTES and accepts one at the limit", () => {
    const small = pdfTooSmall({ data: Buffer.alloc(2398) });
    assert.equal(small?.where, "pdf");
    assert.match(small!.message, /The PDF is 2398 bytes, under 8192: upload portals may refuse it as too small\..*Do not pad the document\./);
    assert.equal(pdfTooSmall({ data: Buffer.alloc(MIN_PDF_BYTES) }), null);
    assert.equal(MIN_PDF_BYTES, 8192);
  });
});
