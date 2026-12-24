// Reads tunables from env ([vars] in wrangler.toml) with safe defaults.
const num = (v, d) => {
  if (v === undefined || v === null || v === "") return d;
  const n = Number(v);
  return Number.isFinite(n) ? n : d;
};

export function getConfig(env = {}) {
  return {
    chatModel: env.CHAT_MODEL || "@cf/zai-org/glm-4.7-flash",
    chatModelFallback: env.CHAT_MODEL_FALLBACK === undefined ? "@cf/zai-org/glm-4.7-flash" : env.CHAT_MODEL_FALLBACK,
    embedModel: env.EMBED_MODEL || "@cf/baai/bge-base-en-v1.5",
    embedDims: num(env.EMBED_DIMS, 768),
    embedQueryPrefix: env.EMBED_QUERY_PREFIX === undefined
      ? "Represent this sentence for searching relevant passages: "
      : env.EMBED_QUERY_PREFIX,
    topK: Math.min(50, Math.max(1, num(env.RETRIEVE_TOP_K, 8))),
    useTopN: Math.max(1, num(env.USE_TOP_N, 5)),
    minScore: num(env.MIN_SCORE, 0.5),
    dailyCap: num(env.DAILY_CAP, 40),
    ipDailyCap: num(env.IP_DAILY_CAP, 120),
    globalDailyCap: num(env.GLOBAL_DAILY_CAP, 0),
    neuronBudget: num(env.NEURON_BUDGET, 9000),
    maxOutputTokens: num(env.MAX_OUTPUT_TOKENS, 900),
    expandSections: Math.max(0, num(env.EXPAND_SECTIONS, 2)),
    contextMaxChunks: Math.max(1, num(env.CONTEXT_MAX_CHUNKS, 12)),
    modelTimeoutMs: num(env.MODEL_TIMEOUT_MS, 40000),
    firstTokenMs: num(env.FIRST_TOKEN_MS, 0),
    agentTimeoutMs: num(env.AGENT_TIMEOUT_MS, 40000),
    // D40: model used when the self-check disagrees (two independent queries gave different answers).
    strongModel: env.STRONG_MODEL || "@cf/meta/llama-3.3-70b-instruct-fp8-fast",
    // Optional JSON object merged into the main chat model's request (e.g. {"chat_template_kwargs":{"enable_thinking":false}}).
    chatExtra: (() => { try { const o = JSON.parse(env.CHAT_EXTRA_JSON || ""); return o && typeof o === "object" && !Array.isArray(o) ? o : null; } catch { return null; } })(),
    debugDiag: String(env.DEBUG_DIAG || "") === "1",
    allowedExtensionIds: String(env.ALLOWED_EXTENSION_IDS ?? "").split(/[\s,]+/).map((x) => x.trim().toLowerCase()).filter(Boolean),
    temperature: num(env.TEMPERATURE, 0.2),
    // Agent v3: the model reasons before it answers (2026-12-24). "on" or off; the retry after a failed attempt never does.
    agentThinking: String(env.AGENT_THINKING || "") === "on",
    agentThinkingTimeoutMs: num(env.AGENT_THINKING_TIMEOUT_MS, 60000),
  };
}
