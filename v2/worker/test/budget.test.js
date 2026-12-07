import { test } from "node:test";
import assert from "node:assert/strict";
import { neuronsFor, meteredAi } from "../src/budget.js";
import { checkAndConsume } from "../src/ratelimit.js";

const memStore = () => { const m = new Map(); return { m,
  getUsage: async (day, keys) => Object.fromEntries(keys.map((k) => [k, m.get(k) || 0])),
  bumpUsage: async (day, keys) => Object.fromEntries(keys.map((k) => { m.set(k, (m.get(k) || 0) + 1); return [k, m.get(k)]; })),
  addUsage: async (day, k, n) => { m.set(k, (m.get(k) || 0) + Math.ceil(n)); },
}; };

test("neurons: priced from the model's reported tokens; embeddings estimated from characters", () => {
  assert.equal(neuronsFor("@cf/zai-org/glm-4.7-flash", {}, { usage: { prompt_tokens: 1e6, completion_tokens: 0 } }), 5500);
  assert.equal(Math.round(neuronsFor("@cf/zai-org/glm-4.7-flash", {}, { usage: { prompt_tokens: 3000, completion_tokens: 400 } })), 31);
  assert.ok(neuronsFor("@cf/baai/bge-base-en-v1.5", { text: ["x".repeat(4000)] }, { data: [[0]] }) > 5);
});

test("metered AI records spend, and the limiter blocks once the neuron budget is used", async () => {
  const store = memStore();
  const ai = meteredAi({ run: async () => ({ response: "ok", usage: { prompt_tokens: 2e5, completion_tokens: 0 } }) }, store, () => new Date("2026-11-28T03:00:00Z"));
  await ai.run("@cf/zai-org/glm-4.7-flash", { messages: [] });
  assert.equal(store.m.get("gn"), 1100);
  await ai.run("@cf/zai-org/glm-4.7-flash", { messages: [] });
  assert.equal(ai.spent, 2200, "the wrapper keeps this request's own total, reported to the eval");
  const cfg = { dailyCap: 100, ipDailyCap: 100, globalDailyCap: 0, neuronBudget: 1000 };
  const r = await checkAndConsume({ store, now: new Date("2026-11-28T03:00:00Z"), installId: "install-1234", ipHash: "h", cfg });
  assert.equal(r.ok, false); assert.equal(r.scope, "global");
  cfg.neuronBudget = 5000;
  assert.equal((await checkAndConsume({ store, now: new Date("2026-11-28T03:00:00Z"), installId: "install-1234", ipHash: "h", cfg })).ok, true);
});

test("streamed answers are collected and metered from the final usage line", async () => {
  const { chat } = await import("../src/ai.js");
  const sse = 'data: {"response":"Hel"}\n\ndata: {"response":"lo"}\n\ndata: {"response":"","usage":{"prompt_tokens":10,"completion_tokens":2,"neurons":42.5}}\n\ndata: [DONE]\n\n';
  const raw = { run: async () => new ReadableStream({ start(c) { const e = new TextEncoder(); for (const part of [sse.slice(0, 15), sse.slice(15)]) c.enqueue(e.encode(part)); c.close(); } }) };
  const store = memStore();
  const ai = meteredAi(raw, store, () => new Date("2026-11-28T03:00:00Z"));
  const { text } = await chat(ai, { chatModel: "m", chatModelFallback: "", stream: true, maxOutputTokens: 10 }, []);
  assert.equal(text, "Hello");
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(store.m.get("gn"), 43);
});

test("a model that sends no first word in time is abandoned for the fallback", async () => {
  const { chat } = await import("../src/ai.js");
  const calls = [];
  const ai = { run: async (model, input) => { calls.push([model, !!input.stream]);
    if (model === "slow") return new ReadableStream({ start() { /* never sends anything */ } });
    return { response: "fallback answer" }; } };
  const { text } = await chat(ai, { chatModel: "slow", chatModelFallback: "fast", firstTokenMs: 30, modelTimeoutMs: 2000, maxOutputTokens: 10 }, []);
  assert.equal(text, "fallback answer");
  assert.deepEqual(calls, [["slow", true], ["fast", false]]);
});

test("Cloudflare's 'daily free allocation used up' stops further model calls for the day", async () => {
  const { isAllocationError, EXHAUSTED } = await import("../src/budget.js");
  assert.ok(isAllocationError(new Error("4006: you have used up your daily free allocation of 10,000 neurons")));
  const store = memStore();
  const pending = [];
  const ai = meteredAi({ run: async () => { throw new Error("4006: you have used up your daily free allocation of 10,000 neurons"); } }, store, () => new Date("2026-11-28T05:00:00Z"), (p) => pending.push(p));
  await assert.rejects(ai.run("@cf/zai-org/glm-4.7-flash", { messages: [] }));
  await Promise.all(pending);
  assert.equal(store.m.get("gn"), EXHAUSTED);
});

test("an answer that arrives after the caller gave up is still metered", async () => {
  const store = memStore();
  const pending = [];
  let release;
  const slow = new Promise((r) => { release = r; });
  const ai = meteredAi({ run: () => slow }, store, () => new Date("2026-11-28T05:00:00Z"), (p) => pending.push(p));
  ai.run("@cf/zai-org/glm-4.7-flash", { messages: [] }).catch(() => {}); // caller times out and moves on
  release({ response: "late", usage: { neurons: 12.2 } });
  await Promise.all(pending);
  assert.equal(store.m.get("gn"), 13);
});
