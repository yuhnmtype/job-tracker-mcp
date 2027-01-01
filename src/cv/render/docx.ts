import { AlignmentType, BorderStyle, Document, HeadingLevel, LevelFormat, Packer, Paragraph, TextRun } from "docx";
import type { ResolvedLetter } from "../letter.ts";
import type { ResolvedCv } from "../resolve.ts";

// Twentieths of a point, as in the PDF: the letter 50 pt all round, the CV the General CV's 48.5 pt sides and 42.5 pt top and bottom.
const MARGIN = 1000;
const LETTER_MARGINS = { top: MARGIN, right: MARGIN, bottom: MARGIN, left: MARGIN };
const CV_MARGINS = { top: 850, right: 970, bottom: 850, left: 970 };

/** Word file: A4, one column, real headings and bullets, no tables or shapes, so applicant systems can read it. */
export async function renderDocx(cv: ResolvedCv): Promise<Buffer> {
  const bullets = { reference: "bullets", level: 0 };
  const bullet = (text: string) => new Paragraph({ text, numbering: bullets });
  /** A Skills line "Label: values" with its label in bold, as in the PDF. */
  const line = (text: string) => {
    const m = /^([^:]{1,40}:)(\s.*)$/.exec(text);
    return m ? new Paragraph({ numbering: bullets, children: [new TextRun({ text: m[1]!, bold: true }), new TextRun(m[2]!)] }) : bullet(text);
  };
  const heading = (text: string) =>
    new Paragraph({ text, heading: HeadingLevel.HEADING_1, border: { bottom: { style: BorderStyle.SINGLE, size: 5, color: "D3D3D3", space: 1 } } });
  const centred = (text: string, size: number) => new Paragraph({ alignment: AlignmentType.CENTER, children: [new TextRun({ text, size })] });
  const children = [new Paragraph({ text: cv.name, heading: HeadingLevel.TITLE, alignment: AlignmentType.CENTER })];
  if (cv.title) children.push(centred(cv.title, 21));
  if (cv.contact) children.push(centred(cv.contact, 18));
  if (cv.availability) children.push(centred(cv.availability, 18));
  if (cv.headline) children.push(heading("Profile"), new Paragraph({ text: cv.headline }));
  for (const s of cv.sections) {
    children.push(heading(s.heading));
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
    children.push(...s.lines.map(line));
  }

  return pack(`${cv.name} CV`, cv.name, children, CV_MARGINS);
}

/** The same page and fonts as the CV. */
export async function renderLetterDocx(l: ResolvedLetter): Promise<Buffer> {
  const para = (text: string) => new Paragraph({ text, spacing: { after: 200 } });
  const children = [new Paragraph({ text: l.name, heading: HeadingLevel.TITLE })];
  if (l.contact) children.push(new Paragraph({ text: l.contact, spacing: { after: 400 } }));
  children.push(...[l.greeting, ...l.paragraphs, l.signOff].map(para), new Paragraph({ text: l.name }));
  return pack(`${l.name} cover letter`, l.name, children);
}

function pack(title: string, creator: string, children: Paragraph[], margin = LETTER_MARGINS): Promise<Buffer> {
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
            page: { size: { width: 11906, height: 16838 }, margin },
          },
          children,
        },
      ],
    })
  );
}
