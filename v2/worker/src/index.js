// Thin fetch handler. Logging policy (D13): only route, status and timing. Never message/history/page text, never error messages.
import { getConfig } from "./config.js";
import { createD1Store } from "./store.js";
import { handleChat } from "./chat.js";
import { embed } from "./ai.js";
import { handleFeedback, feedbackSummary } from "./feedback.js";
import { handleInterpret } from "./interpret.js";
import { handleTroop } from "./troop.js";
import { handleAgent } from "./agent.js";
import { handleAgent3 } from "./agent-v3.js";
import { meteredAi } from "./budget.js";
import { utcDay } from "./ratelimit.js";
import { ingest, deleteSource } from "./ingest.js";
import { jsonResponse, errorBody, corsHeaders, isAdmin, readJson, isAllowedOrigin, isJsonContentType } from "./http.js";

const STATS_TTL = 60; // seconds: health/admin-stats JSON is cached this long (Cache API)
const cacheKey = (name) => new Request(`https://scouterbot.internal/cache/${name}`);

export function makeDeps(env, ctx) {
  const cache = globalThis.caches && globalThis.caches.default ? globalThis.caches.default : null;
  // No fallback salt: if IP_SALT is unset the chat route fails closed (503 not_ready).
  const deps = { store: createD1Store(env.DB), ai: env.AI, vectors: env.VECTORIZE, cfg: getConfig(env), now: () => new Date(), ipSalt: env.IP_SALT || "", cache,
    db: env.DB, fetchLive: (u, init) => fetch(u, init), waitUntil: ctx && ctx.waitUntil ? (p) => ctx.waitUntil(p) : null };
  if (env.AI) deps.ai = meteredAi(env.AI, deps.store, deps.now, deps.waitUntil);
  deps.invalidate = () => invalidateStats(deps);
  return deps;
}

/** Read-through cache for small JSON payloads. Cache failures never break the request. (Cache API is a no-op on *.workers.dev; it works on custom domains.) */
async function cachedJson(deps, name, compute) {
  const cache = deps.cache;
  if (cache) {
    try {
      const hit = await cache.match(cacheKey(name));
      if (hit) return await hit.json();
    } catch { /* fall through */ }
  }
  const value = await compute();
  if (cache) {
    try {
      await cache.put(cacheKey(name), new Response(JSON.stringify(value), { headers: { "content-type": "application/json", "cache-control": `public, max-age=${STATS_TTL}` } }));
    } catch { /* ignore */ }
  }
  return value;
}

async function invalidateStats(deps) {
  if (!deps.cache) return;
  try { await Promise.all([deps.cache.delete(cacheKey("health")), deps.cache.delete(cacheKey("admin-stats"))]); } catch { /* ignore */ }
}

