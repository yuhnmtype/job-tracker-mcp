import * as z from "zod/v4";
import { escapeRegExp, keywordInText, normKw } from "../profile/match.ts";
import type { Profile } from "../profile/parse.ts";
import { contactOf, countWords } from "./resolve.ts";
import { cleanText, sources, target } from "./schema.ts";
import { createChecker, itemText, missingName, type Issue } from "./validate.ts";

/** One letter: a cover letter to send with the CV, or the short message Indeed asks for. Strict, like the CV. */
export const letterSchema = z.strictObject({
  target,
  kind: z.enum(["cover-letter", "indeed-message"]).describe("cover-letter: 250-400 words, one A4 page. indeed-message: 60-120 words, plain text"),
  greeting: z
    .string()
    .trim()
    .min(1)
    .optional()
    .describe('Leave out for "Dear Hiring Manager". Otherwise "Dear <name>", with the name exactly as employerFacts gives it'),
  paragraphs: z
    .array(
      z.strictObject({
        text: z.string().trim().min(1).describe("One paragraph. Reword the sources freely, but add no fact about the applicant they do not state"),
        sources,
      })
    )
    .min(1)
    .describe("The body only: no address, greeting, sign-off or name"),
  signOff: z.string().trim().min(1).optional().describe("Leave out: the right one is chosen from the greeting"),
  gap: z
    .strictObject({
      keyword: z.string().trim().min(1).describe("One of jobKeywords that the profile has no evidence for"),
      sentence: z.string().trim().min(1).describe('One sentence, at most 30 words: "I have not yet used X and plan to learn it ...". Never a claim, never an apology'),
    })
    .optional()
    .describe("Cover letters only, and only when the posting REQUIRES a skill the profile lacks: one honest sentence about it. Added at the end of the paragraph before the closing one"),
});
export type LetterDocument = z.output<typeof letterSchema>;

/** Allowed body length in words, without the contact line, greeting, sign-off and name. */
const WORDS = {
  "cover-letter": { min: 250, max: 400, label: "a cover letter" },
  "indeed-message": { min: 60, max: 120, label: "an Indeed message" },
};
const NO_NAME = "Hiring Manager";

/** Greeting and sign-off by UK convention: "sincerely" to a named person, "faithfully" otherwise. */
function salutation(doc: LetterDocument): { recipient?: string; greeting: string; signOffs: string[] } {
  const greeting = cleanText(doc.greeting ?? `Dear ${NO_NAME}`).replace(/,$/, "");
  const recipient = /^Dear (.+)$/.exec(greeting)?.[1];
  const formal = recipient === NO_NAME ? "Yours faithfully" : "Yours sincerely";
  return { recipient, greeting, signOffs: doc.kind === "indeed-message" ? ["Kind regards", formal] : [formal] };
}

/** The name on its own, never as part of a longer word. */
const wholeName = (name: string): RegExp =>
  new RegExp(`(?<![\\p{L}\\p{N}])${escapeRegExp(cleanText(name))}(?![\\p{L}\\p{N}])`, "gu");

/** A segment's last word "Intern", "Interns" or "Internship" may be written as any of the three. */
const INTERN = /^intern(?:s|ship)?$/i;

/**
 * The role's own parts, each as a whole phrase: "2027/28 Placement - Data Analysis & Automation Intern - London" gives
 * "2027/28 Placement" and "Data Analysis & Automation Intern(s|ship)". A one-word part ("London") or one of numbers only is no
 * name of the job, so it is not exempt. "/" splits only when no digit follows it, so "2027/28" stays one year.
 */
export function roleSegments(role: string): RegExp[] {
  return cleanText(role)
    .split(/\s+-\s+|\||\/(?!\d)|,|\(|\)/)
    .map((seg) => seg.trim().split(/\s+/).filter(Boolean))
    .filter((words) => words.length >= 2 && words.some((w) => /\p{L}/u.test(w)))
    .map((words) => {
      const last = words.at(-1)!;
      const tail = INTERN.test(last) ? "[Ii]ntern(?:s|ship)?" : escapeRegExp(last);
      const body = [...words.slice(0, -1).map(escapeRegExp), tail].join("\\s+");
      return new RegExp(`(?<![\\p{L}\\p{N}])${body}(?![\\p{L}\\p{N}])`, "gu");
    });
}

const signOffOf = (doc: LetterDocument): string => cleanText(doc.signOff ?? salutation(doc).signOffs[0]!).replace(/,$/, "");

export const letterWords = (doc: LetterDocument): number => countWords([...doc.paragraphs.map((p) => p.text), doc.gap?.sentence ?? ""].join("\n"));

