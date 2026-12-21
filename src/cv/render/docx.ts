import { AlignmentType, Document, HeadingLevel, LevelFormat, Packer, Paragraph, TextRun } from "docx";
import type { ResolvedLetter } from "../letter.ts";
import type { ResolvedCv } from "../resolve.ts";

const MARGIN = 1000; // twentieths of a point: 50pt, as in the PDF

/** Word file: A4, one column, real headings and bullets, no tables or shapes, so applicant systems can read it. */
export async function renderDocx(cv: ResolvedCv): Promise<Buffer> {
  const bullet = (text: string) => new Paragraph({ text, numbering: { reference: "bullets", level: 0 }, spacing: { after: 30 } });
  const children = [new Paragraph({ text: cv.name, heading: HeadingLevel.TITLE })];
  if (cv.contact) children.push(new Paragraph({ text: cv.contact, spacing: { after: 100 } }));
  if (cv.headline) children.push(new Paragraph({ text: cv.headline }));
  for (const s of cv.sections) {
    children.push(new Paragraph({ text: s.heading, heading: HeadingLevel.HEADING_1 }));
    for (const it of s.items) {
      children.push(
        new Paragraph({
          keepNext: it.bullets.length > 0,
          spacing: { before: 80, after: 30 },
          children: [new TextRun({ text: it.title, bold: true }), new TextRun(it.details && ` | ${it.details}`)],
        }),
        ...it.bullets.map(bullet)
      );
    }
    children.push(...s.lines.map(bullet));
  }

  return pack(`${cv.name} CV`, cv.name, children);
}

/** The same page and fonts as the CV. */
export async function renderLetterDocx(l: ResolvedLetter): Promise<Buffer> {
  const para = (text: string) => new Paragraph({ text, spacing: { after: 200 } });
  const children = [new Paragraph({ text: l.name, heading: HeadingLevel.TITLE })];
  if (l.contact) children.push(new Paragraph({ text: l.contact, spacing: { after: 400 } }));
  children.push(...[l.greeting, ...l.paragraphs, l.signOff].map(para), new Paragraph({ text: l.name }));
  return pack(`${l.name} cover letter`, l.name, children);
}

function pack(title: string, creator: string, children: Paragraph[]): Promise<Buffer> {
  return Packer.toBuffer(
    new Document({
      title,
      creator,
      styles: {
        default: {
          document: { run: { font: "Arial", size: 21 } },
          title: { run: { font: "Arial", size: 36, bold: true }, paragraph: { spacing: { after: 40 } } },
          heading1: { run: { font: "Arial", size: 24, bold: true, color: "000000" }, paragraph: { spacing: { before: 180, after: 40 } } },
        },
      },
      numbering: {
        config: [
          {
            reference: "bullets",
            levels: [
              {
                level: 0,
                format: LevelFormat.BULLET,
                text: "•",
                alignment: AlignmentType.LEFT,
                style: { paragraph: { indent: { left: 280, hanging: 200 } } },
              },
            ],
          },
        ],
      },
      sections: [
        {
          properties: {
            page: { size: { width: 11906, height: 16838 }, margin: { top: MARGIN, right: MARGIN, bottom: MARGIN, left: MARGIN } },
          },
          children,
        },
      ],
    })
  );
}
