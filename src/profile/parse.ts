/**
 * Master profile: a plain markdown file holding the facts a CV or cover letter may use.
 *
 *   ## Section
 *   - loose line (e.g. "Languages: Python, TypeScript")
 *   ### Title | Organisation | Dates #optional #item-tags
 *   - Achievement written as a fact #tag #another-tag
 *
 * After the title, heading parts are recognised by content, not position: a part with a year or
 * "present" is the dates, a part that looks like a URL is the link, the first other part is the
 * organisation and any further parts are the location. So "Title | Org | Remote | Jun 2026 - Now"
 * and "Title | Tech stack | Oct 2026 - present | github.com/x/y" both parse correctly.
 *
 * Tags go at the END of a line. Everything else is free text.
 */
export interface Bullet {
  /** "<itemId>#<n>", or "<sectionKey>#<n>" for a loose line. 1-based. */
  id: string;
  text: string;
  tags: string[];
  /** 1-based line number in the file. */
  line: number;
}

export interface Item {
  /** "<sectionKey>/<slug of title>", with -2, -3... for a repeated title. */
  id: string;
  title: string;
  org?: string;
  dates?: string;
  /** Extra heading part(s) that are neither dates nor a link, e.g. "Remote, Vietnam". */
  location?: string;
  /** A heading part that looks like a URL, e.g. "github.com/user/repo". */
  link?: string;
  /** Tags written on the heading line; they apply to every bullet of the item. */
  tags: string[];
  bullets: Bullet[];
  line: number;
}

export interface Section {
  name: string;
  /** Lowercase letters and digits only, e.g. "neverclaim". */
  key: string;
  items: Item[];
  /** Bullets directly under the section heading (Contact, Skills, "Never claim"...). */
  loose: Bullet[];
  line: number;
}

export interface Profile {
  sections: Section[];
  warnings: string[];
}

