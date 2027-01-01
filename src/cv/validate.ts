import { escapeRegExp, keywordInText, matchProfile, normKw } from "../profile/match.ts";
import { allTags, isContact, isNeverClaim, type Item, type Profile, type Section } from "../profile/parse.ts";
import { contactOf } from "./resolve.ts";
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

// "not only Azure but..." claims Azure, and so does "not Docker but Azure".
const NEGATION_BREAKER = /\b(?:only|just|merely|also|but)\b/i;

/** True when each use of the term has one negator within the 3 words before it ("no Azure"), in the same clause. */
function isNegated(text: string, term: string): boolean {
  const words = text.split(" ");
  const longest = term.split(/[\s_-]+/).length;
  let uses = 0;
  for (let at = 0; at < words.length; at++) {
    const from = (start: number, n: number) => words.slice(start, at + n).join(" ");
    const isUse = Array.from({ length: longest }, (_, i) => i + 1).some((n) => states(from(at, n), term) && !states(from(at + 1, n), term));
    if (!isUse) continue;
    uses++;
    // Punctuation ends the clause: "I do not drive. Azure certified" claims Azure.
    const before = words.slice(Math.max(0, at - 3), at).join(" ").split(/[.,;:!?()](?:\s|$)|(?:^|\s)[-–—](?:\s|$)/).at(-1)!;
    const negators = before.match(new RegExp(NEGATOR, "gi"))?.length ?? 0;
    if (negators !== 1 || NEGATION_BREAKER.test(before)) return false;
  }
  return uses > 0;
}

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

export const itemText = (it: Item): string => [it.title, it.org, it.location, it.dates, it.link].filter(Boolean).join(" | ");

/**
 * The profile's own skill words: every tag and every term in the Skills lines ("Data: MySQL, SQLite" gives MySQL and
 * SQLite; the label is not a skill). `names` holds the capitalised first word of a longer term ("Docker Compose" ->
 * "Docker"), which counts only with that capital: "power" is not "Power BI".
 */
