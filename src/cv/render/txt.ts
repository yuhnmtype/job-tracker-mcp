import type { ResolvedLetter } from "../letter.ts";
import type { ResolvedCv } from "../resolve.ts";

/** Plain text, for pasting into application forms. */
export function renderTxt(cv: ResolvedCv): string {
  const out = [cv.name, cv.title, cv.contact, cv.availability].filter((l): l is string => Boolean(l));
  if (cv.headline) out.push("", "PROFILE", cv.headline);
  for (const s of cv.sections) {
    out.push("", s.heading.toUpperCase());
    for (const it of s.items) {
      out.push([it.title, it.details].filter(Boolean).join(" | "), ...it.bullets.map((b) => `- ${b}`));
    }
    out.push(...s.lines.map((l) => `- ${l}`));
  }
  return `${out.join("\n")}\n`;
}

/** Greeting to name, without the contact line: what is pasted as an Indeed message. */
export const renderLetterBody = (l: ResolvedLetter): string => `${[l.greeting, ...l.paragraphs, `${l.signOff}\n${l.name}`].join("\n\n")}\n`;

export const renderLetterTxt = (l: ResolvedLetter): string =>
  `${[l.name, l.contact].filter(Boolean).join("\n")}\n\n${renderLetterBody(l)}`;