const TAG = /#([A-Za-z][A-Za-z0-9+._-]*)/g;
const TAG_TAIL = /(?:\s+#[A-Za-z][A-Za-z0-9+._-]*)+\s*$/;
const PLACEHOLDER = /\b(?:TODO|TBD|XXX|FIXME)\b|<[^<>\n]+>/;
const STANDARD_SECTIONS = ["education", "experience", "project", "skill"] as const;

/** Letters without accents ("Nhật Đỗ" -> "Nhat Do"); anything else outside ASCII is dropped. */
export const toAscii = (s: string): string =>
  s.replace(/đ/g, "d").replace(/Đ/g, "D").normalize("NFKD").replace(/[^\x20-\x7e]/g, "");
export const slug = (s: string): string =>
  toAscii(s).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "untitled";
export const sectionKey = (name: string): string => name.toLowerCase().replace(/[^a-z0-9]/g, "");
export const isContact = (s: Section): boolean => s.key.startsWith("contact");
export const isNeverClaim = (s: Section): boolean => ["neverclaim", "donotclaim", "dontclaim"].includes(s.key);

/** Split trailing #tags off a line. "Ranked #1" and "C#" are not tags: a tag must start with a letter and follow a space. */
const LINK = /^(?:https?:\/\/)?(?:www\.)?[a-z0-9-]+(?:\.[a-z0-9-]+)+\/\S*$/i;
const DATE = /\b(?:19|20)\d{2}\b|\b(?:present|now|current|ongoing)\b/i;

/** Split an item heading ("Title | part | part ...") into its fields by what each part looks like. */
export function splitHeading(heading: string): Pick<Item, "title" | "org" | "dates" | "location" | "link"> {
  const [title = "", ...rest] = heading.split("|").map((p) => p.trim());
  const parts = rest.filter(Boolean);
  const link = parts.find((p) => LINK.test(p));
  const dates = parts.find((p) => p !== link && DATE.test(p));
  const others = parts.filter((p) => p !== link && p !== dates);
  return {
    title,
    org: others[0] || undefined,
    dates: dates || undefined,
    location: others.slice(1).join(", ") || undefined,
    link: link || undefined,
  };
}

export function splitTags(raw: string): { text: string; tags: string[] } {
  const m = TAG_TAIL.exec(raw);
  if (!m) return { text: raw.trim(), tags: [] };
  const tags = [...m[0].matchAll(TAG)].map((t) => t[1]!.toLowerCase().replace(/[._-]+$/, "")).filter(Boolean);
  return { text: raw.slice(0, m.index).trim(), tags: [...new Set(tags)] };
}

/** Give every item, bullet and loose line the id a CV cites. Two sections with the same name share one numbering. */
function assignIds(sections: Section[]): void {
  const taken = new Set<string>();
  const looseCount = new Map<string, number>();
  for (const s of sections) {
    for (const b of s.loose) {
      const n = (looseCount.get(s.key) ?? 0) + 1;
      looseCount.set(s.key, n);
      b.id = `${s.key}#${n}`;
    }
    for (const it of s.items) {
      const base = `${s.key}/${slug(it.title)}`;
      it.id = base;
      for (let n = 2; taken.has(it.id); n++) it.id = `${base}-${n}`;
      taken.add(it.id);
      it.bullets.forEach((b, i) => (b.id = `${it.id}#${i + 1}`));
    }
  }
}

export function parseProfile(text: string): Profile {
  // Blank out HTML comments but keep their newlines, so line numbers stay correct.
  const cleaned = text.replace(/<!--[\s\S]*?-->/g, (c) => c.replace(/[^\n]/g, ""));
  const lines = cleaned.split(/\r?\n/);

  const sections: Section[] = [];
  const warnings: string[] = [];
  const placeholderLines: number[] = [];
  const ignoredLines: { line: number; section?: string }[] = [];
  let section: Section | null = null;
  let item: Item | null = null;

  for (let i = 0; i < lines.length; i++) {
    const lineNo = i + 1;
    const line = (lines[i] ?? "").trim();
    if (!line) continue;
    if (PLACEHOLDER.test(line)) placeholderLines.push(lineNo);

    let m: RegExpExecArray | null;
    if ((m = /^##\s+(.+)$/.exec(line))) {
      const name = m[1]!.trim();
      section = { name, key: sectionKey(name), items: [], loose: [], line: lineNo };
      sections.push(section);
      item = null;
    } else if (/^#\s/.test(line)) {
      // document title: ignored
    } else if ((m = /^###\s+(.+)$/.exec(line))) {
      const { text: heading, tags } = splitTags(m[1]!);
      const fields = splitHeading(heading);
      if (!section) {
        warnings.push(`Item "${fields.title}" (line ${lineNo}) is above the first "## Section" and was ignored.`);
        item = null;
      } else {
        item = { id: "", ...fields, tags, bullets: [], line: lineNo };
        section.items.push(item);
      }
    } else if ((m = /^[-*]\s+(.+)$/.exec(line))) {
      const { text: body, tags } = splitTags(m[1]!);
      if (!body) continue;
      const bullet: Bullet = { id: "", text: body, tags, line: lineNo };
      if (item) item.bullets.push(bullet);
      else if (section) section.loose.push(bullet);
      else warnings.push(`Line ${lineNo} is above the first "## Section" and was ignored.`);
    } else {
      ignoredLines.push({ line: lineNo, section: section?.name });
    }
  }

  assignIds(sections);

  if (sections.length === 0) {
    warnings.push('No "## Section" headings found.');
  } else {
    const missing = STANDARD_SECTIONS.filter((k) => !sections.some((s) => s.key.includes(k)));
    if (missing.length) warnings.push(`No section found for: ${missing.join(", ")} (expected Education, Experience, Projects, Skills).`);
  }
  if (ignoredLines.length) {
    const nums = ignoredLines.map((l) => l.line);
    const shown = nums.length > 20 ? `${nums.slice(0, 20).join(", ")} and ${nums.length - 20} more` : nums.join(", ");
    const where = [...new Set(ignoredLines.map((l) => l.section).filter(Boolean))];
    warnings.push(
      `${nums.length} line(s) are not headings or "- " bullets, so they were ignored: line(s) ${shown}` +
        (where.length ? ` (in ${where.join(", ")})` : "") +
        `. Start each fact with "- " to keep it.`
    );
  }
  if (placeholderLines.length) {
    warnings.push(`Placeholder text (TODO, TBD, XXX or <...>) is still on line(s) ${placeholderLines.slice(0, 8).join(", ")}.`);
  }

  const seen = new Set<string>();
  let untagged = 0;
  let untaggedExample = "";
  for (const s of sections) {
    for (const it of s.items) {
      const id = `${s.key}|${it.title}|${it.org ?? ""}`.toLowerCase();
      if (seen.has(id)) warnings.push(`Duplicate item "${it.title}" in ${s.name} (line ${it.line}).`);
      seen.add(id);
      if (it.bullets.length === 0) warnings.push(`Item "${it.title}" (line ${it.line}) has no bullets.`);
      if (!it.dates && (s.key.includes("education") || s.key.includes("experience"))) {
        warnings.push(`Item "${it.title}" (line ${it.line}) has no dates.`);
      }
      if (it.tags.length === 0) {
        for (const b of it.bullets) {
          if (b.tags.length === 0) {
            untagged++;
            untaggedExample ||= it.title;
          }
        }
      }
    }
  }
  if (untagged > 0) {
    warnings.push(
      `${untagged} bullet(s) have no tags (for example under "${untaggedExample}"). match_profile can still use their words, but tags make matching more reliable.`
    );
  }

  return { sections, warnings };
}

/** Every distinct tag used anywhere in the profile, sorted. */
export function allTags(profile: Profile): string[] {
  const tags = new Set<string>();
  for (const s of profile.sections) {
    for (const b of s.loose) b.tags.forEach((t) => tags.add(t));
    for (const it of s.items) {
      it.tags.forEach((t) => tags.add(t));
      for (const b of it.bullets) b.tags.forEach((t) => tags.add(t));
    }
  }
  return [...tags].sort();
}
