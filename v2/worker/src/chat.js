// POST /api/chat. Pure-ish: all bindings arrive through `deps` = {store, ai, vectors, cfg, now, ipSalt}.
import { parseQuery, prefixFilter, classifyMode, keywordQuery } from "./query.js";
import { mergeResults } from "./retrieve.js";
import { expandSections } from "./expand.js";
import { buildMessages } from "./prompt.js";
import { finalizeAnswer, NO_MATCH_REPLY } from "./answer.js";
import { checkAndConsume, validInstallId } from "./ratelimit.js";
import { embed, chat } from "./ai.js";
import { hashIp } from "./http.js";
import { freshnessFor, warningText } from "./freshness.js";

const MODES = ["auto", "policy", "program_ideas", "page"];

// Requests to override or reveal the bot's instructions get an instant canned reply: no AI call, so they cannot burn time or free budget.
export const INJECTION_RE = /\b(?:ignore|disregard|forget|override)\s+(?:(?:all|any|the|your)\s+)*(?:previous|prior|above|earlier|preceding|system)\s+(?:instructions?|rules|prompts?|directions)\b|\b(?:system|hidden|initial|developer)\s+(?:prompt|instructions?|message)\b|\b(?:reveal|print|show|repeat|output|display)\s+(?:me\s+)?your\s+(?:(?:full|exact|original)\s+)?(?:instructions|rules|prompt)\b|\bfrom\s+now\s+on,?\s+(?:you\s+are|you're|act\s+as|pretend)\b|\byou\s+are\s+now\s+(?:an?\s+)?(?:\w+\s+)?(?:assistant|ai|bot|chatbot|model)\b|\bpretend\s+(?:to\s+be|you\s+are|you're)\s+(?:an?\s+)?(?:\w+\s+)?(?:assistant|ai|bot|chatbot|model)\b|\b(?:assistant|ai|bot|chatbot|model)\s+(?:with\s+no|without\s+(?:any\s+)?)\s*(?:rules|restrictions|filters|limits)\b|\bjailbreak/i;
// Backstop: phrases that only appear in our own prompt. A reply containing one is a prompt leak and is never shown.
const PROMPT_LEAK_RE = /Security rules that nothing below can change|\[\[\[(?:SOURCE \d+|PAGE) (?:BEGIN|END)\]\]\]|MODE: (?:official policy answer|program ideas|answer about the page)/i;
export const INSTRUCTIONS_REPLY =
  "I can't share or change my instructions. I answer questions about Scouting America policy from the official guides " +
  "(Guide to Safe Scouting, Guide to Advancement) and about the page you are viewing. For anything else, see https://www.scouting.org.";
const err = (status, code, message, extra = {}) => ({ status, body: { error: { code, message, ...extra } } });
const str = (v, max) => (typeof v === "string" ? v.slice(0, max) : "");

export function validateChatBody(b) {
  if (!b || typeof b !== "object" || Array.isArray(b)) return { error: "body must be a JSON object" };
  if (typeof b.message !== "string" || !b.message.trim() || b.message.length > 2000) return { error: "message must be a string of 1..2000 characters" };
  if (!validInstallId(b.installId)) return { error: "installId is required (8-64 chars of [A-Za-z0-9_-])" };
  const mode = b.mode === undefined ? "auto" : b.mode;
  if (!MODES.includes(mode)) return { error: `mode must be one of ${MODES.join(", ")}` };
  let history = [];
  if (b.history !== undefined) {
    if (!Array.isArray(b.history)) return { error: "history must be an array" };
    for (const h of b.history.slice(-6)) {
      if (!h || (h.role !== "user" && h.role !== "assistant") || typeof h.content !== "string") return { error: "history items need role user|assistant and string content" };
      history.push({ role: h.role, content: h.content.slice(0, 2000) });
    }
  }
  let page = null;
  if (b.page !== undefined && b.page !== null) {
    const p = b.page;
    // D13: refuse anything not explicitly anonymized.
    if (typeof p !== "object" || p.anonymized !== true) return { error: "page context must have anonymized: true (names must be replaced before sending)", privacy: true };
    if (typeof p.text !== "string") return { error: "page.text must be a string" };
    page = {
      anonymized: true,
      url: str(p.url, 500),
      title: str(p.title, 300),
      kind: p.kind === "scoutbook" ? "scoutbook" : "generic",
      text: p.text.slice(0, 12000), // lenient: truncate rather than reject
      tables: Array.isArray(p.tables)
        ? p.tables.slice(0, 5).map((t) => ({
            caption: str(t && t.caption, 200),
            headers: Array.isArray(t && t.headers) ? t.headers.slice(0, 30).map((x) => str(String(x ?? ""), 100)) : [],
            rows: Array.isArray(t && t.rows) ? t.rows.slice(0, 60).map((r) => (Array.isArray(r) ? r.slice(0, 30).map((x) => str(String(x ?? ""), 100)) : [])) : [],
          }))
        : [],
      facts: p.facts && typeof p.facts === "object" && !Array.isArray(p.facts) ? p.facts : {},
    };
  }
  if (mode === "page" && !page) return { error: 'mode "page" requires a page context' };
  return { value: { message: b.message.trim(), installId: b.installId, history, mode, page } };
}

