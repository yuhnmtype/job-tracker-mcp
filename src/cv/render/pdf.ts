import PDFDocument from "pdfkit";
import { toAscii } from "../../profile/parse.ts";
import type { ResolvedLetter } from "../letter.ts";
import type { ResolvedCv } from "../resolve.ts";

/** The characters the built-in PDF fonts can show (Windows-1252: Western European letters and common punctuation). */
const SUPPORTED = new Set(new TextDecoder("windows-1252").decode(Uint8Array.from({ length: 224 }, (_, i) => i + 32)));

/** Characters the PDF cannot show as written. They lose their accent ("ậ" -> "a") or become "?". */
export const unsupportedInPdf = (text: string): string[] => [...new Set(text)].filter((c) => c !== "\n" && !SUPPORTED.has(c));

// shortcut: no embedded font, so letters outside Windows-1252 are simplified; embed a licensed .ttf if a CV needs them.
const pdfText = (text: string): string => [...text].map((c) => (SUPPORTED.has(c) ? c : toAscii(c) || "?")).join("");

const MARGIN = 50;

/** An empty A4 page and the promise of the finished file. */
function open(title: string, author: string): { doc: PDFKit.PDFDocument; done: Promise<Buffer> } {
  const doc = new PDFDocument({ size: "A4", margin: MARGIN, lang: "en-GB", info: { Title: title, Author: author } });
  const done = new Promise<Buffer>((resolve, reject) => {
    const chunks: Buffer[] = [];
    doc.on("data", (c: Buffer) => chunks.push(c));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);
  });
  return { doc, done };
}

/** One page with the CV's fonts. A longer letter is refused. */
export async function renderLetterPdf(l: ResolvedLetter): Promise<Buffer> {
  const { doc, done } = open(`${l.name} cover letter`, l.name);
  let pages = 1;
  doc.on("pageAdded", () => pages++);
  doc.font("Helvetica-Bold").fontSize(18).text(pdfText(l.name));
  doc.font("Helvetica").fontSize(10.5);
  if (l.contact) doc.text(pdfText(l.contact));
  doc.moveDown(1.5);
  for (const text of [l.greeting, ...l.paragraphs, l.signOff]) doc.text(pdfText(text)).moveDown(0.8);
  doc.text(pdfText(l.name));
  doc.end();
  const pdf = await done;
  if (pages > 1) throw new Error(`The cover letter fills ${pages} A4 pages; the limit is one. Use fewer or shorter paragraphs. Nothing was written.`);
  return pdf;
}

/** PDF: A4, one column, built-in Helvetica, real text. */
export function renderPdf(cv: ResolvedCv): Promise<Buffer> {
  const { doc, done } = open(`${cv.name} CV`, cv.name);

  const regular = () => doc.font("Helvetica").fontSize(10.5);
  const bold = (size: number) => doc.font("Helvetica-Bold").fontSize(size);
  /** Start a new page when fewer than `height` points are left, so a heading is not stranded at the bottom. */
  const keep = (height: number) => {
    if (doc.y + height > doc.page.height - MARGIN) doc.addPage();
  };
  const bullet = (text: string) => {
    regular();
    keep(doc.currentLineHeight());
    const y = doc.y;
    doc.text("•", MARGIN + 4, y, { lineBreak: false });
    doc.text(pdfText(text), MARGIN + 14, y, { width: doc.page.width - 2 * MARGIN - 14 });
    doc.x = MARGIN;
    doc.moveDown(0.15);
  };

  bold(18).text(pdfText(cv.name));
  if (cv.contact) regular().text(pdfText(cv.contact));
  if (cv.headline) regular().moveDown(0.5).text(pdfText(cv.headline));
  for (const s of cv.sections) {
    keep(60);
    bold(12).moveDown(0.7).text(pdfText(s.heading)).moveDown(0.2);
    for (const it of s.items) {
      keep(40);
      bold(10.5).text(pdfText(it.title), { continued: it.details !== "" });
      if (it.details) regular().text(pdfText(` | ${it.details}`));
      doc.moveDown(0.15);
      it.bullets.forEach(bullet);
      doc.moveDown(0.25);
    }
    s.lines.forEach(bullet);
  }
  doc.end();
  return done;
}