async function route(request, env, deps, url) {
  const { pathname } = url;
  const method = request.method;
  const cors = corsHeaders(request.headers.get("origin"), pathname, deps.cfg.allowedExtensionIds);
  const reply = (status, body, extra = {}) => jsonResponse(status, body, { ...cors, ...extra });

  if (pathname.startsWith("/api/")) {
    if (method === "OPTIONS") {
      return Object.keys(cors).length ? new Response(null, { status: 204, headers: cors }) : new Response(null, { status: 403 });
    }
    if (pathname === "/api/health" && method === "GET") {
      const body = await cachedJson(deps, "health", async () => {
        const s = await deps.store.stats();
        return { ok: true, chunks: s.chunks, sources: s.sources, indexUpdatedAt: s.indexUpdatedAt, chatModel: deps.cfg.chatModel, embedModel: deps.cfg.embedModel };
      });
      return reply(200, body);
    }
    if (pathname === "/api/chat" && method === "POST") {
      // Cross-site abuse guard: only (configured) extension origins, and a JSON content type (forces a preflight).
      if (!isAllowedOrigin(request.headers.get("origin"), deps.cfg.allowedExtensionIds)) {
        return reply(403, errorBody("unauthorized", "Requests must come from the ScouterBot extension."));
      }
      if (!isJsonContentType(request.headers.get("content-type"))) {
        return reply(403, errorBody("unauthorized", "Content-Type must be application/json."));
      }
      if (!deps.ipSalt) {
        console.log(JSON.stringify({ route: pathname, error: "ip_salt_unset", hint: "run: wrangler secret put IP_SALT" }));
        return reply(503, errorBody("not_ready", "The service is not fully configured yet."));
      }
      const j = await readJson(request, 250_000);
      if (j.error) return reply(400, errorBody("bad_request", j.error));
      const ip = request.headers.get("cf-connecting-ip") || "unknown"; // only CF-Connecting-IP; never X-Forwarded-For
      const r = await handleChat(deps, j.value, ip);
      const extra = r.status === 429 ? { "retry-after": String(r.body.error.retryAfterSeconds) } : {};
      return reply(r.status, r.body, extra);
    }
    if (pathname === "/api/interpret" && method === "POST") {
      if (!isAllowedOrigin(request.headers.get("origin"), deps.cfg.allowedExtensionIds) || !isJsonContentType(request.headers.get("content-type"))) {
        return reply(403, errorBody("unauthorized", "Requests must come from the ScouterBot extension."));
      }
      const j = await readJson(request, 4000);
      if (j.error) return reply(400, errorBody("bad_request", j.error));
      const r = await handleInterpret(deps, j.value);
      return reply(r.status, r.body);
    }
    // /api/agent = v2; /api/agent3 = v3 (docs/AGENT-V3-DESIGN.md), built alongside until the eval says which wins.
    if ((pathname === "/api/agent" || pathname === "/api/agent3") && method === "POST") {
      if (!isAllowedOrigin(request.headers.get("origin"), deps.cfg.allowedExtensionIds) || !isJsonContentType(request.headers.get("content-type"))) {
        return reply(403, errorBody("unauthorized", "Requests must come from the ScouterBot extension."));
      }
      if (!deps.ipSalt) return reply(503, errorBody("not_ready", "The service is not fully configured yet."));
      const j = await readJson(request, 400_000);
      if (j.error) return reply(400, errorBody("bad_request", j.error));
      const r = await (pathname === "/api/agent3" ? handleAgent3 : handleAgent)(deps, j.value, request.headers.get("cf-connecting-ip") || "unknown");
      // Neurons this request used (a number only, no content), so the eval can report cost per question.
      if (r.body && typeof r.body === "object" && deps.ai && Number.isFinite(deps.ai.spent)) r.body.neurons = Math.round(deps.ai.spent * 10) / 10;
      const extra = r.status === 429 ? { "retry-after": String(r.body.error.retryAfterSeconds) } : {};
      return reply(r.status, r.body, extra);
    }
    if (pathname === "/api/troop" && method === "POST") {
      if (!isAllowedOrigin(request.headers.get("origin"), deps.cfg.allowedExtensionIds) || !isJsonContentType(request.headers.get("content-type"))) {
        return reply(403, errorBody("unauthorized", "Requests must come from the ScouterBot extension."));
      }
      if (!deps.ipSalt) return reply(503, errorBody("not_ready", "The service is not fully configured yet."));
      const j = await readJson(request, 100_000);
      if (j.error) return reply(400, errorBody("bad_request", j.error));
      const r = await handleTroop(deps, j.value, request.headers.get("cf-connecting-ip") || "unknown");
      const extra = r.status === 429 ? { "retry-after": String(r.body.error.retryAfterSeconds) } : {};
      return reply(r.status, r.body, extra);
    }
    if (pathname === "/api/feedback" && method === "POST") {
      if (!isAllowedOrigin(request.headers.get("origin"), deps.cfg.allowedExtensionIds) || !isJsonContentType(request.headers.get("content-type"))) {
        return reply(403, errorBody("unauthorized", "Requests must come from the ScouterBot extension."));
      }
      const j = await readJson(request, 4000);
      if (j.error) return reply(400, errorBody("bad_request", j.error));
      const r = await handleFeedback(deps, j.value);
      return reply(r.status, r.body);
    }
    return reply(404, errorBody("bad_request", "Not found"));
  }

  if (pathname.startsWith("/admin/")) {
    // No CORS on admin routes, ever.
    if (!(await isAdmin(request, env))) return jsonResponse(401, errorBody("unauthorized", "Missing or invalid admin token"));
    if (pathname === "/admin/ingest" && method === "POST") {
      const j = await readJson(request, 1_000_000);
      if (j.error) return jsonResponse(400, errorBody("bad_request", j.error));
      const r = await ingest(deps, j.value);
      return jsonResponse(r.status, r.body);
    }
    // Calibration aid: raw vector scores for a question (embedding only, no chat model). Admin token required.
    if (pathname === "/admin/retrieve" && method === "GET") {
      const q = (url.searchParams.get("q") || "").slice(0, 500);
      if (!q) return jsonResponse(400, errorBody("bad_request", "q required"));
      const [qv] = await embed(deps.ai, deps.cfg, [(deps.cfg.embedQueryPrefix || "") + q]);
      const r = await deps.vectors.query(qv, { topK: 10, returnMetadata: "all" });
      return jsonResponse(200, { matches: (r.matches || []).map((m) => ({ score: Math.round(m.score * 1000) / 1000, source: m.metadata?.source, section: m.metadata?.section })) });
    }
    if (pathname === "/admin/stats" && method === "GET") {
      const body = await cachedJson(deps, "admin-stats", async () => {
        const s = await deps.store.stats();
        let changedPages = [];
        try { changedPages = ((await deps.db.prepare("SELECT url, checked_at FROM freshness WHERE status='changed' ORDER BY checked_at DESC LIMIT 50").all()).results || []); } catch { /* table missing */ }
        const day = utcDay(deps.now());
        let usageToday = null, feedback = null;
        try { const u = await deps.store.getUsage(day, ["g", "gn"]); usageToday = { day, chats: u.g || 0, neurons: u.gn || 0, neuronBudget: deps.cfg.neuronBudget, globalDailyCap: deps.cfg.globalDailyCap, freeNeuronsPerDay: 10000 }; } catch { /* ignore */ }
        try { feedback = await feedbackSummary(deps.db, deps.now()); } catch { /* table missing */ }
        return { ok: true, chunks: s.chunks, sources: s.sources, updatedAt: s.updatedAt, indexUpdatedAt: s.indexUpdatedAt, chatModel: deps.cfg.chatModel, embedModel: deps.cfg.embedModel, changedPages, usageToday, feedback };
      });
      return jsonResponse(200, body);
    }
    const m = /^\/admin\/source\/([^/]+)$/.exec(pathname);
    if (m && method === "DELETE") {
      const r = await deleteSource(deps, decodeURIComponent(m[1]));
      return jsonResponse(r.status, r.body);
    }
    return jsonResponse(404, errorBody("bad_request", "Not found"));
  }


  return jsonResponse(404, errorBody("bad_request", "Not found"));
}

export async function handleRequest(request, env, deps = makeDeps(env)) {
  const t0 = Date.now();
  const url = new URL(request.url);
  let res;
  try {
    res = await route(request, env, deps, url);
  } catch (e) {
    // Deliberately do not log e.message (could contain user text); only the error class.
    console.log(JSON.stringify({ route: url.pathname, error: e && e.name ? e.name : "Error" }));
    res = jsonResponse(502, errorBody("upstream", "Unexpected server error"), corsHeaders(request.headers.get("origin"), url.pathname, deps.cfg.allowedExtensionIds));
  }
  console.log(JSON.stringify({ route: url.pathname, method: request.method, status: res.status, ms: Date.now() - t0 }));
  return res;
}

export default { fetch: (request, env, ctx) => handleRequest(request, env, makeDeps(env, ctx)) };
