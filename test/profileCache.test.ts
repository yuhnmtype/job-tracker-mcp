import assert from "node:assert/strict";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { guard } from "../src/tools/shared.ts";
import { loadProfile } from "../src/profile/load.ts";
import { runMatchProfile } from "../src/tools/matchProfile.ts";
import { makeDeps } from "./fixtures/sampleTracker.ts";

const V1 = "## Skills\n- Python #python\n";
const V2 = "## Skills\n- Python #python\n- SQL #sql\n";

describe("profile cache", () => {
  let dir: string;
  let cache: string;
  before(async () => {
    dir = await mkdtemp(join(tmpdir(), "jt-pcache-"));
    cache = join(dir, "cache");
  });
  after(() => rm(dir, { recursive: true, force: true }));

  it("refreshes the copy on each good read, and uses the last one with a warning when the file is unreachable", async () => {
    const path = join(dir, "profile.md");
    await writeFile(path, V1);
    assert.equal((await loadProfile(path, cache)).cacheWarning, undefined);
    await writeFile(path, V2);
    await loadProfile(path, cache);
    await rm(path);

    const loaded = await loadProfile(path, cache);
    assert.deepEqual(loaded.profile.sections[0]!.loose.map((b) => b.text), ["Python", "SQL"], "the copy of the second read");
    assert.match(loaded.cacheWarning ?? "", /^WARNING: profile read from cache of \d{4}-\d\d-\d\d \d\d:\d\d UTC: .*profile\.md was not reachable \(ENOENT\)/);
    assert.deepEqual(await readdir(dir).then((f) => f.filter((n) => n.endsWith(".md"))), [], "the copy is never written back over the profile");
  });

  it("puts the warning at the top of the answer of a tool that used the copy", async () => {
    const path = join(dir, "tool.md");
    await writeFile(path, V1);
    await loadProfile(path, cache);
    await rm(path);
    const deps = { ...makeDeps().deps, loadProfile: () => loadProfile(path, cache) };
    const result = await guard(() => runMatchProfile(deps, { keywords: ["Python"] }));
    const text = (result.content[0] as { text: string }).text;
    assert.match(text, /^WARNING: profile read from cache of .*tool\.md was not reachable/);
    assert.match(text, /\n\nProfile match for 1 keyword\(s\)/);
    assert.equal(result.isError, undefined);
  });

  it("keeps the error when there is no copy, and never mixes up two profiles", async () => {
    const a = join(dir, "a.md");
    await writeFile(a, V1);
    await loadProfile(a, cache);
    await assert.rejects(loadProfile(join(dir, "never-read.md"), cache), /No profile file at .*never-read\.md\. Copy profile\.example\.md/);
    await assert.rejects(loadProfile(join(dir, "never-read.md"), null), /No profile file at/);
  });
});
