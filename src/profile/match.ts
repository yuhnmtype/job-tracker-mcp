import { isContact, isNeverClaim, type Bullet, type Item, type Profile } from "./parse.ts";

/** Lowercase and drop spaces, dots, hyphens and underscores, so "Power BI", "power-bi" and "power_bi" compare equal. */
export const normKw = (s: string): string => s.toLowerCase().replace(/^#/, "").replace(/[\s._-]+/g, "");

export const escapeRegExp = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// Longest first. "ies" becomes "y" and the "ic" family becomes "ic", so "Pythonic" is not "Python" and "graphics" is
// not "graphs"; every other ending is dropped.
const ENDINGS = ["ically", "ical", "ally", "ings", "ics", "ies", "ing", "al", "ic", "es", "ed", "s"];
const MIN_STEM = 4;
// Fields of their own: "marketing" is not "market", and "engineering" is not "engineer".
const WHOLE_WORDS = new Set(
  "marketing engineering accounting banking building training learning programming computing networking manufacturing".split(" ")
);

/** Light stem used only for matching: "statistics" and "statistical" both give "statistic". Never shown to the user. */
export function stem(word: string): string {
  const w = word.toLowerCase();
  if (!/^[a-z]+$/.test(w)) return w;
  const singular = w.replace(/s$/, "");
  if (WHOLE_WORDS.has(singular)) return singular;
  const ending = ENDINGS.find((e) => w.endsWith(e) && w.length - e.length >= MIN_STEM);
  const base = ending ? w.slice(0, -ending.length) + (ending === "ies" ? "y" : ending.startsWith("ic") ? "ic" : "") : w;
  // "modelling" and "model" meet at "model"; "process" and "processing" both end up as "proces".
  return base.length >= MIN_STEM ? base.replace(/([b-df-hj-np-tv-z])\1$/, "$1") : base;
}

const stemPhrase = (s: string): string => s.trim().split(/[\s_-]+/).map(stem).join(" ");

/**
 * Whole-word (or whole-phrase) search, case-insensitive. Matches the exact keyword with an optional plural "s", or
 * the same words in another form ("statistics" finds "statistical"). Keywords with symbols (C++, CI/CD) match exactly.
 */
export function keywordInText(text: string, keyword: string): boolean {
  const kw = keyword.trim().toLowerCase().replace(/^#/, "");
  if (!kw) return false;
  const escaped = escapeRegExp(kw);
  if (new RegExp(`(?<![a-z0-9])${escaped}s?(?![a-z0-9])`, "i").test(text)) return true;
  if (!/^[a-z0-9]+(?:[\s_-]+[a-z0-9]+)*$/.test(kw)) return false;
  // Split at punctuation first, so a phrase never matches across a comma or a full stop.
  const wanted = ` ${stemPhrase(kw)} `;
  return text
    .toLowerCase()
    .split(/[^a-z0-9\s_-]+/)
    .some((part) => ` ${stemPhrase(part)} `.includes(wanted));
}

/** True when a keyword matches one of the tags or appears in the text. */
export function keywordMatches(keyword: string, tags: readonly string[], text: string): boolean {
  const nk = normKw(keyword);
  const sk = stemPhrase(keyword);
  return tags.some((t) => normKw(t) === nk || stemPhrase(t) === sk) || keywordInText(text, keyword);
}

/**
 * Product -> the vendor or practice a posting may name instead. Only in match_profile and ranking, where a posting's
 * "Anthropic" should find the profile's "Claude Code"; never in the CV validator, which still needs the cited text to name
 * a skill. One way only: "Anthropic" in a profile is not evidence for "Claude Code". Keep it small and obvious: a tool that is
 * its own product (Cursor, Copilot) gets no alias and counts only when the profile names it.
 */
export const ALIASES: Readonly<Record<string, readonly string[]>> = {
  "Claude Code": ["Anthropic", "Claude"],
  Claude: ["Anthropic"],
  ChatGPT: ["OpenAI"],
  "GitHub Actions": ["CI", "CI/CD", "continuous integration"],
};

/**
 * How a keyword is evidenced by these tags and text: "" when stated directly, the profile's term when only an alias
 * gives it (ALIASES), null when not at all.
 */
export function evidenceFor(keyword: string, tags: readonly string[], text: string): string | null {
  if (keywordMatches(keyword, tags, text)) return "";
  const nk = normKw(keyword);
  for (const [term, implied] of Object.entries(ALIASES)) {
    if (implied.some((k) => normKw(k) === nk) && keywordMatches(term, tags, text)) return term;
  }
  return null;
}

/** A keyword as shown in match_profile: "Anthropic (via alias: Claude Code)" when only an alias gave it. */
export const showKeyword = (keyword: string, via: Readonly<Record<string, string>>): string =>
  via[keyword] ? `${keyword} (via alias: ${via[keyword]})` : keyword;

export interface BulletMatch {
  bullet: Bullet;
  matched: string[];
  /** Keyword -> the profile term that gave it, for keywords matched only through ALIASES. */
  via: Record<string, string>;
}
export interface ItemMatch {
  section: string;
  item: Item;
  /** Keywords this item gives evidence for (heading or bullets). */
  covers: string[];
  /** Keywords matched only by the heading (title, organisation or stack, or the heading's tags), not by a bullet. */
  headingOnly: string[];
  /** Best-matching bullets first. */
  bullets: BulletMatch[];
  /** Keyword -> profile term, for keywords this item gives only through ALIASES. */
  via: Record<string, string>;
}
export interface ListedMatch {
  section: string;
  text: string;
  matched: string[];
  via: Record<string, string>;
}
export interface MatchResult {
  keywords: string[];
  /** Keywords with any evidence (items or listed lines). */
  found: string[];
  /** Keywords with no evidence anywhere. */
  gaps: string[];
  /** Keywords that only appear in a loose list (for example Skills), with no supporting project or job. */
  listedOnly: string[];
  items: ItemMatch[];
  listed: ListedMatch[];
}

/**
 * Rank profile items against job-posting keywords and report which keywords have NO evidence.
 * Pure function. The "Contact" and "Never claim" sections are never used as evidence.
 */
export function matchProfile(
  profile: Profile,
  rawKeywords: string[],
  opts: { maxItems: number; bulletsPerItem: number }
): MatchResult {
  const keywords: string[] = [];
  const seen = new Set<string>();
  for (const k of rawKeywords) {
    const key = normKw(k);
    if (key && !seen.has(key)) {
      seen.add(key);
      keywords.push(k.trim().replace(/^#/, ""));
    }
  }

  const itemEvidence = new Set<string>();
  const listedEvidence = new Set<string>();
  const items: (ItemMatch & { order: number; weight: number })[] = [];
  const listed: ListedMatch[] = [];
  let order = 0;

  for (const s of profile.sections) {
    if (isContact(s) || isNeverClaim(s)) continue;

    /** Keywords these tags and text give evidence for, and which of them came through an alias. */
    const hits = (tags: readonly string[], text: string) => {
      const matched: string[] = [];
      const via: Record<string, string> = {};
      for (const k of keywords) {
        const e = evidenceFor(k, tags, text);
        if (e === null) continue;
        matched.push(k);
        if (e) via[k] = e;
      }
      return { matched, via };
    };

    for (const b of s.loose) {
      const { matched, via } = hits(b.tags, b.text);
      if (matched.length === 0) continue;
      matched.forEach((k) => listedEvidence.add(k));
      listed.push({ section: s.name, text: b.text, matched, via });
    }

    for (const item of s.items) {
      const covers = new Set<string>();
      const header = [item.title, item.org ?? ""].join(" ");
      const heading = hits(item.tags, header);
      const headingHits = new Set(heading.matched);
      headingHits.forEach((k) => covers.add(k));
      // Keywords stated directly somewhere in the item; the rest came only through an alias.
      const direct = new Set(heading.matched.filter((k) => !heading.via[k]));
      const aliasOf: Record<string, string> = { ...heading.via };

      // A bullet only counts as evidence for the keywords it states itself (its own words or tags).
      // Heading tags and the tech stack belong to the item, not to every bullet under it.
      const bulletHits = new Set<string>();
      const bullets: BulletMatch[] = item.bullets.map((bullet) => {
        const { matched, via } = hits(bullet.tags, bullet.text);
        matched.forEach((k) => {
          covers.add(k);
          bulletHits.add(k);
          if (via[k]) aliasOf[k] ??= via[k];
          else direct.add(k);
        });
        return { bullet, matched, via };
      });
      if (covers.size === 0) continue;

      covers.forEach((k) => itemEvidence.add(k));
      const headingOnly = keywords.filter((k) => headingHits.has(k) && !bulletHits.has(k));
      // Bullet evidence counts per bullet; a heading-only keyword counts once.
      const weight = bullets.reduce((sum, b) => sum + b.matched.length, 0) + headingOnly.length;
      const best = bullets
        .map((b, idx) => ({ ...b, idx }))
        .filter((b) => b.matched.length > 0)
        .sort((a, b) => b.matched.length - a.matched.length || a.idx - b.idx)
        .slice(0, opts.bulletsPerItem)
        .map(({ bullet, matched, via }) => ({ bullet, matched, via }));
      const via = Object.fromEntries(Object.entries(aliasOf).filter(([k]) => !direct.has(k)));
      items.push({ section: s.name, item, covers: keywords.filter((k) => covers.has(k)), headingOnly, bullets: best, via, order: order++, weight });
    }
  }

  items.sort((a, b) => b.covers.length - a.covers.length || b.weight - a.weight || a.order - b.order);

  const found = keywords.filter((k) => itemEvidence.has(k) || listedEvidence.has(k));
  return {
    keywords,
    found,
    gaps: keywords.filter((k) => !itemEvidence.has(k) && !listedEvidence.has(k)),
    listedOnly: keywords.filter((k) => listedEvidence.has(k) && !itemEvidence.has(k)),
    items: items.slice(0, opts.maxItems).map(({ order: _o, weight: _w, ...rest }) => rest),
    listed,
  };
}
