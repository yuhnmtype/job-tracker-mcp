import { isContact, isNeverClaim, sectionKey, type Bullet, type Item, type Profile, type Section } from "./parse.ts";
import { keywordInText, normKw } from "./match.ts";

export function renderBullet(b: Bullet): string {
  return `- ${b.text}${b.tags.length ? ` ${b.tags.map((t) => `#${t}`).join(" ")}` : ""}`;
}

export function renderItemHeading(item: Item): string {
  const parts = [item.title, item.org, item.location, item.dates, item.link].filter(Boolean).join(" | ");
  return `### ${parts}${item.tags.length ? ` ${item.tags.map((t) => `#${t}`).join(" ")}` : ""}`;
}

const withId = (line: string, id: string): string => `${line} [${id}]`;

/** A section as markdown, with the id of every citable line at its end. Contact lines cannot be cited. */
export function renderSection(s: Section): string {
  const out = [`## ${s.name}`];
  for (const b of s.loose) out.push(isContact(s) ? renderBullet(b) : withId(renderBullet(b), b.id));
  for (const it of s.items) {
    out.push(withId(renderItemHeading(it), it.id));
    for (const b of it.bullets) out.push(withId(renderBullet(b), b.id));
  }
  return out.join("\n");
}

export interface Filter {
  /** Section names to keep, matched loosely ("project" finds "Projects"). */
  sections?: string[];
  /** Keep only items and bullets carrying one of these tags (loose lines also match by word). */
  tags?: string[];
  includeContact: boolean;
}

/** Return filtered COPIES of the sections. The "Never claim" section is not returned; callers show it separately. */
export function selectSections(profile: Profile, f: Filter): Section[] {
  const wanted = f.sections?.map(sectionKey).filter(Boolean);
  const tags = f.tags?.map(normKw).filter(Boolean);
  const out: Section[] = [];

  for (const s of profile.sections) {
    if (isNeverClaim(s)) continue;
    const named = wanted?.some((w) => s.key.includes(w) || w.includes(s.key)) ?? false;
    if (wanted && wanted.length > 0 && !named) continue;
    if (isContact(s) && !f.includeContact && !named) continue;

    if (!tags || tags.length === 0) {
      out.push({ ...s });
      continue;
    }

    const hasTag = (list: readonly string[]) => list.some((t) => tags.includes(normKw(t)));
    const loose = s.loose.filter((b) => hasTag(b.tags) || f.tags!.some((t) => keywordInText(b.text, t)));
    const items: Item[] = [];
    for (const it of s.items) {
      const itemHit = hasTag(it.tags);
      const bullets = itemHit ? it.bullets : it.bullets.filter((b) => hasTag(b.tags));
      if (itemHit || bullets.length > 0) items.push({ ...it, bullets });
    }
    if (loose.length > 0 || items.length > 0) out.push({ ...s, loose, items });
  }
  return out;
}

export function neverClaimLines(profile: Profile): string[] {
  return profile.sections.filter(isNeverClaim).flatMap((s) => s.loose.map((b) => b.text));
}

/** Show at most `max` warnings, with a count of the rest. */
export function renderWarnings(warnings: string[], max = 10): string[] {
  if (warnings.length === 0) return [];
  const shown = warnings.slice(0, max).map((w) => `  - ${w}`);
  if (warnings.length > max) shown.push(`  - ...and ${warnings.length - max} more`);
  return [`Profile warnings (${warnings.length}):`, ...shown];
}
