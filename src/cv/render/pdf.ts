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

export interface Pdf {
  data: Buffer;
  pages: number;
  /** About how many lines of body text the last page holds. */
  lastPageLines: number;
}

/** An empty A4 page, and `finish` to end it and get the file. */
function open(title: string, author: string): { doc: PDFKit.PDFDocument; finish: () => Promise<Pdf> } {
  const doc = new PDFDocument({ size: "A4", margin: MARGIN, lang: "en-GB", info: { Title: title, Author: author } });
  let pages = 1; // the first page exists before anyone can listen
  doc.on("pageAdded", () => pages++);
  const done = new Promise<Omit<Pdf, "lastPageLines">>((resolve, reject) => {
    const chunks: Buffer[] = [];
    doc.on("data", (c: Buffer) => chunks.push(c));
    doc.on("end", () => resolve({ data: Buffer.concat(chunks), pages }));
    doc.on("error", reject);
  });
  const finish = async (): Promise<Pdf> => {
    // Measured below the last word written, in body-text lines (10.5 pt Helvetica with its gap).
    const lastPageLines = Math.ceil((doc.y - MARGIN) / doc.font("Helvetica").fontSize(10.5).currentLineHeight(true));
    doc.end();
    return { ...(await done), lastPageLines };
  };
  return { doc, finish };
}

/** The same page and fonts as the CV. */
export function renderLetterPdf(l: ResolvedLetter): Promise<Pdf> {
  const { doc, finish } = open(`${l.name} cover letter`, l.name);
  doc.font("Helvetica-Bold").fontSize(18).text(pdfText(l.name));
  doc.font("Helvetica").fontSize(10.5);
  if (l.contact) doc.text(pdfText(l.contact));
  doc.moveDown(1.5);
  for (const text of [l.greeting, ...l.paragraphs, l.signOff]) doc.text(pdfText(text)).moveDown(0.8);
  doc.text(pdfText(l.name));
  return finish();
}

/** PDF: A4, one column, built-in Helvetica, real text. */
export function renderPdf(cv: ResolvedCv): Promise<Pdf> {
  const { doc, finish } = open(`${cv.name} CV`, cv.name);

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
  return finish();
}