function skillVocabulary(sections: Section[]): { terms: string[]; names: string[] } {
  const terms = allTags({ sections, warnings: [] });
  const names: string[] = [];
  for (const { text } of sections.filter((s) => s.key.includes("skill")).flatMap((s) => s.loose)) {
    const [, label = "", list = ""] = /^([^:,()]+:\s)?(.*)$/.exec(text)!;
    list.split(/[,:;()]+/).map((t) => t.trim()).filter(Boolean).forEach((term, i) => {
      terms.push(term);
      // Without a label the first capital only starts the line.
      const name = label || i > 0 ? /^([A-Z][\w+#.]*)\s/.exec(term)?.[1] : undefined;
      if (name) names.push(name);
    });
  }
  return { terms, names };
}

/** A tag the way the text writes it: "power-bi" -> "Power BI". */
const asWritten = (text: string, tag: string): string =>
  new RegExp(escapeRegExp(tag).replace(/[_-]/g, "[\\s_-]"), "i").exec(text)?.[0] ?? tag;

/** A profile line that may be cited. */
export interface Fact {
  text: string;
  /** Its own tags and those of its item. They help matching, but are no licence for wording. */
  tags: string[];
  item?: Item;
}

/** What a text may be based on. */
interface Evidence {
  /** Backs numbers, terms and verbs. */
  text: string;
  /** Tags of the sources: these words get a message of their own. */
  tags?: Iterable<string>;
  /** Items the text belongs to. Their titles excuse a Never claim term, and their headings a tagged skill. */
  items?: Item[];
  /** Backs numbers only, e.g. what the posting says about the employer. */
  numbers?: string;
  /** False for a section heading, which names a group and claims nothing about one line. */
  checkSkills?: boolean;
}

/** The rules every generated text follows, in a CV or a letter. */
export function createChecker(profile: Profile, jobKeywords: string[] = []) {
  // Contact and "Never claim" are never evidence, so their ids count as unknown.
  const usable = profile.sections.filter((s) => !isContact(s) && !isNeverClaim(s));
  const facts = new Map<string, Fact>();
  for (const s of usable) {
    for (const b of s.loose) facts.set(b.id, { text: b.text, tags: b.tags });
    for (const it of s.items) for (const b of it.bullets) facts.set(b.id, { text: b.text, tags: [...b.tags, ...it.tags], item: it });
  }
  const never = neverClaimTerms(profile);
  const gaps = matchProfile(profile, jobKeywords, { maxItems: 0, bulletsPerItem: 0 }).gaps;
  const { terms, names } = skillVocabulary(usable);
  // Longest first, so "Docker Compose" is reported once and not again as "Docker". Gaps have a message of their own.
  const vocabulary = [...new Set([...terms, ...jobKeywords.map((k) => k.trim()).filter((k) => k && !gaps.includes(k))])].sort((a, b) => b.length - a.length);

  /** Look up the cited ids. With any error the text itself is not worth checking: every number would look invented. */
  const readSources = (where: string, line: { text: string; sources: string[] }): { cited: Map<string, Fact>; errors: Issue[] } => {
    const errors: Issue[] = [];
    const cited = new Map<string, Fact>();
    if (!cleanText(line.text)) errors.push({ where, message: "The text is empty." });
    if (line.sources.length === 0) errors.push({ where, message: "No sources. Cite the profile bullet(s) this text is based on." });
    for (const id of new Set(line.sources)) {
      const fact = facts.get(id);
      if (fact) cited.set(id, fact);
      else errors.push({ where, message: `Unknown source "${id}". Use the ids shown by get_profile (a bullet or list line, ending in #n).` });
    }
    return { cited, errors };
  };

  const checkText = (where: string, raw: string, { text: evidence, tags = [], items = [], numbers = "", checkSkills = true }: Evidence): Issue[] => {
    const messages: string[] = [];
    const text = cleanText(raw);
    const known = numberTokens(`${evidence}\n${numbers}`);
    for (const [token, written] of numberTokens(text)) {
      if (!known.has(token)) messages.push(`"${written}" is not in the cited sources.`);
    }
    const allowed = [evidence, ...items.map((it) => it.title)].join("\n");
    const claimed = never.filter((t) => states(text, t) && !states(allowed, t) && !isNegated(text, t));
    if (claimed.length > 0) messages.push(`Uses "Never claim" term(s) that the cited sources do not state: ${claimed.join(", ")}.`);
    const stated = [evidence, ...items.map(itemText)].join("\n");
    if (checkSkills) {
      const mentioned = [
        ...vocabulary.filter((t) => states(text, t)),
        ...names.filter((n) => new RegExp(`(?<![\\p{L}\\p{N}])${escapeRegExp(n)}(?![\\p{L}\\p{N}])`, "u").test(text)),
      ].filter((t) => !states(stated, t));
      const reported: string[] = [];
      for (const term of mentioned) {
        const written = asWritten(text, term);
        if (reported.some((r) => keywordInText(r, written))) continue;
        reported.push(written);
        const tagged = [...tags].some((t) => normKw(t) === normKw(term));
        messages.push(
          `Mentions "${written}", which ${tagged ? "the sources only tag; say it in the profile text first" : "the cited sources do not state"}.`
        );
      }
    }
    for (const verb of unprovenLeadVerbs(text, evidence)) {
      messages.push(`Says "${verb}" but the sources do not. Use a verb the sources support.`);
    }
    const missing = gaps.filter((k) => states(text, k));
    if (missing.length > 0) messages.push(`Uses job keyword(s) with no evidence in the profile: ${missing.join(", ")}.`);
    return messages.map((message) => ({ where, message }));
  };

  return { usable, readSources, checkText, gaps };
}

/** Joining words a title may add: "Data and AI Placement Student". */
const TITLE_GLUE = new Set(["and", "or", "of", "in", "for"]);

/**
 * The short title under the name ("Data / AI Placement Student") claims nothing new: each word comes from the profile's
 * Target, Education or Work authorisation lines, and the usual checks (numbers, Never claim, skills, verbs, gaps) apply.
 */
function checkTitle(title: string, usable: Section[], checkText: ReturnType<typeof createChecker>["checkText"]): Issue[] {
  const evidence = usable
    .filter((s) => /^(?:target|workauthori|education)/.test(s.key))
    .flatMap((s) => [...s.loose.map((b) => b.text), ...s.items.flatMap((it) => [itemText(it), ...it.bullets.map((b) => b.text)])])
    .join("\n");
  const known = new Set(evidence.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []);
  const words = cleanText(title).match(/[\p{L}\p{N}]+/gu) ?? [];
  const unknown = [...new Set(words.filter((w) => !known.has(w.toLowerCase()) && !TITLE_GLUE.has(w.toLowerCase())))];
  const issues: Issue[] = [];
  if (title.includes("|")) issues.push({ where: "title", message: 'Give only the role part; the degree is added after " | " from the profile.' });
  if (unknown.length > 0) {
    issues.push({ where: "title", message: `Uses word(s) not in the profile's Target, Education or Work authorisation lines: ${unknown.join(", ")}.` });
  }
  return [...issues, ...checkText("title", title, { text: evidence })];
}

/** Every document is signed with the profile's name. */
export const missingName = (profile: Profile): Issue[] =>
  contactOf(profile).name ? [] : [{ where: "contact", message: 'The profile has no "- Name: ..." line in its Contact section.' }];

/**
 * Check a CV document against the profile. Pure. Any error means the CV must not be built.
 * It proves where each line comes from and catches invented numbers, forbidden terms, unsourced skills and leadership
 * claims. It cannot judge whether a reworded sentence still means the same, so someone still has to read it.
 */
export function validateCv(doc: CvDocument, profile: Profile, jobKeywords: string[] = []): Validation {
  const errors: Issue[] = [];
  const warnings: Issue[] = [];

  const { usable, readSources, checkText } = createChecker(profile, jobKeywords);
  const items = new Map(usable.flatMap((s) => s.items).map((it) => [it.id, it]));

  const citedBy = new Map<string, string[]>();
  /** What the headline may draw on. */
  const used = new Set<string>();
  const usedTags = new Set<string>();
  const use = (text: string, tags: string[]) => {
    used.add(text);
    tags.forEach((t) => usedTags.add(t));
  };

  const checkLine = (where: string, line: { text: string; sources: string[] }, ref?: string) => {
    const { cited, errors: problems } = readSources(where, line);
    errors.push(...problems);
    for (const [id, { text, tags, item }] of cited) {
      if (ref !== undefined && items.has(ref) && item?.id !== ref) {
        errors.push({ where, message: `Source "${id}" does not belong to ${ref}, so this would credit the work to the wrong item.` });
      }
      use(text, tags);
      if (item) use(itemText(item), item.tags);
      if (ref !== undefined) citedBy.set(id, [...(citedBy.get(id) ?? []), where]);
    }
    if (problems.length > 0) return;
    const sources = [...cited.values()];
    errors.push(
      ...checkText(where, line.text, {
        text: sources.map((f) => f.text).join("\n"),
        tags: sources.flatMap((f) => f.tags),
        items: sources.flatMap((f) => f.item ?? []),
      })
    );
  };

  for (const section of doc.sections) {
    errors.push(...checkText(`${section.heading} > heading`, section.heading, { text: "", checkSkills: false }));
    if (section.items.length + section.lines.length === 0) warnings.push({ where: section.heading, message: "The section is empty." });
    for (const { ref, bullets } of section.items) {
      const where = `${section.heading} > ${ref}`;
      const item = items.get(ref);
      if (item) {
        // The headline may draw on everything the profile says about an item that is in the CV.
        use(itemText(item), item.tags);
        item.bullets.forEach((b) => use(b.text, b.tags));
      } else {
        errors.push({ where, message: `Unknown item "${ref}". Use the ids shown by get_profile.` });
      }
      if (bullets.length === 0) warnings.push({ where, message: "The item has no bullets." });
      bullets.forEach((b, i) => checkLine(`${where} > bullet ${i + 1}`, b, ref));
    }
    section.lines.forEach((l, i) => checkLine(`${section.heading} > line ${i + 1}`, l));
  }
  if (doc.availability) checkLine("availability", doc.availability);
  if (doc.headline) {
    // These lines back the headline although the CV never shows them. Others (Skills...) count only when the CV does.
    const loose = usable.filter((s) => /^(?:target|workauthori)/.test(s.key)).flatMap((s) => s.loose.map((b) => b.text));
    errors.push(...checkText("headline", doc.headline, { text: [...used, ...loose].join("\n"), tags: usedTags }));
  }
  if (doc.title) errors.push(...checkTitle(doc.title, usable, checkText));

  for (const [id, places] of citedBy) {
    if (places.length > 1) warnings.push({ where: id, message: `Cited by ${places.length} bullets: ${places.join("; ")}.` });
  }
  errors.push(...missingName(profile));
  return { errors, warnings };
}
