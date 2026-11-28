// D8: merge exact-section matches, prefix matches and vector matches into the final context set.

/**
 * exact/prefix/vector: arrays of Vectorize matches {id, score, metadata}.
 * Returns up to cfg.useTopN entries as {id (1-based citation number), score, exact, chunk}.
 */
export function mergeResults({ exact = [], prefix = [], keyword = [], vector = [] }, cfg) {
  const out = [];
  const seen = new Set();
  const push = (m, exact) => {
    if (!m || !m.id || !m.metadata || typeof m.metadata.text !== "string") return;
    if (seen.has(m.id) || out.length >= cfg.useTopN) return;
    seen.add(m.id);
    out.push({ vid: m.id, score: typeof m.score === "number" ? m.score : 0, exact, metadata: m.metadata });
  };
  const byScore = (a, b) => (b.score ?? 0) - (a.score ?? 0);
  // Exact decimal-id hits bypass the score threshold: the user named the section.
  [...exact].sort(byScore).slice(0, 3).forEach((m) => push(m, true));
  [...prefix].sort(byScore).slice(0, 2).forEach((m) => push(m, true));
  // Hybrid: the best keyword matches (already ranked by BM25) get a place even when their vector score is low.
  keyword.slice(0, 2).forEach((m) => push(m, false));
  [...vector].sort(byScore).filter((m) => (m.score ?? 0) >= cfg.minScore).forEach((m) => push(m, false));
  return out.map((r, i) => ({
    id: i + 1,
    vid: r.vid,
    source: r.metadata.source || "",
    score: r.score,
    exact: r.exact,
    title: r.metadata.docTitle || "",
    section: r.metadata.section || "",
    url: r.metadata.url || "",
    text: r.metadata.text,
  }));
}

export const toSource = (c) => ({ id: c.id, title: c.title, section: c.section, url: c.url, score: Math.round(c.score * 1000) / 1000 });
