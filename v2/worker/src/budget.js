// D33: meter Workers AI neurons from the token counts each model reports, so the daily limit is the real free budget
// (10,000 neurons/day) instead of a guessed number of chats. Prices: developers.cloudflare.com/workers-ai/platform/pricing
// (neurons per million tokens, checked 2026-11-28). Unknown models are priced like the chat model (the dearer one).
import { utcDay, NEURON_KEY } from "./ratelimit.js";

export const PRICES = {
  "@cf/zai-org/glm-4.7-flash": [5500, 36400],
  "@cf/baai/bge-base-en-v1.5": [6058, 0],
  "@cf/meta/llama-3.3-70b-instruct-fp8-fast": [26668, 204805],
};

export const EXHAUSTED = 1_000_000; // added to the counter when Cloudflare reports the free allocation is used up
export const isAllocationError = (e) => /4006|daily free allocation/i.test(String((e && e.message) || e));

export function neuronsFor(model, input, res) {
  const [pin, pout] = PRICES[model] || PRICES["@cf/zai-org/glm-4.7-flash"];
  const u = res && res.usage;
  if (u && Number.isFinite(u.neurons)) return u.neurons; // Workers AI reports the exact figure for chat models
  let tin, tout;
  if (u && Number.isFinite(u.prompt_tokens)) { tin = u.prompt_tokens; tout = u.completion_tokens || 0; }
  else {
    // No usage reported (embeddings): about 4 characters per token.
    const chars = Array.isArray(input && input.text) ? input.text.join(" ").length : JSON.stringify((input && input.messages) || "").length;
    tin = Math.ceil(chars / 4);
    tout = Math.ceil(String((res && (res.response || "")) || "").length / 4);
  }
  return (tin * pin + tout * pout) / 1e6;
}

/** Wrap env.AI so every run() adds its neurons to today's counter (recorded after the response, never blocking it). */
export function meteredAi(ai, store, now, waitUntil) {
  const metered = {
    spent: 0, // neurons recorded by this wrapper so far (one wrapper per request): reported back to the eval
    async run(model, input, opts) {
      const p = ai.run(model, input, opts);
      // Billing continues even if the caller gives up (timeouts), so a plain answer is recorded whenever it arrives:
      // waitUntil keeps the Worker alive until then.
      const settle = p.then((res) => { if (!(res && typeof res.getReader === "function")) record(model, input, res); }, (e) => {
        // Cloudflare's own "daily free allocation used up" (code 4006): stop calling models for the rest of the day.
        if (isAllocationError(e)) store.addUsage(utcDay(now()), NEURON_KEY, EXHAUSTED).catch(() => {});
      });
      if (waitUntil) waitUntil(settle);
      const res = await p;
      if (res && typeof res.getReader === "function") return meterStream(res, (usage) => record(model, input, { usage }));
      return res;
    },
  };
  return metered;
  function record(model, input, res) {
      try {
        const n = neuronsFor(model, input, res);
        metered.spent += n;
        const p = store.addUsage(utcDay(now()), NEURON_KEY, n).catch(() => {});
        if (waitUntil) waitUntil(p);
      } catch { /* metering never breaks an answer */ }
  }
}

/** Pass a stream through untouched, noting the usage line at the end. */
function meterStream(stream, onUsage) {
  let tail = "";
  const dec = new TextDecoder();
  return stream.pipeThrough(new TransformStream({
    transform(chunk, ctl) { tail = (tail + dec.decode(chunk, { stream: true })).slice(-4000); ctl.enqueue(chunk); },
    flush() {
      const m = /"usage"\s*:\s*(\{[^{}]*(?:\{[^{}]*\}[^{}]*)*\})/.exec(tail);
      let usage = null;
      try { usage = m ? JSON.parse(m[1]) : null; } catch { /* ignore */ }
      onUsage(usage || { prompt_tokens: 15000, completion_tokens: 1200 }); // unknown: assume a large troop answer
    },
  }));
}
