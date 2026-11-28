// D1-backed storage: chunk registry (for skip/delete logic), per-source summary (source_stats), daily usage counters.
// Chunk TEXT lives in Vectorize metadata (<= ~9.5 KB incl. other fields; limit is 10 KiB). D1 holds only id+hash.
const SLICE = 90; // D1 allows at most 100 bound parameters per statement.
const slices = (a, n = SLICE) => { const o = []; for (let i = 0; i < a.length; i += n) o.push(a.slice(i, i + n)); return o; };
const qs = (n) => Array(n).fill("?").join(",");

export function createD1Store(db) {
  return {
    async getHashes(ids) {
      const m = new Map();
      for (const part of slices(ids)) {
        const r = await db.prepare(`SELECT id, hash FROM chunks WHERE id IN (${qs(part.length)})`).bind(...part).all();
        for (const row of r.results || []) m.set(row.id, row.hash);
      }
      return m;
    },
    async commitBatch({ source, runId, now, upserts, touchIds }) {
      const st = [];
      for (const u of upserts) {
        st.push(db.prepare(
          "INSERT INTO chunks (id, source, hash, run_id, updated_at) VALUES (?,?,?,?,?) " +
          "ON CONFLICT(id) DO UPDATE SET source=excluded.source, hash=excluded.hash, run_id=excluded.run_id, updated_at=excluded.updated_at",
        ).bind(u.id, source, u.hash, runId, now));
      }
      for (const part of slices(touchIds)) {
        st.push(db.prepare(`UPDATE chunks SET run_id=? WHERE id IN (${qs(part.length)})`).bind(runId, ...part));
      }
      st.push(db.prepare(
        "INSERT INTO source_stats (source, chunk_count, updated_at) VALUES (?, (SELECT COUNT(*) FROM chunks WHERE source=?), ?) " +
        "ON CONFLICT(source) DO UPDATE SET chunk_count=excluded.chunk_count, updated_at=excluded.updated_at",
      ).bind(source, source, now));
      await db.batch(st);
    },
    async countRun(source, runId) {
      const r = await db.prepare("SELECT COUNT(*) AS n FROM chunks WHERE source=? AND run_id=?").bind(source, runId).first();
      return r ? r.n : 0;
    },
    async staleIds(source, runId) {
      const r = await db.prepare("SELECT id FROM chunks WHERE source=? AND (run_id IS NULL OR run_id != ?)").bind(source, runId).all();
      return (r.results || []).map((x) => x.id);
    },
    async idsBySource(source) {
      const r = await db.prepare("SELECT id FROM chunks WHERE source=?").bind(source).all();
      return (r.results || []).map((x) => x.id);
    },
    async deleteIds(ids) {
      const st = slices(ids).flatMap((p) => [
        db.prepare(`DELETE FROM chunks WHERE id IN (${qs(p.length)})`).bind(...p),
        db.prepare(`DELETE FROM chunks_fts WHERE id IN (${qs(p.length)})`).bind(...p),
      ]);
      if (st.length) await db.batch(st);
    },
    /** Keyword index (hybrid retrieval): replace the rows for these chunks. Written for every chunk in a batch, changed or not. */
    async upsertFts(chunks) {
      const st = [];
      for (const p of slices(chunks.map((c) => c.id))) st.push(db.prepare(`DELETE FROM chunks_fts WHERE id IN (${qs(p.length)})`).bind(...p));
      for (const c of chunks) {
        st.push(db.prepare("INSERT INTO chunks_fts (id, source, doc_title, section, url, text) VALUES (?,?,?,?,?,?)")
          .bind(c.id, c.source, c.docTitle || "", c.section || "", c.url || "", c.text || ""));
      }
      if (st.length) await db.batch(st);
    },
    /** BM25 keyword search. `match` is an FTS5 query built by query.js keywordQuery(). */
    async searchFts(match, limit = 5) {
      const r = await db.prepare("SELECT id, source, doc_title, section, url, text, bm25(chunks_fts, 0, 0, 0, 2.0, 0, 1.0) AS rank FROM chunks_fts WHERE chunks_fts MATCH ? ORDER BY rank LIMIT ?").bind(match, limit).all();
      return r.results || [];
    },
    /** Recount a source after deletions (keeps updated_at). */
    async recount(source) {
      await db.prepare("UPDATE source_stats SET chunk_count=(SELECT COUNT(*) FROM chunks WHERE source=?) WHERE source=?").bind(source, source).run();
    },
    async dropSource(source) {
      await db.prepare("DELETE FROM source_stats WHERE source=?").bind(source).run();
    },
    async stats() {
      const r = await db.prepare("SELECT source, chunk_count, updated_at FROM source_stats").all();
      const sources = {};
      const updatedAt = {};
      let chunks = 0;
      let latest = null;
      for (const x of r.results || []) {
        if (x.chunk_count > 0) { sources[x.source] = x.chunk_count; chunks += x.chunk_count; }
        updatedAt[x.source] = x.updated_at;
        if (!latest || x.updated_at > latest) latest = x.updated_at;
      }
      return { chunks, sources, updatedAt, indexUpdatedAt: latest };
    },
    async getUsage(day, keys) {
      const r = await db.prepare(`SELECT k, n FROM usage WHERE day=? AND k IN (${qs(keys.length)})`).bind(day, ...keys).all();
      const o = {};
      for (const row of r.results || []) o[row.k] = row.n;
      return o;
    },
    async bumpUsage(day, keys) {
      const res = await db.batch(keys.map((k) =>
        db.prepare("INSERT INTO usage (day, k, n) VALUES (?,?,1) ON CONFLICT(day,k) DO UPDATE SET n=n+1 RETURNING k, n").bind(day, k)));
      const o = {};
      for (const r of res) for (const row of r.results || []) o[row.k] = row.n;
      return o;
    },
    /** Add an amount (e.g. neurons spent) to a daily counter. */
    async addUsage(day, k, amount) {
      if (!(amount > 0)) return;
      await db.prepare("INSERT INTO usage (day, k, n) VALUES (?,?,?) ON CONFLICT(day,k) DO UPDATE SET n=n+excluded.n").bind(day, k, Math.ceil(amount)).run();
    },
    async cleanupUsage(beforeDay) {
      await db.prepare("DELETE FROM usage WHERE day < ?").bind(beforeDay).run();
    },
  };
}
