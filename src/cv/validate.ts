import { keywordInText, matchProfile } from "../profile/match.ts";
import { isContact, isNeverClaim, type Item, type Profile } from "../profile/parse.ts";
import { contactOf, cvStats } from "./resolve.ts";
import { cleanText, type CvDocument } from "./schema.ts";

export interface Issue {
  /** Where in the document, e.g. "Projects > projects/job-tracker-mcp > bullet 2". */
  where: string;
  message: string;
}
export interface Validation {
  errors: Issue[];
  warnings: Issue[];
}

/**
 * Length budget for two A4 pages. Words: 700, the top of the usual 600-700 range. Lines: about 50 per page with the
 * margins and font size used in render/pdf.ts, counting wrapped lines at about 95 characters. It is an estimate.
 */
export const MAX_WORDS = 700;
export const MAX_LINES = 100;

const NUMBER_WORDS = new Map<string, number>([
  ..."two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty"
    .split(" ")
    .map((w, i): [string, number] => [w, i + 2]),
  ..."thirty forty fifty sixty seventy eighty ninety hundred".split(" ").map((w, i): [string, number] => [w, 30 + i * 10]),
  ["dozen", 12],
  ["thousand", 1e3],
  ["million", 1e6],
  ["billion", 1e9],
]);
const SCALE: Record<string, number> = { k: 1e3, thousand: 1e3, m: 1e6, million: 1e6, bn: 1e9, billion: 1e9 };
const NUMBER =
  /(\d{1,3}(?:,\d{3})+(?!\d)|\d+)(\.\d+)?(?:(k|m|bn)\b|\s*(thousand|million|billion)\b)?(\s*(?:%|percent\b|per cent\b))?/gi;
