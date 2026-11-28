// Thin wrappers over the Workers AI binding. `ai` is env.AI (or a mock).
import { extractText } from "./answer.js";

const EMBED_BATCH = 25;

export async function embed(ai, cfg, texts) {
  const out = [];
  for (let i = 0; i < texts.length; i += EMBED_BATCH) {
    const res = await ai.run(cfg.embedModel, { text: texts.slice(i, i + EMBED_BATCH) });
    const data = res && res.data;
    if (!Array.isArray(data) || data.length !== Math.min(EMBED_BATCH, texts.length - i)) throw new Error("embedding_shape");
    for (const v of data) {
      if (!Array.isArray(v) || v.length !== cfg.embedDims) throw new Error("embedding_dims");
      out.push(v);
    }
  }
  return out;
}

const withTimeout = (p, ms) => new Promise((resolve, reject) => {
  const t = setTimeout(() => reject(new Error(`timeout_${ms}ms`)), ms);
  p.then((v) => { clearTimeout(t); resolve(v); }, (e) => { clearTimeout(t); reject(e); });
});

/**
 * Try the main chat model, then the optional fallback. Returns { text, diag } or throws an Error that carries `.diag`.
 * diag = { attempts: [{ model, ms, outcome, finish?, chars?, usage?, error? }] } - no user content, safe to return to the client.
 */
/** Read a Workers AI SSE stream (stream: true) to the end: { text, usage }. */
export async function readSse(stream, firstTokenMs = 0) {
  const rd = stream.getReader(); const dec = new TextDecoder();
  let buf = "", text = "", usage = null;
  // An overloaded model can sit for minutes before its first word (measured 144 s on 2026-11-28): give up early.
  let slow = false;
  const timer = firstTokenMs > 0 ? setTimeout(() => { if (!text) { slow = true; rd.cancel().catch(() => {}); } }, firstTokenMs) : null;
  const take = (line) => {
    const s = line.replace(/^data:\s*/, "").trim();
    if (!s || s === "[DONE]") return;
    try { const j = JSON.parse(s); const t = j.response ?? (j.choices && j.choices[0] && j.choices[0].delta && j.choices[0].delta.content) ?? ""; if (typeof t === "string") text += t; if (j.usage) usage = j.usage; } catch { /* partial or non-JSON line */ }
  };
  for (;;) {
    const { done, value } = await rd.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    const lines = buf.split(String.fromCharCode(10)); buf = lines.pop();
    lines.forEach(take);
  }
  take(buf);
  if (timer) clearTimeout(timer);
  if (slow && !text) throw new Error("slow_start");
  return { text, usage };
}
const isStream = (x) => x && typeof x.getReader === "function";

// chatExtra applies to the FIRST attempt only, so the fallback may be the same model with default settings.
export async function chat(ai, cfg, messages) {
  const models = [cfg.chatModel, cfg.chatModelFallback].filter(Boolean);
  const attempts = [];
  let lastErr;
  // The first attempt streams (so a stuck model is detected by firstTokenMs); the fallback is a plain call.
  const streamFirst = cfg.stream || cfg.firstTokenMs > 0;
  for (const [i, model] of models.entries()) {
    const t0 = Date.now();
    try {
      // Streaming (cfg.stream): long answers arrive in ~20 s where the same non-streamed call was measured at 90 s+.
      const run = async () => {
        const r = await ai.run(model, { messages, max_tokens: cfg.maxOutputTokens, temperature: cfg.temperature, ...(i === 0 && streamFirst ? { stream: true } : {}), ...(i === 0 && cfg.chatExtra ? cfg.chatExtra : {}) });
        if (!isStream(r)) return r;
        const { text, usage } = await readSse(r, cfg.firstTokenMs || 0);
        return { response: text, usage };
      };
      const res = await withTimeout(run(), cfg.modelTimeoutMs || 40000);
      const text = extractText(res).trim();
      const c = res && res.choices && res.choices[0];
      const m = (c && c.message) || {};
      const info = { model, ms: Date.now() - t0, finish: (c && c.finish_reason) || undefined, chars: text.length, usage: res && res.usage ? res.usage : undefined,
        msgKeys: Object.keys(m), reasoningChars: String(m.reasoning_content || m.reasoning || "").length, ...(cfg.debugDiag ? { rawPreview: text.slice(0, 400) } : {}) };
      if (text) { attempts.push({ ...info, outcome: "ok" }); return { text, diag: { attempts } }; }
      attempts.push({ ...info, outcome: "empty" });
      lastErr = new Error("empty_completion");
    } catch (e) {
      attempts.push({ model, ms: Date.now() - t0, outcome: "error", error: String((e && e.message) || e).slice(0, 160) });
      lastErr = e;
    }
  }
  const e = lastErr || new Error("no_model");
  e.diag = { attempts };
  throw e;
}