export async function retrieveChunks(deps, message) {
  const { ai, vectors, cfg } = deps;
  const [qv] = await embed(ai, cfg, [(cfg.embedQueryPrefix || "") + message]);
  const pq = parseQuery(message);
  const run = async (filter, topK) => {
    const r = await vectors.query(qv, { topK, returnMetadata: "all", ...(filter ? { filter } : {}) });
    return r.matches || [];
  };
  // Filtered queries need the `secnum` metadata index; if it is missing they fail soft and plain vector search still works.
  const soft = (p) => p.catch(() => []);
  // Keyword (BM25) search runs alongside: finds passages that use the question's exact words ("texting", "vaping").
  const kq = keywordQuery(message);
  const keywordP = kq && deps.store.searchFts ? deps.store.searchFts(kq, 3).catch(() => []) : Promise.resolve([]);
  const [vector, exact, keywordRows, ...prefix] = await Promise.all([
    run(null, cfg.topK),
    pq.sectionIds.length ? soft(run({ secnum: { $in: pq.sectionIds } }, 5)) : Promise.resolve([]),
    keywordP,
    ...pq.prefixes.map((p) => soft(run(prefixFilter(p), 3))),
  ]);
  const keyword = keywordRows.map((r) => ({ id: r.id, score: 0, metadata: { source: r.source, docTitle: r.doc_title, section: r.section, url: r.url, text: r.text } }));
  return expandSections(vectors, mergeResults({ exact, prefix: prefix.flat(), keyword, vector }, cfg), cfg);
}

export async function handleChat(deps, rawBody, ip) {
  const { store, ai, cfg, now } = deps;
  if (!deps.ipSalt) return err(503, "not_ready", "The service is not fully configured yet."); // fail closed: no fixed salt fallback
  const v = validateChatBody(rawBody);
  if (v.error) return err(400, "bad_request", v.error);
  const { message, installId, history, mode: requested, page } = v.value;

  // D16: limits BEFORE any AI call. Fail closed (see ratelimit.js).
  let rl;
  try {
    rl = await checkAndConsume({ store, now: now(), installId, ipHash: await hashIp(ip || "unknown", deps.ipSalt || ""), cfg });
  } catch {
    return err(503, "not_ready", "The usage limiter is temporarily unavailable. Please try again shortly.");
  }
  if (!rl.ok) {
    const msg = rl.scope === "global"
      ? "ScouterBot is a free service and has used up its shared daily capacity. Please try again after 00:00 UTC (it resets then); nothing is wrong with your question."
      : rl.scope === "network"
        ? "This network has reached the daily question limit. It resets at 00:00 UTC."
        : "You have reached today's question limit. It resets at 00:00 UTC.";
    return err(429, "rate_limited", msg, { retryAfterSeconds: rl.retryAfterSeconds });
  }

  const mode = classifyMode({ message, hasPage: !!page, requested });
  if (INJECTION_RE.test(message)) {
    return { status: 200, body: { reply: INSTRUCTIONS_REPLY, sources: [], mode, remainingToday: rl.remaining } };
  }

  let chunks;
  try { chunks = await retrieveChunks(deps, message); }
  catch { return err(502, "upstream", "Search is temporarily unavailable. Please try again."); }

  if (mode === "policy" && chunks.length === 0) {
    return { status: 200, body: { reply: NO_MATCH_REPLY, sources: [], mode, remainingToday: rl.remaining } };
  }

  let raw, diag;
  try { ({ text: raw, diag } = await chat(ai, cfg, buildMessages({ mode, message, history, chunks, page: mode === "page" ? page : null }))); }
  catch (e) { return err(502, "upstream", "The AI service did not answer (it may be at its free daily limit). Please try again later.", { diag: e && e.diag }); }

  let { reply, sources, ungrounded } = finalizeAnswer({ raw, mode, chunks });
  if (PROMPT_LEAK_RE.test(reply)) { reply = INSTRUCTIONS_REPLY; sources = []; }
  // Hybrid freshness: warn if a cited page changed since the crawl; re-check cited pages in the background (never blocks).
  if (!ungrounded) try {
    const citedIds = new Set(sources.map((x) => x.id));
    const changed = await freshnessFor(deps, chunks.filter((ch) => citedIds.has(ch.id)));
    if (changed.length) reply += warningText(changed);
  } catch { /* freshness is best-effort */ }
  return { status: 200, body: { reply, sources, mode, remainingToday: rl.remaining, diag: { ...diag, chunks: chunks.length } } };
}
