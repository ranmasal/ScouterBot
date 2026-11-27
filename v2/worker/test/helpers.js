import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { createD1Store } from "../src/store.js";
import { getConfig } from "../src/config.js";
import { handleRequest } from "../src/index.js";

// Minimal D1 emulation on node:sqlite so the real SQL in store.js is exercised.
export function makeD1() {
  const db = new DatabaseSync(":memory:");
  db.exec(readFileSync(new URL("../schema.sql", import.meta.url), "utf8"));
  const stmt = (sql, params = []) => ({
    bind: (...p) => stmt(sql, p),
    all: async () => ({ results: db.prepare(sql).all(...params) }),
    first: async () => db.prepare(sql).get(...params) ?? null,
    run: async () => { db.prepare(sql).run(...params); return { success: true }; },
    _sql: sql, _params: params,
  });
  return {
    raw: db,
    prepare: (sql) => stmt(sql),
    batch: async (list) => {
      const out = [];
      db.exec("BEGIN");
      try { for (const s of list) out.push({ results: db.prepare(s._sql).all(...s._params) }); db.exec("COMMIT"); }
      catch (e) { db.exec("ROLLBACK"); throw e; }
      return out;
    },
  };
}

export const EXT_ORIGIN = "chrome-extension://abcdefghijklmnopabcdefghijklmnop";
const DIMS = 768;
export function fakeEmbed(text) {
  const v = new Array(DIMS).fill(0);
  for (const w of String(text).toLowerCase().match(/[a-z0-9]+/g) || []) {
    let h = 0; for (const ch of w) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
    v[h % DIMS] += 1;
  }
  const n = Math.sqrt(v.reduce((a, b) => a + b * b, 0)) || 1;
  return v.map((x) => x / n);
}
const cos = (a, b) => a.reduce((s, x, i) => s + x * b[i], 0);

export function makeAI(cfg, chatImpl) {
  const ai = {
    calls: [],
    async run(model, input) {
      ai.calls.push({ model, input });
      if (model === cfg.embedModel) return { shape: [input.text.length, DIMS], data: input.text.map(fakeEmbed) };
      return chatImpl(model, input, ai);
    },
  };
  return ai;
}

function matchFilter(md, filter) {
  if (!filter) return true;
  return Object.entries(filter).every(([k, cond]) => {
    const val = md[k];
    if (cond && typeof cond === "object") {
      if ("$in" in cond && !cond.$in.includes(val)) return false;
      if ("$eq" in cond && val !== cond.$eq) return false;
      if ("$gte" in cond && !(typeof val === "string" && val >= cond.$gte)) return false;
      if ("$lt" in cond && !(typeof val === "string" && val < cond.$lt)) return false;
      return true;
    }
    return val === cond;
  });
}

export function makeVectorize() {
  const store = new Map();
  const v = {
    store, upserts: [], deletes: [], queries: [],
    async upsert(rows) { v.upserts.push(rows.map((r) => r.id)); rows.forEach((r) => store.set(r.id, r)); return { mutationId: "m" }; },
    async getByIds(ids) { return ids.map((i) => store.get(i)).filter(Boolean).map((r) => ({ id: r.id, metadata: r.metadata })); },
    async deleteByIds(ids) { v.deletes.push(ids); ids.forEach((i) => store.delete(i)); return { mutationId: "m" }; },
    async query(vec, opts) {
      v.queries.push(opts);
      const matches = [...store.values()]
        .filter((r) => matchFilter(r.metadata, opts.filter))
        .map((r) => ({ id: r.id, score: cos(vec, r.values), metadata: r.metadata }))
        .sort((a, b) => b.score - a.score).slice(0, opts.topK);
      return { matches, count: matches.length };
    },
  };
  return v;
}

export function mkChunk(over = {}) {
  const text = over.text ?? "Lightning risk reduction: when thunder is heard, activities must move indoors.";
  return {
    id: "a".repeat(31) + (over.n ?? "1"),
    source: "gss", docTitle: "Guide to Safe Scouting", section: "Camping > Lightning Risk Reduction",
    url: "https://www.scouting.org/health-and-safety/gss/", text,
    contentHash: "b".repeat(63) + (over.h ?? "1"), fetchedAt: "2026-11-01T00:00:00Z", ...over,
  };
}

export function setup({ chatImpl, env = {}, now = () => new Date("2026-11-25T12:00:00Z"), fetchLive = null } = {}) {
  const fullEnv = { ADMIN_TOKEN: "secret-token", IP_SALT: "salt", MIN_SCORE: "0.2", EMBED_QUERY_PREFIX: "", ...env };
  const cfg = getConfig(fullEnv);
  const db = makeD1();
  const ai = makeAI(cfg, chatImpl || (() => ({ response: "Answer per policy [1]." })));
  const vectors = makeVectorize();
  const pending = [];
  const deps = { store: createD1Store(db), ai, vectors, cfg, now, ipSalt: "salt", db, fetchLive, waitUntil: (p) => pending.push(p) };
  deps.invalidate = async () => { if (deps.cache) { await deps.cache.delete(new Request("https://scouterbot.internal/cache/health")); await deps.cache.delete(new Request("https://scouterbot.internal/cache/admin-stats")); } };
  fullEnv.DB = db; fullEnv.AI = ai; fullEnv.VECTORIZE = vectors;
  const call = (path, { method = "GET", body, headers = {}, ip = "1.2.3.4", rawBody } = {}) => {
    const h = { "content-type": "application/json", "cf-connecting-ip": ip, ...(path.startsWith("/api/") ? { origin: EXT_ORIGIN } : {}), ...headers };
    for (const k of Object.keys(h)) if (h[k] === undefined) delete h[k]; // pass undefined to drop a default header
    return handleRequest(new Request("https://w.example" + path, {
      method, headers: h,
      body: rawBody !== undefined ? rawBody : body === undefined ? undefined : JSON.stringify(body),
    }), fullEnv, deps);
  };
  const admin = (path, opts = {}) => call(path, { ...opts, headers: { authorization: "Bearer secret-token", ...(opts.headers || {}) } });
  const settle = async () => { while (pending.length) await pending.shift(); };
  return { cfg, db, ai, vectors, deps, call, admin, env: fullEnv, settle, pending };
}

export async function ingestChunks(t, chunks, extra = {}) {
  const r = await t.admin("/admin/ingest", { method: "POST", body: { source: "gss", runId: "run-00000001", final: true, chunks, ...extra } });
  return { status: r.status, json: await r.json() };
}
