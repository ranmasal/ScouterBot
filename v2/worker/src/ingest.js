// POST /admin/ingest, DELETE /admin/source/:source. Dependencies injected: {store, ai, vectors, cfg, now}.
import { validateIngestBody, buildMetadata, isValidSource } from "./chunks.js";
import { embed } from "./ai.js";

const VEC_BATCH = 100;
const enc = new TextEncoder();
/** Change-detection fingerprint: any change to text OR to what citations show (url, section, title) forces an upsert. */
export async function fingerprint(c) {
  const d = new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode([c.contentHash.toLowerCase(), c.url, c.section, c.docTitle].join("\n"))));
  return [...d].map((x) => x.toString(16).padStart(2, "0")).join("");
}
const part = (a, n) => { const o = []; for (let i = 0; i < a.length; i += n) o.push(a.slice(i, i + n)); return o; };

export async function ingest(deps, rawBody) {
  const { store, ai, vectors, cfg, now } = deps;
  const v = validateIngestBody(rawBody);
  if (v.error) return { status: 400, body: { error: { code: "bad_request", message: v.error } } };
  const { source, runId, final, chunks } = v.value;
  const stamp = now().toISOString();

  // 1) Which chunks are new or changed? (same id + same contentHash + same url/section/title => skip, no embedding)
  const known = await store.getHashes(chunks.map((c) => c.id));
  const changed = [];
  const touchIds = [];
  const fps = new Map();
  for (const c of chunks) fps.set(c.id, await fingerprint(c));
  for (const c of chunks) {
    if (known.get(c.id) === fps.get(c.id)) touchIds.push(c.id);
    else changed.push(c);
  }

  // 2) Embed + upsert only the changed ones. Vectorize first, D1 second: a failure in between only causes a harmless re-embed on retry.
  let upserted = 0;
  if (changed.length) {
    const texts = changed.map((c) => `${c.docTitle} - ${c.section}\n${c.text}`.slice(0, 2400));
    let vecs;
    try { vecs = await embed(ai, cfg, texts); }
    catch (e) { return { status: 502, body: { error: { code: "upstream", message: "Embedding failed (" + (e && e.message === "embedding_dims" ? "wrong dimensions" : "AI error") + ")." } } }; }
    const rows = changed.map((c, i) => ({ id: c.id, values: vecs[i], metadata: buildMetadata(c) }));
    for (const p of part(rows, VEC_BATCH)) await vectors.upsert(p);
    upserted = changed.length;
  }
  await store.commitBatch({
    source, runId, now: stamp,
    upserts: changed.map((c) => ({ id: c.id, hash: fps.get(c.id) })),
    touchIds,
  });
  // Keyword index for every chunk in the batch (no AI cost), so a plain re-push backfills it.
  try { await store.upsertFts(chunks); } catch { /* table missing on an old database: vector search still works */ }

  // 3) Final batch: delete chunks of this source not seen in this run.
  let deleted = 0;
  if (final) {
    const seen = await store.countRun(source, runId);
    if (seen === 0) {
      return { status: 400, body: { error: { code: "bad_request", message: "final=true but no chunks were recorded for this runId; refusing to delete the whole source (use DELETE /admin/source/:source)." } } };
    }
    const stale = await store.staleIds(source, runId);
    for (const p of part(stale, VEC_BATCH)) await vectors.deleteByIds(p);
    await store.deleteIds(stale);
    await store.recount(source);
    deleted = stale.length;
    await store.cleanupUsage(new Date(now().getTime() - 3 * 86400000).toISOString().slice(0, 10));
  }
  await deps.invalidate?.();
  return { status: 200, body: { upserted, skipped: touchIds.length, deleted } };
}

export async function deleteSource(deps, source) {
  const { store, vectors } = deps;
  if (!isValidSource(source)) return { status: 400, body: { error: { code: "bad_request", message: "bad source id" } } };
  const ids = await store.idsBySource(source);
  for (const p of part(ids, VEC_BATCH)) await vectors.deleteByIds(p);
  await store.deleteIds(ids);
  await store.dropSource(source);
  await deps.invalidate?.();
  return { status: 200, body: { deleted: ids.length } };
}
