import assert from "node:assert/strict";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { cleanText, decodeEntities } from "../src/cv/schema.ts";
import { loadDoc, saveDoc } from "../src/cv/store.ts";
import { runBuildLetter } from "../src/tools/buildLetter.ts";
import { runGetDocument, runGetPosting, runSavePosting } from "../src/tools/documents.ts";
import { makeDeps } from "./fixtures/sampleTracker.ts";

describe("decodeEntities", () => {
  it("decodes named and numeric entities once, and leaves the rest", () => {
    assert.equal(decodeEntities("Analysis &amp; Automation &lt;b&gt; &quot;x&quot; it&#39;s &#x27;y&#x27; &#163;5"), `Analysis & Automation <b> "x" it's 'y' £5`);
    assert.equal(decodeEntities("&amp;lt;"), "&lt;");
    assert.equal(decodeEntities("R&D & AT&T &nbsp; &#0; &#xFFFFFF;"), "R&D & AT&T &nbsp; &#0; &#xFFFFFF;");
    assert.equal(cleanText("Data&#10;Analysis &AMP; Automation"), "Data Analysis & Automation");
  });
});

describe("document store", () => {
  let dir: string;
  before(async () => (dir = await mkdtemp(join(tmpdir(), "jt-store-"))));
  after(() => rm(dir, { recursive: true, force: true }));

  it("round-trips a document under an id made from its content", async () => {
    const entry = { kind: "cv" as const, document: { a: "x & y" }, text: "x & y", pages: 1, lastPageLines: 40 };
    const id = await saveDoc(dir, entry);
    assert.match(id, /^cv-[0-9a-f]{12}$/);
    assert.deepEqual(await loadDoc(dir, id), { id, ...entry });
    // Same content, same id, one file; other content, another id.
    assert.equal(await saveDoc(dir, entry), id);
    assert.notEqual(await saveDoc(dir, { ...entry, document: { a: "z" } }), id);
    assert.equal((await readdir(dir)).length, 2);
    // The same document again refreshes its text and report; a different one under the same id is refused.
    await saveDoc(dir, { ...entry, report: "new" });
    assert.equal((await loadDoc(dir, id))!.report, "new");
    await writeFile(join(dir, `${id}.json`), JSON.stringify({ id, ...entry, document: { a: "other" } }));
    await assert.rejects(saveDoc(dir, entry), /already holds a different document/);
  });

  it("survives many saves of the same document at once, and leaves no temporary file", async () => {
    const entry = { kind: "cv" as const, document: { race: 1 }, text: "t" };
    const ids = await Promise.all(Array.from({ length: 20 }, (_, i) => saveDoc(dir, { ...entry, report: `r${i}` })));
    assert.equal(new Set(ids).size, 1);
    assert.deepEqual((await loadDoc(dir, ids[0]!))!.document, entry.document);
    assert.deepEqual((await readdir(dir)).filter((f) => f.endsWith(".tmp")), []);
  });

  it("knows nothing of a malformed or missing id, and never leaves its folder", async () => {
    for (const id of ["cv-000000000000", "cv-../../etc", "../cv-1a2b3c4d5e6f", "", "letter-1a2b3c4d5e6f"]) assert.equal(await loadDoc(dir, id), undefined, id);
  });

  it("serves postings and documents through the tools, exactly as stored", async () => {
    const { deps } = makeDeps();
    deps.docDir = () => dir;
    const saved = await runSavePosting(deps, { text: "Data Analysis &amp; Automation Intern\nLondon" });
    const postingId = /postingId: (\S+)/.exec(saved.text)![1]!;
    assert.equal((await runGetPosting(deps, { postingId })).text, `postingId: ${postingId}\n\nData Analysis & Automation Intern\nLondon`);
    assert.equal((await runGetPosting(deps, { postingId: "posting-000000000000" })).ok, false);
    // A posting id is not a document id, nor the other way round.
    assert.equal((await runGetDocument(deps, { docId: postingId })).ok, false);

    const letter = {
      target: { company: "Acme", role: "Data &amp; AI Placement" },
      kind: "indeed-message" as const,
      paragraphs: [{ text: "Careful clear reports help people decide. ".repeat(12).trim(), sources: ["contact#1"] }],
    };
    const profile = "## Contact\n- Name: Sam Example\n## Experience\n### Analyst | Example | 2026\n- Wrote reports";
    const { deps: lettered } = makeDeps({}, {}, profile);
    lettered.docDir = () => dir;
    letter.paragraphs[0]!.sources = ["experience/analyst#1"];
    const built = await runBuildLetter(lettered, { letter });
    assert.ok(built.ok, built.text);
    const docId = /docId: (\S+)/.exec(built.text)![1]!;
    const got = await runGetDocument(lettered, { docId });
    const stored = await loadDoc(dir, docId);
    assert.equal((stored!.document as { letter: typeof letter }).letter.target.role, "Data & AI Placement");
    assert.ok(got.text.includes(JSON.stringify(stored!.document, null, 2)) && got.text.includes(`Text:\n${stored!.text}\n\nReport:\n${stored!.report}`), got.text);
    assert.ok(built.text.includes(stored!.text));
  });
});
