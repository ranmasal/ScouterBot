// Section expansion: long guide sections are split into several chunks that share one heading path.
// When a search hit lands in such a section, bring in ALL of its chunks, in reading order, and MERGE
// them into a single continuous text so the model sees the whole section as one coherent document
// (e.g. all eight Safe Swim Defense points) instead of 10 fragments with repeated headings.
// Chunk ids are sha256(`${source}|${section}|${index}`).slice(0,32) (API.md), so sibling ids can be rebuilt without a re-crawl.

const MAX_SIBLINGS = 40;  // highest chunk index probed per section
const GET_BATCH = 20;     // Vectorize getByIds batch size

export async function sha32(s) {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, 32);
}

/** Strip the repeated heading path (e.g. "Guide to Safe Scouting › Aquatics Safety › …\n") from chunk text. */
function stripHeading(text) {
  const nl = text.indexOf("\n");
  if (nl > 0 && text.slice(0, nl).includes("›")) return text.slice(nl + 1).trimStart();
  return text;
}

/** Find the longest suffix of `a` that equals a prefix of `b` (overlap at a chunk boundary). */
function findOverlap(a, b) {
  const maxLen = Math.min(a.length, b.length, 300);
  for (let len = maxLen; len >= 10; len--) {
    if (b.startsWith(a.slice(-len))) return len;
  }
  return 0;
}

/** Merge an ordered array of chunk texts into one continuous text, removing heading prefixes and deduplicating overlap. */
export function mergeChunkTexts(texts) {
  if (!texts.length) return "";
  const stripped = texts.map(stripHeading);
  let merged = stripped[0];
  for (let i = 1; i < stripped.length; i++) {
    const overlap = findOverlap(merged, stripped[i]);
    if (overlap > 0) {
      merged += stripped[i].slice(overlap);
    } else {
      merged += "\n" + stripped[i];
    }
  }
  return merged;
}

/**
 * base: output of mergeResults ({id, score, exact, vid, source, title, section, url, text}).
 * Returns a re-numbered list (id 1..n) with expanded sections merged into single entries.
 * Falls back to `base` on any problem.
 */
export async function expandSections(vectors, base, cfg) {
  const nSections = cfg.expandSections ?? 2;
  const maxChunks = cfg.contextMaxChunks ?? 12;
  if (!nSections || !vectors || typeof vectors.getByIds !== "function" || !base.length) return base;
  try {
    // Distinct (source, section) pairs in order of best hit.
    const pairs = [];
    for (const h of base) {
      if (!h.source || !h.section) continue;
      const key = `${h.source}\u0000${h.section}`;
      if (!pairs.find((p) => p.key === key)) pairs.push({ key, source: h.source, section: h.section, score: h.score, hitVids: new Set() });
      pairs.find((p) => p.key === key).hitVids.add(h.vid);
    }
    const chosen = pairs.slice(0, nSections);
    const expanded = [];
    for (const p of chosen) {
      const ids = await Promise.all(Array.from({ length: MAX_SIBLINGS }, (_, i) => sha32(`${p.source}|${p.section}|${i}`)));
      const order = new Map(ids.map((id, i) => [id, i]));
      const found = [];
      for (let i = 0; i < ids.length; i += GET_BATCH) {
        const got = await vectors.getByIds(ids.slice(i, i + GET_BATCH));
        for (const v of got || []) {
          const m = v && v.metadata;
          if (m && m.source === p.source && m.section === p.section && typeof m.text === "string") found.push({ vid: v.id, idx: order.get(v.id) ?? 999, metadata: m });
        }
      }
      found.sort((a, b) => a.idx - b.idx);
      if (found.length > 1) expanded.push({ ...p, siblings: found });
    }
    if (!expanded.length) return base;

    const out = [];
    const used = new Set();
    const add = (h) => { if (!used.has(h.vid) && out.length < maxChunks) { used.add(h.vid); out.push(h); } };
    for (const e of expanded) {
      // Merge all sibling chunks into one continuous text block.
      const mergedText = mergeChunkTexts(e.siblings.map((s) => s.metadata.text));
      const first = e.siblings[0];
      // Mark all sibling vids as used so they don't appear again individually.
      e.siblings.forEach((s) => used.add(s.vid));
      if (out.length < maxChunks) {
        out.push({
          vid: first.vid,
          score: e.score,
          exact: false,
          source: e.source,
          title: first.metadata.docTitle || "",
          section: e.section,
          url: first.metadata.url || "",
          text: mergedText,
        });
      }
    }
    // Remaining original hits from other sections, if budget allows.
    base.filter((h) => !chosen.some((c) => c.source === h.source && c.section === h.section) || !expanded.some((e) => e.source === h.source && e.section === h.section))
      .forEach((h) => add(h));
    return out.map((h, i) => ({ ...h, id: i + 1 }));
  } catch {
    return base;
  }
}