const GAP_MAX_WORDS = 30;
/** A gap sentence says what is missing or being learned... */
const GAP_LIMIT = /\b(?:not yet|have not|haven't|has not|hasn't|never|yet to|no (?:experience|hands-on)|(?:am|I'm) (?:now )?learning|(?:plan|keen|willing|eager|ready|aim|intend|would like) to learn|basic|only through)\b/i;
/** ...and never claims it. "I have not yet used" is not "I have used". */
const GAP_CLAIM = /\b(?:proficient|experienced|expert|skilled|strong|extensive|fluent|advanced|solid|confident)\b|\bI(?:'ve| have| had)?\s+(?:already\s+)?(?:used|built|developed|worked|applied|written|wrote|coded|deployed|delivered|managed|run|ran)\b/i;

/**
 * The one sentence a cover letter may say about a gap. Its keyword must be a real gap of this job (in jobKeywords, no
 * evidence in the profile); only that keyword is exempt from the gap check, every other check of checkText applies.
 */
function checkGap(doc: LetterDocument, jobKeywords: string[], checker: ReturnType<typeof createChecker>): Issue[] {
  const gap = doc.gap;
  if (!gap) return [];
  const where = "gap";
  if (doc.kind !== "cover-letter") return [{ where, message: "A gap sentence belongs only in a cover letter, never in an Indeed message." }];
  const errors: Issue[] = [];
  const keyword = cleanText(gap.keyword);
  const sentence = cleanText(gap.sentence);
  if (!jobKeywords.some((k) => normKw(k) === normKw(keyword))) errors.push({ where, message: `"${keyword}" is not one of jobKeywords.` });
  else if (!checker.gaps.some((k) => normKw(k) === normKw(keyword))) {
    errors.push({ where, message: `The profile has evidence for "${keyword}", so it is no gap: show that evidence instead.` });
  }
  if (!keywordInText(sentence, keyword)) errors.push({ where, message: `The sentence must name "${keyword}".` });
  if (/[.!?]["')]?\s+\S/.test(sentence)) errors.push({ where, message: "Write exactly one sentence." });
  const words = countWords(sentence);
  if (words > GAP_MAX_WORDS) errors.push({ where, message: `The sentence has ${words} words; at most ${GAP_MAX_WORDS}.` });
  if (GAP_CLAIM.test(sentence) || !GAP_LIMIT.test(sentence)) {
    errors.push({ where, message: `Say that "${keyword}" is not yet used or is being learned ("I have not yet used ..."); never claim use or experience of it.` });
  }
  // Only the keyword itself is exempt: numbers, Never claim terms, other skills and leadership verbs are checked as anywhere else.
  const rest = sentence.replace(new RegExp(`(?<![\\p{L}\\p{N}])${escapeRegExp(keyword)}(?![\\p{L}\\p{N}])`, "giu"), " ");
  return [...errors, ...checker.checkText(where, rest, { text: "" })];
}

/**
 * Check a letter with the same rules as the CV. Pure. Any error means the letter must not be used.
 * `employerFacts` are quotes from the posting. They back numbers and the recipient's name, never a skill of the
 * applicant. Whether a sentence about the employer is true to them is for the reviewer.
 */
export function validateLetter(doc: LetterDocument, profile: Profile, employerFacts: string[] = [], jobKeywords: string[] = []): Issue[] {
  const checker = createChecker(profile, jobKeywords);
  const { readSources, checkText } = checker;
  const errors: Issue[] = [];
  const { company, role } = doc.target;

  doc.paragraphs.forEach((p, i) => {
    const where = `paragraph ${i + 1}`;
    const { cited, errors: problems } = readSources(where, p);
    errors.push(...problems);
    if (problems.length > 0) return;
    const facts = [...cited.values()];
    // The name of the job is not a claim: "the Embedded Software placement" must be sayable by someone new to it.
    // So is a whole part of its name, as letters write it: "the Data Analysis & Automation Internship".
    const named = [role, company].reduce((t, name) => t.replace(wholeName(name), " "), cleanText(p.text));
    const text = roleSegments(role).reduce((t, seg) => t.replace(seg, " "), named);
    errors.push(
      ...checkText(where, text, {
        // Unlike the CV, a letter does not print the item's heading, so its title and dates may be told here.
        text: facts.flatMap((f) => [f.text, f.item ? itemText(f.item) : ""]).join("\n"),
        tags: facts.flatMap((f) => f.tags),
        numbers: [...employerFacts, role, company].join("\n"),
      })
    );
  });

  const { recipient, signOffs } = salutation(doc);
  if (!recipient) errors.push({ where: "greeting", message: `Start with "Dear", or leave it out for "Dear ${NO_NAME}".` });
  else if (recipient !== NO_NAME && !employerFacts.some((f) => keywordInText(f, recipient))) {
    errors.push({ where: "greeting", message: `"${recipient}" is not in employerFacts. Leave the greeting out for "Dear ${NO_NAME}".` });
  }
  if (!signOffs.includes(signOffOf(doc))) errors.push({ where: "signOff", message: `Use "${signOffs.join('" or "')}", or leave it out.` });

  errors.push(...checkGap(doc, jobKeywords, checker));
  const words = letterWords(doc);
  const { min, max, label } = WORDS[doc.kind];
  if (words < min || words > max) errors.push({ where: "length", message: `The paragraphs have ${words} words; ${label} needs ${min} to ${max}.` });
  return [...errors, ...missingName(profile)];
}

/** A letter ready to render. Every format takes this, so the files cannot differ in content. */
export interface ResolvedLetter {
  name: string;
  contact: string;
  greeting: string;
  paragraphs: string[];
  signOff: string;
}

/** The paragraphs, with the gap sentence ending the one before the closing paragraph (or the only one). */
function withGap(doc: LetterDocument): string[] {
  const out = doc.paragraphs.map((p) => cleanText(p.text));
  if (doc.gap) {
    const at = Math.max(0, out.length - 2);
    out[at] = `${out[at]} ${cleanText(doc.gap.sentence)}`;
  }
  return out;
}

/** Call it only on a document validateLetter accepts. */
export function resolveLetter(doc: LetterDocument, profile: Profile): ResolvedLetter {
  const { name, line } = contactOf(profile);
  return {
    name,
    contact: line,
    greeting: `${salutation(doc).greeting},`,
    paragraphs: withGap(doc),
    signOff: `${signOffOf(doc)},`,
  };
}
