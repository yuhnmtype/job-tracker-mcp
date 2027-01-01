import * as z from "zod/v4";

export const sources = z
  .array(z.string())
  .describe('Profile ids this text is based on, as shown by get_profile, e.g. ["projects/job-tracker-mcp#1"]');

const line = z.strictObject({
  text: z.string().trim().min(1).describe("One CV line. Reword the sources freely, but add no fact they do not state"),
  sources,
});

const item = z.strictObject({
  ref: z
    .string()
    .describe('Profile item id, e.g. "projects/job-tracker-mcp". Title, organisation, location, dates and link are copied from it'),
  bullets: z.array(line).default([]).describe("Every source must be a bullet of this same item"),
});

export const target = z
  .strictObject({ company: z.string().trim().min(1), role: z.string().trim().min(1) })
  .describe("The posting's company and role, as written there. Used for the file names and the report");

/** The one document every CV file is rendered from. Strict: a stray "dates" or "summary" is reported, not ignored. */
export const cvSchema = z.strictObject({
  target,
  title: z
    .string()
    .trim()
    .min(1)
    .max(60)
    .optional()
    .describe(
      'Short role title under the name, e.g. "Data / AI Placement Student"; the degree is added after it from the profile. Words only from the profile\'s Target, Education and Work authorisation lines. Left out: no title line'
    ),
  headline: z
    .string()
    .trim()
    .min(1)
    .optional()
    .describe("2-3 sentence profile at the top: the role sought in the posting's own title words, start and length only when posting and profile agree, one or two concrete strengths. Its sources are the items and lines used in the CV, plus the profile's Target and Work authorisation lines"),
  availability: line
    .optional()
    .describe('Part-time CVs: one line on when the user can work, e.g. "weekends and evenings, up to 20 hours a week". Cite the profile line it comes from (Target or Notes); shown as "Availability: ..." under the contact line. Left out: no line'),
  sections: z
    .array(
      z.strictObject({
        heading: z.string().trim().min(1).describe('"Education", "Experience", "Projects", "Certifications", "Skills"...'),
        items: z.array(item).default([]),
        lines: z.array(line).default([]).describe("Plain lines, for Skills or Certifications style lists"),
      })
    )
    .min(1),
});

export type CvDocument = z.output<typeof cvSchema>;

const NAMED: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

/** "&amp;" back to "&", in one pass, so "&amp;lt;" becomes "&lt;" and no further. A model's HTML-escaped copy is not what was meant. */
export const decodeEntities = (s: string): string =>
  s.replace(/&(?:(amp|lt|gt|quot|apos)|#(\d{1,7})|#x([0-9a-f]{1,6}));/gi, (all, name?: string, dec?: string, hex?: string) => {
    if (name) return NAMED[name.toLowerCase()]!;
    const code = dec ? Number(dec) : parseInt(hex!, 16);
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : all;
  });

/** One clean line: no HTML entities, line breaks, control characters or invisible characters (they can break a .docx or hide a word). */
export const cleanText = (s: string): string =>
  decodeEntities(s).normalize("NFC").replace(/[\p{Cc}\s]+/gu, " ").replace(/\p{Cf}/gu, "").trim();
