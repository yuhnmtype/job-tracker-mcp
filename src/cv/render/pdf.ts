import PDFDocument from "pdfkit";
// @ts-expect-error: @types/pdfkit 0.17 does not describe pdfkit 0.21's font modules or registerStdFonts.
import Helvetica from "pdfkit/standard-fonts/Helvetica";
// @ts-expect-error: as above.
import HelveticaBold from "pdfkit/standard-fonts/HelveticaBold";
import * as pdfkit from "pdfkit";
import { toAscii } from "../../profile/parse.ts";
import type { ResolvedLetter } from "../letter.ts";
import type { ResolvedCv } from "../resolve.ts";

/** The characters the built-in PDF fonts can show (Windows-1252: Western European letters and common punctuation). */
const SUPPORTED = new Set(new TextDecoder("windows-1252").decode(Uint8Array.from({ length: 224 }, (_, i) => i + 32)));

/** Characters the PDF cannot show as written. They lose their accent ("ậ" -> "a") or become "?". */
export const unsupportedInPdf = (text: string): string[] => [...new Set(text)].filter((c) => c !== "\n" && !SUPPORTED.has(c));

// shortcut: no embedded font, so letters outside Windows-1252 are simplified; embed a licensed .ttf if a CV needs them.
const pdfText = (text: string): string => [...text].map((c) => (SUPPORTED.has(c) ? c : toAscii(c) || "?")).join("");

// The two fonts the CV and letter use, registered from modules so a one-file bundle (dist/cli.mjs) needs no font files.
(pdfkit as unknown as { registerStdFonts: (...fonts: unknown[]) => void }).registerStdFonts(Helvetica, HelveticaBold);

const MARGIN = 50;

// The General CV's page (measured from its PDF): 17 mm at the sides, 15 mm top and bottom, 10.5 pt text on 13.6 pt lines.
const CV = { left: 48.5, right: 48.5, top: 42.5, bottom: 42.5 };
const LEADING = 13.6;

export interface Pdf {
  data: Buffer;
  pages: number;
  /** About how many lines of body text the last page holds. */
  lastPageLines: number;
}

/** An empty A4 page, and `finish` to end it and get the file. */
function open(
  title: string,
  author: string,
  generator: string | undefined,
  margins = { left: MARGIN, right: MARGIN, top: MARGIN, bottom: MARGIN },
  lineHeight?: number
): { doc: PDFKit.PDFDocument; finish: () => Promise<Pdf> } {
  const doc = new PDFDocument({ size: "A4", margins, lang: "en-GB", info: { Title: title, Author: author, ...(generator ? { Creator: generator } : {}) } });
  let pages = 1; // the first page exists before anyone can listen
  doc.on("pageAdded", () => pages++);
  const done = new Promise<Omit<Pdf, "lastPageLines">>((resolve, reject) => {
    const chunks: Buffer[] = [];
    doc.on("data", (c: Buffer) => chunks.push(c));
    doc.on("end", () => resolve({ data: Buffer.concat(chunks), pages }));
    doc.on("error", reject);
  });
  const finish = async (): Promise<Pdf> => {
    // Measured below the last word written, in body-text lines (10.5 pt Helvetica with its gap, unless given).
    const lastPageLines = Math.ceil((doc.y - margins.top) / (lineHeight ?? doc.font("Helvetica").fontSize(10.5).currentLineHeight(true)));
    doc.end();
    return { ...(await done), lastPageLines };
  };
  return { doc, finish };
}

/** The same page and fonts as the CV. */
export function renderLetterPdf(l: ResolvedLetter, generator?: string): Promise<Pdf> {
  const { doc, finish } = open(`${l.name} cover letter`, l.name, generator);
  doc.font("Helvetica-Bold").fontSize(18).text(pdfText(l.name));
  doc.font("Helvetica").fontSize(10.5);
  if (l.contact) doc.text(pdfText(l.contact));
  doc.moveDown(1.5);
  for (const text of [l.greeting, ...l.paragraphs, l.signOff]) doc.text(pdfText(text)).moveDown(0.8);
  doc.text(pdfText(l.name));
  return finish();
}

/** PDF in the General CV's layout: A4, one column, built-in Helvetica, real text. */
export function renderPdf(cv: ResolvedCv, generator?: string): Promise<Pdf> {
  const { doc, finish } = open(`${cv.name} CV`, cv.name, generator, CV, LEADING);
  const width = doc.page.width - CV.left - CV.right;

  /** Set the font and return the gap that puts its lines `leading` points apart. */
  const font = (name: "Helvetica" | "Helvetica-Bold", size: number, leading = LEADING) =>
    leading - doc.font(name).fontSize(size).currentLineHeight(true);
  /** Start a new page when fewer than `height` points are left, so a heading is not stranded at the bottom. */
  const keep = (height: number) => {
    if (doc.y + height > doc.page.height - CV.bottom) doc.addPage();
  };
  const centred = (text: string, name: "Helvetica" | "Helvetica-Bold", size: number, leading: number) =>
    doc.text(pdfText(text), CV.left, doc.y, { width, align: "center", lineGap: font(name, size, leading) });
  /** "Bold part" then " | regular part" on one line, as the item and Skills lines are written. */
  const boldThen = (head: string, rest: string, x: number, w: number) => {
    const lineGap = font("Helvetica-Bold", 10.5);
    doc.text(pdfText(head), x, doc.y, { width: w, lineGap, continued: rest !== "" });
    if (rest) doc.font("Helvetica").text(pdfText(rest), { lineGap });
  };
  const bullet = (text: string, label = false) => {
    const lineGap = font("Helvetica", 10.5);
    keep(LEADING);
    const y = doc.y;
    doc.fontSize(10).text("•", CV.left + 1, y, { lineBreak: false }).fontSize(10.5);
    doc.y = y;
    const m = label ? /^([^:]{1,40}:)(\s.*)$/.exec(text) : null;
    if (m) boldThen(m[1]!, m[2]!, CV.left + 10.5, width - 10.5);
    else doc.text(pdfText(text), CV.left + 10.5, y, { width: width - 10.5, lineGap });
    doc.x = CV.left;
  };
  const heading = (text: string) => {
    keep(60);
    doc.y += 8;
    doc.text(pdfText(text), CV.left, doc.y, { width, lineGap: font("Helvetica-Bold", 11.8, 14) });
    const y = doc.y + 1.6;
    doc.save().lineWidth(0.6).strokeColor("#d3d3d3").moveTo(CV.left, y).lineTo(CV.left + width, y).stroke().restore();
    doc.y = y + 3;
  };

  centred(cv.name, "Helvetica-Bold", 18, 22);
  if (cv.title) centred(cv.title, "Helvetica", 10.5, LEADING);
  if (cv.contact) centred(cv.contact, "Helvetica", 8.8, LEADING);
  if (cv.availability) centred(cv.availability, "Helvetica", 8.8, LEADING);
  if (cv.headline) {
    heading("Profile");
    doc.text(pdfText(cv.headline), CV.left, doc.y, { width, lineGap: font("Helvetica", 10.5) });
  }
  for (const s of cv.sections) {
    heading(s.heading);
    s.items.forEach((it, i) => {
      keep(2 * LEADING + 4);
      if (i > 0) doc.y += 4;
      boldThen(it.title, it.details && ` | ${it.details}`, CV.left, width);
      it.bullets.forEach((b) => bullet(b));
    });
    s.lines.forEach((l) => bullet(l, true));
  }
  return finish();
}
