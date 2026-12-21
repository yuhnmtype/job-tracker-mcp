import { isContact, type Profile } from "../profile/parse.ts";
import { renderTxt } from "./render/txt.ts";
import { cleanText, type CvDocument } from "./schema.ts";

/** A CV with every profile reference filled in. All three renderers take this, so the files cannot differ in content. */
export interface ResolvedCv {
  name: string;
  /** One line: location, phone, email, links. */
  contact: string;
  headline?: string;
  sections: {
    heading: string;
    /** `details` is organisation, location, dates and link, copied from the profile. */
    items: { title: string; details: string; bullets: string[] }[];
    lines: string[];
  }[];
}

const CONTACT_FIELDS = [/^(?:location|address|city)$/i, /^(?:phone|mobile|tel|telephone)$/i, /^e-?mail$/i, /^linkedin$/i, /^github$/i];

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

/** Fill in titles, dates and contact details from the profile. Call it only on a document validateCv accepts. */
export function resolveCv(doc: CvDocument, profile: Profile): ResolvedCv {
  const items = new Map(profile.sections.flatMap((s) => s.items).map((it) => [it.id, it]));
  const { name, line } = contactOf(profile);
  return {
    name,
    contact: line,
    headline: doc.headline && cleanText(doc.headline),
    sections: doc.sections.map((s) => ({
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
    })),
  };
}

export const countWords = (text: string): number => text.match(/[\p{L}\p{N}]\S*/gu)?.length ?? 0;

/** Word count and estimated printed lines (wrapped at about 95 characters). */
export function cvStats(doc: CvDocument, profile: Profile): { words: number; lines: number } {
  const text = renderTxt(resolveCv(doc, profile));
  return {
    words: countWords(text),
    lines: text.trim().split("\n").reduce((n, l) => n + Math.max(1, Math.ceil(l.length / 95)), 0),
  };
}
