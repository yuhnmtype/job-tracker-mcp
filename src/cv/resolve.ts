import { isContact, type Profile } from "../profile/parse.ts";
import { cleanText, type CvDocument } from "./schema.ts";

/** A CV with every profile reference filled in. All three renderers take this, so the files cannot differ in content. */
export interface ResolvedCv {
  name: string;
  /** "<title> | <degree>, <university>": the line under the name. Absent when the CV has no title. */
  title?: string;
  /** One line: email, phone, location, links. */
  contact: string;
  /** "Availability: ...", under the contact line. */
  availability?: string;
  /** Shown under a "Profile" heading. */
  headline?: string;
  sections: {
    heading: string;
    /** `details` is organisation, location, dates and link, copied from the profile. */
    items: { title: string; details: string; bullets: string[] }[];
    lines: string[];
  }[];
}

const CONTACT_FIELDS = [/^e-?mail$/i, /^(?:phone|mobile|tel|telephone)$/i, /^(?:location|address|city)$/i, /^linkedin$/i, /^github$/i];

/** Name and contact line from the Contact section's "Label: value" lines. Other labels (date of birth...) are left out. */
export function contactOf(profile: Profile): { name: string; line: string } {
  const entries = profile.sections.filter(isContact).flatMap((s) =>
    s.loose.flatMap((b) => {
      const m = /^([^:]+):\s*(.+)$/.exec(b.text);
      return m ? [{ label: m[1]!.trim(), value: cleanText(m[2]!) }] : [];
    })
  );
  const value = (label: RegExp) => entries.find((e) => label.test(e.label))?.value ?? "";
  return {
    // "Sam Example (Example Sam)" notes another form of the name; the CV uses the first.
    name: value(/^(?:full )?name$/i).replace(/\s*\(.*\)$/, ""),
    line: CONTACT_FIELDS.map(value).filter(Boolean).join(" | "),
  };
}

/** The General CV's sections, in its order. A CV section goes under the first whose pattern its heading matches. */
export const SECTION_ORDER: [RegExp, string][] = [
  [/^(?:profile|summary|personal)/i, "Profile"],
  [/skill/i, "Skills"],
  [/experience|employment|^work\b/i, "Experience"],
  [/project/i, "Projects"],
  [/education|certif|qualification|course|training/i, "Education and certifications"],
];

/**
 * The layout fixes the sections: known ones get the General CV's heading and order, and Education and Certifications
 * become one section. Anything else keeps its heading and goes last. Items and lines keep the writer's order.
 */
export function orderSections(sections: ResolvedCv["sections"]): ResolvedCv["sections"] {
  const rank = (heading: string) => {
    const i = SECTION_ORDER.findIndex(([re]) => re.test(heading));
    return i < 0 ? SECTION_ORDER.length : i;
  };
  const out: (ResolvedCv["sections"][number] & { rank: number })[] = [];
  for (const s of sections) {
    const r = rank(s.heading);
    const heading = SECTION_ORDER[r]?.[1] ?? s.heading;
    const same = out.find((o) => o.heading === heading);
    if (same) {
      same.items.push(...s.items);
      same.lines.push(...s.lines);
    } else out.push({ heading, items: [...s.items], lines: [...s.lines], rank: r });
  }
  return out.sort((a, b) => a.rank - b.rank).map(({ rank: _, ...s }) => s);
}

/** "BSc (Hons) Computer Science, UWE Bristol": the first Education item, with the short name in brackets if there is one. */
export function degreeOf(profile: Profile): string {
  const it = profile.sections.find((s) => s.key.startsWith("education"))?.items[0];
  if (!it) return "";
  const org = it.org && (/\(([^)]+)\)\s*$/.exec(it.org)?.[1] ?? it.org);
  return cleanText([it.title, org].filter(Boolean).join(", "));
}

/** Fill in titles, dates and contact details from the profile. Call it only on a document validateCv accepts. */
export function resolveCv(doc: CvDocument, profile: Profile): ResolvedCv {
  const items = new Map(profile.sections.flatMap((s) => s.items).map((it) => [it.id, it]));
  const { name, line } = contactOf(profile);
  return {
    name,
    title: doc.title && [cleanText(doc.title), degreeOf(profile)].filter(Boolean).join(" | "),
    contact: line,
    availability: doc.availability && `Availability: ${cleanText(doc.availability.text)}`,
    headline: doc.headline && cleanText(doc.headline),
    sections: orderSections(
      doc.sections.map((s) => ({
        heading: cleanText(s.heading),
        items: s.items.map(({ ref, bullets }) => {
          const it = items.get(ref);
          if (!it) throw new Error(`Unknown profile item "${ref}".`);
          return {
            title: cleanText(it.title),
            details: cleanText([it.org, it.location, it.dates, it.link].filter(Boolean).join(" | ")),
            bullets: bullets.map((b) => cleanText(b.text)),
          };
        }),
        lines: s.lines.map((l) => cleanText(l.text)),
      }))
    ),
  };
}

export const countWords = (text: string): number => text.match(/[\p{L}\p{N}]\S*/gu)?.length ?? 0;