// Case-sensitive, so "may" and "march" as verbs are not dates.
const MONTH =
  /\b(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|June?|July?|Aug(?:ust)?|Sept?(?:ember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\b/g;

/**
 * Numbers, percentages, money, years and months in a text, as comparable tokens mapped to how they were written.
 * "1,500" = "1500", "£25,878" = "25878", "10k" = "10,000", "five" = "5". A percentage only equals a percentage.
 */
export function numberTokens(raw: string): Map<string, string> {
  const text = raw.normalize("NFKC");
  const out = new Map<string, string>();
  const rest = text.replace(NUMBER, (m, whole: string, decimals = "", short?: string, long?: string, percent?: string) => {
    const scale = SCALE[(short ?? long ?? "").toLowerCase()] ?? 1;
    out.set(`${Number((Number(whole.replace(/,/g, "") + decimals) * scale).toFixed(6))}${percent ? "%" : ""}`, m.trim());
    return " ";
  });
  for (const [word] of rest.matchAll(/[a-z]+/gi)) {
    const w = word.toLowerCase();
    const n = NUMBER_WORDS.get(w) ?? NUMBER_WORDS.get(w.replace(/s$/, ""));
    if (n !== undefined) out.set(String(n), word);
  }
  for (const [month] of text.matchAll(MONTH)) out.set(month.slice(0, 3).toLowerCase(), month);
  return out;
}

const NEGATOR = /\b(?:no|not|never|without|cannot|don['’]t|didn['’]t|can['’]t)\b/i;
// Words that carry no claim on their own. They also split a line into phrases.
const FILLER = new Set(
  (
    "a an the and or but nor no not never any all both of in on at to for from with by as into than that this these those " +
    "is are was were be been being it its i my me you your he she they do does did done don't have has had yet only just " +
    "say claim call name mention state write describe experience experienced professional commercial work worked working " +
    "project projects job jobs role skill skills knowledge use used using uk without cannot can can't didn't"
  ).split(" ")
);
const WIN_WORDS = ["win", "wins", "won", "winner", "winning"];

/**
 * Terms a CV must not state, taken from the "Never claim" lines: what follows "no / not / never" in each sentence, or
 * the whole line when it has none. Each phrase gives its word pairs, its last word ("driving licence" -> "licence")
 * and any capitalised word that stands out ("Azure certification" -> "Azure"). Tags on the line are terms as well.
 * Strict on purpose: a false alarm costs one rewording, and a term stated by the cited source is always allowed.
 */
export function neverClaimTerms(profile: Profile): string[] {
  const terms = new Set<string>();
  for (const line of profile.sections.filter(isNeverClaim).flatMap((s) => s.loose)) {
    line.tags.forEach((t) => terms.add(t));
    const text = line.text.replace(/\b(say|claim|mention)\s*:\s*/gi, "$1 ");
    const negated = NEGATOR.test(text);
    for (const sentence of text.split(/[.;:](?=\s|$)/)) {
      if (/^\s*say\b/i.test(sentence)) continue; // "Say designed, built or tested" is advice on what TO say
      const at = sentence.search(NEGATOR);
      if (negated && at < 0) continue;
      // A capital at the start of a line says nothing about the word.
      const firstWord = negated ? undefined : /[A-Za-z0-9]\S*/.exec(sentence)?.[0];
      const isCapital = (w: string) => /[A-Z]/.test(w) && w !== firstWord;

      for (const clause of sentence.slice(Math.max(at, 0)).split(/[,()"“”]+|\s[-–—]\s/)) {
        const words = (clause.match(/[\p{L}\p{N}][\p{L}\p{N}+#/.&'’-]*/gu) ?? []).map((w) =>
          w.replace(/[.'’-]+$/, "").replace(/’/g, "'")
        );
        let phrase: string[] = [];
        const flush = () => {
          if (phrase.length > 0) terms.add(phrase.at(-1)!);
          for (let i = 1; i < phrase.length; i++) terms.add(`${phrase[i - 1]} ${phrase[i]}`);
          // All capitalised is one proper name ("Transfer Window"), whose single words mean nothing on their own.
          if (!phrase.every(isCapital)) phrase.filter(isCapital).forEach((w) => terms.add(w));
          phrase = [];
        };
        for (const word of words) {
          if (FILLER.has(word.toLowerCase())) {
            flush();
            continue;
          }
          phrase.push(word);
          if (word.includes("/")) word.split("/").filter((p) => p.length > 1).forEach((p) => terms.add(p));
        }
        flush();
      }
    }
  }
  if (WIN_WORDS.some((w) => terms.has(w))) WIN_WORDS.forEach((w) => terms.add(w));
  return [...terms];
}

/** "license" and "licence" are the same claim. */
const spelling = (s: string): string => s.normalize("NFKC").replace(/licens/gi, "licenc");
const states = (text: string, term: string): boolean => keywordInText(spelling(text), spelling(term));

// Verbs that claim leadership or ownership, by form. "found" is left out: it is usually the past of "find".
const LEAD_VERBS = [
  "lead leads led leading leader",
  "manage manages managed managing",
  "own owns owned owning",
  "head heads headed heading",
  "spearhead spearheads spearheaded spearheading",
  "direct directs directed directing",
  "supervise supervises supervised supervising",
  "mentor mentors mentored mentoring",
  "architect architects architected architecting",
  "founds founded founding",
].map((forms) => forms.split(" "));
// Usually not verbs ("direct contact", "had a mentor"), so in a source they only back the very same word.
const NOT_PROOF = new Set(["own", "head", "direct", "mentor", "mentors", "architect", "architects"]);

/** Leadership verbs in the text that the evidence does not use in any form. */
function unprovenLeadVerbs(text: string, evidence: string): string[] {
  const words = (s: string) =>
    new Set(s.normalize("NFKC").toLowerCase().replace(/(?:\b(?:my|our|your|his|her|its|their)|['’]s)\s+own\b/g, " ").match(/[a-z]+/g));
  const said = words(text);
  const proof = words(evidence);
  return LEAD_VERBS.filter((forms) => !forms.some((f) => proof.has(f) && !NOT_PROOF.has(f))).flatMap((forms) =>
    forms.filter((f) => said.has(f) && !proof.has(f))
  );
}

const itemText = (it: Item): string => [it.title, it.org, it.location, it.dates, it.link].filter(Boolean).join(" | ");

/**
 * Check a CV document against the profile. Pure. Any error means the CV must not be built.
 * It proves where each line comes from and catches invented numbers, forbidden terms and leadership claims. It cannot judge whether a
 * reworded sentence still means the same, so someone still has to read it.
 */
export function validateCv(doc: CvDocument, profile: Profile, jobKeywords: string[] = []): Validation {
  const errors: Issue[] = [];
  const warnings: Issue[] = [];

  // Contact and "Never claim" are never evidence, so their ids count as unknown.
  const usable = profile.sections.filter((s) => !isContact(s) && !isNeverClaim(s));
  const items = new Map(usable.flatMap((s) => s.items).map((it) => [it.id, it]));
  const facts = new Map<string, { text: string; item?: Item }>();
  for (const s of usable) {
    for (const b of s.loose) facts.set(b.id, { text: b.text });
    for (const it of s.items) for (const b of it.bullets) facts.set(b.id, { text: b.text, item: it });
  }

  const never = neverClaimTerms(profile);
  const gaps = matchProfile(profile, jobKeywords, { maxItems: 0, bulletsPerItem: 0 }).gaps;

  /** `evidence` backs numbers and terms. `titles` only excuse a Never claim term: the CV prints them anyway. */
  const checkText = (where: string, raw: string, evidence: string, titles = "") => {
    const text = cleanText(raw);
    const known = numberTokens(evidence);
    for (const [token, written] of numberTokens(text)) {
      if (!known.has(token)) errors.push({ where, message: `"${written}" is not in the cited sources.` });
    }
    const allowed = `${evidence}\n${titles}`;
    const claimed = never.filter((t) => states(text, t) && !states(allowed, t));
    if (claimed.length > 0) {
      errors.push({ where, message: `Uses "Never claim" term(s) that the cited sources do not state: ${claimed.join(", ")}.` });
    }
    for (const verb of unprovenLeadVerbs(text, evidence)) {
      errors.push({ where, message: `Says "${verb}" but the sources do not. Use a verb the sources support.` });
    }
    const missing = gaps.filter((k) => states(text, k));
    if (missing.length > 0) errors.push({ where, message: `Uses job keyword(s) with no evidence in the profile: ${missing.join(", ")}.` });
  };

  const citedBy = new Map<string, string[]>();
  const used = new Set<string>();

  const checkLine = (where: string, line: { text: string; sources: string[] }, ref?: string) => {
    if (!cleanText(line.text)) errors.push({ where, message: "The text is empty." });
    if (line.sources.length === 0) {
      errors.push({ where, message: "No sources. Cite the profile bullet(s) this text is based on." });
      return;
    }
    const evidence: string[] = [];
    const titles: string[] = [];
    let allKnown = true;
    for (const id of new Set(line.sources)) {
      const fact = facts.get(id);
      if (!fact) {
        allKnown = false;
        errors.push({ where, message: `Unknown source "${id}". Use the ids shown by get_profile (a bullet or list line, ending in #n).` });
        continue;
      }
      if (ref !== undefined && items.has(ref) && fact.item?.id !== ref) {
        errors.push({ where, message: `Source "${id}" does not belong to ${ref}, so this would credit the work to the wrong item.` });
      }
      evidence.push(fact.text);
      used.add(fact.text);
      if (fact.item) {
        titles.push(fact.item.title);
        used.add(itemText(fact.item));
      }
      if (ref !== undefined) citedBy.set(id, [...(citedBy.get(id) ?? []), where]);
    }
    // With an unknown source every number would look invented: report only the real problem.
    if (allKnown) checkText(where, line.text, evidence.join("\n"), titles.join("\n"));
  };

  for (const section of doc.sections) {
    checkText(`${section.heading} > heading`, section.heading, "");
    if (section.items.length + section.lines.length === 0) warnings.push({ where: section.heading, message: "The section is empty." });
    for (const { ref, bullets } of section.items) {
      const where = `${section.heading} > ${ref}`;
      const item = items.get(ref);
      if (item) {
        // The headline may draw on everything the profile says about an item that is in the CV.
        [itemText(item), ...item.bullets.map((b) => b.text)].forEach((t) => used.add(t));
      } else {
        errors.push({ where, message: `Unknown item "${ref}". Use the ids shown by get_profile.` });
      }
      if (bullets.length === 0) warnings.push({ where, message: "The item has no bullets." });
      bullets.forEach((b, i) => checkLine(`${where} > bullet ${i + 1}`, b, ref));
    }
    section.lines.forEach((l, i) => checkLine(`${section.heading} > line ${i + 1}`, l));
  }
  if (doc.headline) {
    // These lines back the headline although the CV never shows them. Others (Skills...) count only when the CV does.
    const loose = usable.filter((s) => /^(?:target|workauthori)/.test(s.key)).flatMap((s) => s.loose.map((b) => b.text));
    checkText("headline", doc.headline, [...used, ...loose].join("\n"));
  }

  for (const [id, places] of citedBy) {
    if (places.length > 1) warnings.push({ where: id, message: `Cited by ${places.length} bullets: ${places.join("; ")}.` });
  }
  if (!contactOf(profile).name) {
    errors.push({ where: "contact", message: 'The profile has no "- Name: ..." line in its Contact section.' });
  }
  if (errors.length === 0) {
    const { words, lines } = cvStats(doc, profile);
    if (words > MAX_WORDS || lines > MAX_LINES) {
      warnings.push({
        where: "length",
        message: `Probably over 2 A4 pages: ${words} words, about ${lines} lines (budget ${MAX_WORDS} words, ${MAX_LINES} lines).`,
      });
    }
  }
  return { errors, warnings };
}
