import test from "node:test";
import assert from "node:assert/strict";
import { setup, mkChunk, ingestChunks } from "./helpers.js";
import { sha32, mergeChunkTexts } from "../src/expand.js";

const INSTALL = "11111111-2222-3333-4444-555555555555";
const chat = (t, body) => t.call("/api/chat", { method: "POST", body: { installId: INSTALL, ...body } });
const SECTION = "Aquatics Safety › Safe Swim Defense";

async function sectionChunks(n, section = SECTION) {
  const out = [];
  for (let i = 0; i < n; i++) {
    out.push(mkChunk({
      id: await sha32(`gss|${section}|${i}`), section, h: String(i),
      text: i === 0
        ? `Guide to Safe Scouting › ${section}\nSafe Swim Defense intro lists the eight points.`
        : `Guide to Safe Scouting › ${section}\nPoint ${i}: widgetword${i} requirement text for swimming.`,
    }));
  }
  return out;
}

test("hit in a long section merges sibling chunks into one SOURCE block", async () => {
  let prompt = "";
  const t = setup({ chatImpl: (_m, input) => { prompt = JSON.stringify(input.messages); return { response: "See [1]." }; } });
  const chunks = await sectionChunks(6);
  await ingestChunks(t, chunks);
  // Query matches only chunk 3's unique word.
  const r = await chat(t, { message: "widgetword3 swimming requirement", mode: "policy" });
  const j = await r.json();
  assert.equal(r.status, 200);
  // All six chunks' content should be in the prompt.
  const pos = [0, 1, 2, 3, 4, 5].map((i) => prompt.indexOf(i === 0 ? "intro lists the eight points" : `widgetword${i}`));
  assert.ok(pos.every((p) => p > 0), `all six chunks' text in the prompt: ${pos}`);
  assert.deepEqual([...pos].sort((a, b) => a - b), pos, "reading order preserved");
  // Merged into ONE source block, not six.
  const sourceCount = (prompt.match(/SOURCE \d+ BEGIN/g) || []).length;
  assert.equal(sourceCount, 1, "expanded section merged into 1 SOURCE block");
  // Heading prefix should be stripped (not repeated 6 times).
  const headingCount = (prompt.match(/Guide to Safe Scouting › Aquatics Safety/g) || []).length;
  assert.ok(headingCount <= 1, `heading appears at most once, not ${headingCount} times`);
});

test("EXPAND_SECTIONS=0 turns expansion off", async () => {
  let prompt = "";
  const t = setup({ env: { EXPAND_SECTIONS: "0", USE_TOP_N: "1" }, chatImpl: (_m, input) => { prompt = JSON.stringify(input.messages); return { response: "ok [1]" }; } });
  await ingestChunks(t, await sectionChunks(6));
  await chat(t, { message: "widgetword3 swimming requirement", mode: "policy" });
  assert.ok(prompt.includes("widgetword3")); assert.ok(!prompt.includes("widgetword5"));
});

test("context is capped at CONTEXT_MAX_CHUNKS (merged sections count as 1)", async () => {
  let prompt = "";
  const t = setup({ env: { CONTEXT_MAX_CHUNKS: "3" }, chatImpl: (_m, input) => { prompt = JSON.stringify(input.messages); return { response: "ok [1]" }; } });
  await ingestChunks(t, await sectionChunks(8));
  await chat(t, { message: "widgetword6 swimming requirement", mode: "policy" });
  // Merged section is 1 chunk; plus up to 2 more from other results.
  assert.ok(prompt.includes("widgetword6"), "hit text is in the prompt");
  const n = (prompt.match(/SOURCE \d+ BEGIN/g) || []).length;
  assert.ok(n <= 3, `at most 3 SOURCE blocks, got ${n}`);
});

test("ids that don't belong to the hit's section are ignored; missing getByIds falls back", async () => {
  const t = setup({ chatImpl: () => ({ response: "ok [1]" }) });
  await ingestChunks(t, [mkChunk({ n: "1", text: "solo chunk lightning thunder" })]);
  delete t.deps.vectors.getByIds; // older binding / mock without getByIds
  const r = await chat(t, { message: "lightning thunder", mode: "policy" });
  assert.equal(r.status, 200);
  assert.equal((await r.json()).sources.length, 1);
});

test("mergeChunkTexts strips headings and deduplicates overlap", () => {
  const texts = [
    "Guide to Safe Scouting › Safety\nFirst chunk about safety rules. The end of chunk one has overlap text here.",
    "Guide to Safe Scouting › Safety\noverlap text here.\nSecond chunk continues with new content.",
    "Guide to Safe Scouting › Safety\nThird chunk standalone with no overlap.",
  ];
  const merged = mergeChunkTexts(texts);
  // Heading stripped.
  assert.ok(!merged.includes("Guide to Safe Scouting ›"), "heading stripped");
  // All content present.
  assert.ok(merged.includes("First chunk about safety rules"), "first chunk content");
  assert.ok(merged.includes("Second chunk continues"), "second chunk content");
  assert.ok(merged.includes("Third chunk standalone"), "third chunk content");
  // Overlap not duplicated.
  const count = (merged.match(/overlap text here/g) || []).length;
  assert.equal(count, 1, `overlap text appears once, not ${count} times`);
});

test("mergeChunkTexts handles single chunk", () => {
  const merged = mergeChunkTexts(["Guide to Safe Scouting › Safety\nSingle chunk content."]);
  assert.equal(merged, "Single chunk content.");
});

test("mergeChunkTexts handles empty array", () => {
  assert.equal(mergeChunkTexts([]), "");
});
