import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { defaultProfilePath } from "../profile/load.ts";
import { slug, toAscii } from "../profile/parse.ts";

export const CV_FORMATS = ["docx", "pdf", "txt"] as const;
export type CvFormat = (typeof CV_FORMATS)[number];

/** JOB_TRACKER_OUTPUT, or a "cv" folder next to the private profile, which is outside the repo. */
export function defaultCvDir(env: NodeJS.ProcessEnv = process.env): string {
  return resolve(env.JOB_TRACKER_OUTPUT?.trim() || join(dirname(defaultProfilePath(env)), "cv"));
}

const safe = (s: string): string => toAscii(s).replace(/[^A-Za-z0-9-]+/g, "_").slice(0, 60).replace(/^[_-]+|[_-]+$/g, "");

/** Write one CV's files as a set with the same name. An existing CV is never replaced: the new set gets -2, -3... */
export async function writeCvFiles(
  root: string,
  cv: { name: string; company: string; date: string },
  files: { format: CvFormat; data: string | Buffer }[]
): Promise<string[]> {
  const dir = join(root, `${cv.date}-${slug(cv.company).slice(0, 60)}`);
  await mkdir(dir, { recursive: true });
  const base = join(dir, `${safe(cv.name) || "Name"}_CV_${safe(cv.company) || "Company"}`);
  let stem = base;
  for (let n = 2; CV_FORMATS.some((f) => existsSync(`${stem}.${f}`)); n++) stem = `${base}-${n}`;
  const paths: string[] = [];
  for (const { format, data } of files) {
    const path = `${stem}.${format}`;
    await writeFile(path, data, { flag: "wx" }); // "wx" fails rather than overwrite
    paths.push(path);
  }
  return paths;
}
