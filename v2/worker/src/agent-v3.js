// POST /api/agent3: agent v3 (docs/AGENT-V3-DESIGN.md). Purpose-built tools answer unit questions exactly in code on
// the leader's computer; the model chooses the tool and its parameters, places the result tables in its reply with
// [[result n]] (the extension draws the table from the kept result; the model cannot change the rows), and writes how
// it read the question. Built alongside /api/agent (v2), which stays as the fallback until v3 wins on the eval.
// Stateless; the extension holds the anonymized conversation. Logging policy as everywhere: route/status/timing only.
import { retrieveChunks, INJECTION_RE, INSTRUCTIONS_REPLY } from "./chat.js";
import { sanitizeCitations } from "./answer.js";
import { checkAndConsume, validInstallId, secondsToReset } from "./ratelimit.js";
import { isAllocationError } from "./budget.js";
import { hashIp } from "./http.js";
import { neutralize } from "./sanitize.js";
import { UNIT_SCHEMA } from "./unit-schema.js";
import { TOOLS as V2_TOOLS, validateConversation, readModelOutput, officialRequirements, ungroundedNumbers, prepareToolMessage, sourceBlocks } from "./agent.js";

export const AGENT3_SYSTEM = `You are ScouterBot, an assistant for adult volunteer leaders of Scouting America.

PURPOSE
Help the leader run their unit: official policy and requirements, where their own Scouts stand, the Scouting page they have open, and what to do next.

WHERE INFORMATION IS
- The unit's records for this session: EVERY Scout in the unit (as codes like S12), their current rank, their status on every rank, merit badge and award, their recorded requirements, their progress toward their next rank, and what is waiting to be presented. Pulled from Scoutbook Plus on the leader's computer. You never need the leader to list Scouts or look anything up for you.
- Unit tools (computed exactly from those records by Scoutbook's rules):
  - troop_roster: every Scout, current rank, rank being worked on.
  - advancement_status: each Scout's status on one item (badge, award or rank, any spelling) or on a whole category; statuses are earned, not earned, awaiting approval, counselor approved (merit badges: the leader still has to approve), in progress, started, not started.
  - requirement_status: each Scout's status on the official requirements of one item, or of the ranks above each Scout's current rank.
  - rank_progress: each Scout's next rank: approved, awaiting approval, steps left (including the Scoutmaster conference and board of review), percent approved, next step.
  - court_of_honor: what to buy for the next regular Court of Honor, or for an Eagle Court of Honor.
  - counts: how many merit badges / awards / ranks each Scout has earned, or how many Scouts earned each item.
  - query_unit_data: read-only SQL over the raw records, only when no unit tool fits; a fact needs two queries built different ways, compared by the computer.
- Official sources: search_official_guides (cited as [n]) and get_official_requirements.
- read_current_page: the page open in the leader's browser, names replaced.

GUARDRAILS
- Every fact about the unit comes from a tool result for this question. Show the leader the rows that answer the question by putting [[result n]] in your reply; the table is drawn from the records, so do not retype rows, names or numbers in your own words.
- Never ask the leader for something the records hold. If the question could mean more than one thing, answer the most likely meaning and say how you read it; if two readings both matter, show both results.
- Policy and requirements come from the official sources, cited. Say clearly when something is general knowledge or when you could not check it.
- "Completed" in Scoutbook means waiting for approval; it is not earned yet. A Scout's rank is current_rank; the rank he is working on is not his rank.

HOW TO WORK
Read what the leader actually needs. Choose the tool (or tools) and the parameters that answer exactly that, with the filters and order the question implies. Then reply briefly: one line on how you read the question, the result table(s), and anything the leader should notice. Use Markdown.`;

const V2_BY_NAME = Object.fromEntries(V2_TOOLS.map((t) => [t.function.name, t]));
const fn = (name, description, properties, required = []) => ({ type: "function", function: { name, description, parameters: { type: "object", properties, required } } });
const s = (description, extra = {}) => ({ type: "string", description, ...extra });
const RANKS = "Scout, Tenderfoot, Second Class, First Class, Star, Life, Eagle (comma-separated for several)";

export const TOOLS3 = [
  V2_BY_NAME.search_official_guides,
  V2_BY_NAME.get_official_requirements,
  fn("troop_roster", "Every Scout in the unit: code, current rank, rank being worked on.", {}),
  fn("advancement_status", "Each Scout's status on one item or a whole category, in Scoutbook's terms.", {
    item: s("A merit badge, award or rank, any spelling (e.g. Totin' Chip, First Aid, Star). Leave out to cover a whole category."),
    category: s("merit badge | award | rank (needed when no item is given)"),
    eagle_required: { type: "boolean", description: "Merit badges: only Eagle-required ones" },
    status: s("earned | not earned | awaiting approval | counselor approved | in progress | started | not started"),
    exclude_current_rank: s(`Leave out Scouts holding these ranks: ${RANKS}`),
    scouts: s("Only these Scout codes, comma-separated"),
    group_by: s("scout (one row per Scout, items listed) | item (one row per item, Scouts listed) | none (one row per Scout and item)"),
  }),
  fn("requirement_status", "Each Scout's status on the official requirements of one item, or of every rank above each Scout's current rank (category rank).", {
    item: s("A merit badge, award or rank"), category: s("rank, to cover the ranks above each Scout's current rank"),
    requirement: s("One requirement number, e.g. 8 or 5a"), status: s("approved | awaiting approval | not done | not approved"),
    scouts: s("Only these Scout codes, comma-separated"),
    next_rank_only: { type: "boolean", description: "Ranks: only each Scout's next rank" },
  }),
  fn("rank_progress", "Each Scout's NEXT rank: approved, awaiting approval, steps left (every requirement not approved, including the Scoutmaster conference and board of review), percent approved, next step.", {
    next_step: s("requirements | scoutmaster conference | board of review | eagle application to council"),
    exclude_current_rank: s(`Leave out Scouts holding these ranks: ${RANKS}`), current_rank: s(`Only Scouts holding these ranks: ${RANKS}`),
    min_percent: { type: "number", description: "Only Scouts at or above this percent approved" },
    with_progress_only: { type: "boolean", description: "Only Scouts with at least one requirement approved" },
    scouts: s("Only these Scout codes, comma-separated"),
    order_by: s("steps left | percent approved"), limit: { type: "number", description: "How many rows" },
  }),
  fn("court_of_honor", "What to buy for a Court of Honor, by the unit's rules (Cub Scout items and a pending Eagle's Eagle items are left out of a regular one and listed in the note).", { kind: s("regular | eagle") }),
  fn("counts", "Counts of what has been earned (approved): per Scout, or Scouts per item.", {
    category: s("merit badge | award | rank"), group_by: s("scout | item"), order: s("desc | asc"),
    scouts_exactly: { type: "number", description: "group_by item: only items earned by exactly this many Scouts" }, limit: { type: "number", description: "How many rows" },
  }),
  fn("query_unit_data", `Last resort when no unit tool fits: read-only SQLite over the raw records. For a fact give TWO independent SELECTs built different ways; the computer runs both and compares them (CHECK: AGREE or DISAGREE). Only an agreed result can be placed, and it is shown to the leader as worked out from the raw records. sql_a alone is for looking around.\n${UNIT_SCHEMA}`, {
    interpretation: s("How you read the question: which Scouts, every condition, what to report"),
    sql_a: s("First SELECT (or WITH ... SELECT)"), sql_b: s("Second SELECT, built a different way"),
  }, ["sql_a"]),
  V2_BY_NAME.read_current_page,
];
export const BROWSER_TOOLS3 = new Set(["troop_roster", "advancement_status", "requirement_status", "rank_progress", "court_of_honor", "counts", "query_unit_data", "read_current_page"]);
const TOOL_NAMES3 = new Set(TOOLS3.map((t) => t.function.name));
const MAX_CALLS = 8;

const bad = (m) => ({ status: 400, body: { error: { code: "bad_request", message: m } } });
const withTimeout = (p, ms) => new Promise((resolve, reject) => {
  const t = setTimeout(() => reject(new Error("timeout")), ms);
  p.then((v) => { clearTimeout(t); resolve(v); }, (e) => { clearTimeout(t); reject(e); });
});

async function think(deps, messages, final) {
  const { cfg } = deps;
  const trail = [];
  let last;
  for (const [i, model] of [cfg.chatModel, cfg.chatModel].entries()) {
    try {
      const msgs = final ? [...messages, { role: "user", content: "(ScouterBot: no more lookups for this question. Answer now from the results you have, and say what you could not check.)" }] : messages;
      const res = await withTimeout(deps.ai.run(model, { messages: msgs, ...(final ? {} : { tools: TOOLS3 }), max_tokens: 1500, temperature: 0.2, ...(cfg.chatExtra || {}) }), cfg.agentTimeoutMs || 40000);
      const out = readModelOutput(res, TOOL_NAMES3);
      if (out.text || out.calls.length) return out;
      last = new Error("empty");
    } catch (e) { last = e; trail.push(`${i ? "retry" : "main"}:${String((e && e.message) || e).slice(0, 60)}`); }
  }
  const err = last || new Error("no_model");
  err.trail = trail;
  throw err;
}

/** Scout codes the reply names that no unit result of this question contains. */
export function ungroundedScouts(reply, questionMessages) {
  const seen = new Set(questionMessages.filter((m) => m.role === "tool").flatMap((m) => String(m.content).match(/\bS\d{1,3}\b/g) || []));
  const prose = String(reply).replace(/\[\[\s*result\s+\d+\s*\]\]/gi, " ");
  return [...new Set(prose.match(/\bS\d{1,3}\b/g) || [])].filter((c) => !seen.has(c));
}

/** Current ranks known from this question's results (tables with scout and current_rank columns). */
function knownRanks(questionMessages) {
  const ranks = new Map();
  for (const m of questionMessages.filter((x) => x.role === "tool")) {
    const lines = String(m.content).split("\n");
    const h = lines.findIndex((l) => /^scout\t/.test(l) && /\tcurrent_rank(\t|$)/.test(l));
    if (h < 0) continue;
    const col = lines[h].split("\t").indexOf("current_rank");
    for (const l of lines.slice(h + 1)) { const c = l.split("\t"); if (/^S\d{1,3}$/.test(c[0])) ranks.set(c[0], c[col]); }
  }
  return ranks;
}
/** A sentence calling Scouts "Star / Life / Eagle Scouts" whose records say otherwise (rank being worked on is not rank held). */
export function wrongRankClaims(reply, questionMessages) {
  const ranks = knownRanks(questionMessages);
  const wrong = [];
  for (const sentence of String(reply).split(/(?<=[.!?])\s+|\n/)) {
    const m = sentence.match(/\b(Scout|Tenderfoot|Second Class|First Class|Star|Life|Eagle) Scouts?\b/);
    if (!m || /working (on|toward|towards|for)|next rank|toward(s)? |excluding|except|left out|not including/i.test(sentence)) continue;
    for (const c of sentence.match(/\bS\d{1,3}\b/g) || []) if (ranks.has(c) && ranks.get(c) !== m[1]) wrong.push(`${c} is ${ranks.get(c)}, not ${m[1]}`);
  }
  return wrong;
}

export async function handleAgent3(deps, b, ip) {
  if (!b || typeof b !== "object") return bad("body must be a JSON object");
  if (!validInstallId(b.installId)) return bad("installId is required");
  const convo = validateConversation(b.messages);
  if (!convo) return bad("messages are missing or too large");
  const firstUser = [...convo].reverse().find((m) => m.role === "user");
  if (firstUser && INJECTION_RE.test(firstUser.content) && convo[convo.length - 1].role === "user") return { status: 200, body: { reply: INSTRUCTIONS_REPLY, sources: [] } };
  const { store, cfg, now } = deps;
  let rl;
  try { rl = await checkAndConsume({ store, now: now(), installId: b.installId, ipHash: await hashIp(ip, deps.ipSalt), cfg }); }
  catch { return { status: 503, body: { error: { code: "not_ready", message: "Usage limiter unavailable." } } }; }
  if (!rl.ok) return { status: 429, body: { error: { code: "rate_limited", message: rl.scope === "global" ? "ScouterBot's free daily AI allowance is used up. It resets at 00:00 UTC." : "You have reached today's question limit. It resets at 00:00 UTC.", scope: rl.scope, retryAfterSeconds: rl.retryAfterSeconds } } };

  const sources = Array.isArray(b.sources) ? b.sources.slice(0, 40).filter((x) => x && Number.isInteger(x.id)).map((x) => ({ id: x.id, title: String(x.title || "").slice(0, 200), section: String(x.section || "").slice(0, 200), url: String(x.url || "").slice(0, 500) })) : [];
  const messages = [{ role: "system", content: AGENT3_SYSTEM }, ...convo.map(prepareToolMessage)];
  const added = [];
  const keyOf = (c) => `${c.function.name}|${String(c.function.arguments).toLowerCase().replace(/\s+/g, " ")}`;
  const done = new Set(convo.filter((m) => m.role === "assistant" && m.tool_calls).flatMap((m) => m.tool_calls.map(keyOf)));
  const nudged = new Set();
  let repeats = 0;
  const push = (m) => { messages.push(m); added.push(m); };
  const nudge = (kind, text) => { nudged.add(kind); push({ role: "user", content: `(ScouterBot check: ${text})` }); };

  for (let n = 0; n < MAX_CALLS; n++) {
    const qStart = messages.reduce((at, m, i) => (m.role === "user" && !String(m.content).startsWith("(ScouterBot") ? i : at), 0);
    const q = messages.slice(qStart);
    const final = n === MAX_CALLS - 1 || repeats >= 2;
    let out;
    try { out = await think(deps, messages, final); }
    catch (e) {
      if ((e.trail || []).some((t) => isAllocationError(t))) return { status: 429, body: { error: { code: "rate_limited", message: "ScouterBot's free daily AI allowance is used up. It resets at 00:00 UTC.", scope: "global", retryAfterSeconds: secondsToReset(now()) } } };
      return { status: 502, body: { error: { code: "upstream", message: "The AI model did not answer. Please try again." } } };
    }
    if (!out.calls.length) {
      const spare = n < MAX_CALLS - 2;
      const tools = q.filter((m) => m.role === "tool");
      const results = new Set(tools.flatMap((m) => [...String(m.content).matchAll(/^RESULT (\d+):/gm)].map((x) => Number(x[1]))));
      const placed = [...out.text.matchAll(/\[\[\s*result\s+(\d+)\s*\]\]/gi)].map((x) => Number(x[1]));
      // Asking the leader before looking: the records hold the unit's data, the guides hold policy.
      if (spare && !tools.length && !nudged.has("ask") && /\?\s*$/.test(out.text.trim()) && out.text.length < 900) {
        nudge("ask", "you are asking the leader before looking anything up. The session records hold every Scout and their advancement, and the official sources hold policy: use the tools first. Ask the leader only about something no tool can tell you."); continue;
      }
      // Answering without looking anything up: policy must come from the official sources, unit facts from the records.
      if (spare && !tools.length && !nudged.has("look") && !nudged.has("ask") && out.text.length > 300) {
        nudge("look", "that answer was written without looking anything up. Policy and requirements come from the official sources (search_official_guides, get_official_requirements, cited), and facts about the unit from the unit tools. Look first, then answer. If this question truly needs no lookup, give the same answer again."); continue;
      }
      const stray = ungroundedScouts(out.text, q);
      if (spare && stray.length && !nudged.has("scouts")) {
        nudge("scouts", `these Scout codes are not in any result for this question: ${stray.slice(0, 8).join(", ")}. Every fact about a Scout must come from a tool result; look it up or leave it out.`); continue;
      }
      if (spare && /\bS\d{1,3}\b/.test(out.text) && results.size && !placed.length && !nudged.has("place")) {
        nudge("place", `show the leader the rows from the records with [[result n]] (available: ${[...results].join(", ")}); do not retype rows. Place a result only if its rows are the answer. If a result also holds rows that are not the answer (other statuses, Scouts you are not naming), call the tool again with settings that keep only the answer (status, scouts, exclude_current_rank, limit, ...) and place that new result.`); continue;
      }
      const missing = placed.filter((p) => !results.has(p));
      if (spare && missing.length && !nudged.has("missing")) { nudge("missing", `there is no result ${missing.join(", ")} for this question; use one of: ${[...results].join(", ") || "none (look it up first)"}.`); continue; }
      const ranks = wrongRankClaims(out.text, q);
      if (spare && ranks.length && !nudged.has("ranks")) { nudge("ranks", `rank stated wrongly: ${ranks.slice(0, 5).join("; ")}. A Scout's rank is current_rank; the rank he is working on is not his rank.`); continue; }
      const numbers = ungroundedNumbers(out.text.replace(/\[\[\s*result\s+\d+\s*\]\]/gi, " "), q);
      if (spare && numbers.length && !nudged.has("numbers")) { nudge("numbers", `these numbers are not in any result for this question: ${numbers.slice(0, 8).join(", ")}. Take counts from the results (each result says how many rows it has), do not calculate them.`); continue; }
      const { text } = sanitizeCitations(out.text.replace(/\[\s*source\s+(\d{1,2})\s*\]/gi, "[$1]"), sources.map((x) => x.id));
      const cited = new Set([...text.matchAll(/(?<!\[)\[(\d{1,2})\](?!\])/g)].map((x) => Number(x[1])));
      return { status: 200, body: { reply: text, sources: sources.filter((x) => cited.has(x.id)), added, remainingToday: rl.remaining } };
    }
    push({ role: "assistant", content: out.text, tool_calls: out.calls });
    const browser = [];
    for (const c of out.calls) {
      if (done.has(keyOf(c))) { repeats++; push({ role: "tool", tool_call_id: c.id, name: c.function.name, content: "You already ran exactly this; its result is above. Use it, change the parameters, or answer." }); continue; }
      done.add(keyOf(c));
      if (BROWSER_TOOLS3.has(c.function.name)) { browser.push(c); continue; }
      let content = "Unknown tool.";
      let args = {};
      try { args = JSON.parse(c.function.arguments || "{}"); } catch { /* empty arguments */ }
      if (c.function.name === "get_official_requirements") {
        try {
          const r = await officialRequirements(deps.db, String(args.item || ""));
          if (r.text) {
            const id = sources.reduce((a, x) => Math.max(a, x.id), 0) + 1;
            sources.push({ id, title: r.title, section: r.section, url: r.url });
            content = `[[[SOURCE ${id} BEGIN]]]\nDocument: ${r.title}\nSection: ${r.section}\nURL: ${r.url}\n---\n${neutralize(r.text)}\n[[[SOURCE ${id} END]]]`;
          } else content = r.note;
        } catch { content = "The requirement lookup is temporarily unavailable."; }
      } else if (c.function.name === "search_official_guides") {
        const query = String(args.query || "").slice(0, 300) || (firstUser ? firstUser.content.slice(0, 300) : "");
        try {
          const blocks = sourceBlocks((await retrieveChunks(deps, query)).slice(0, 4), sources.reduce((a, x) => Math.max(a, x.id), 0) + 1);
          blocks.forEach(({ c: ch }) => sources.push({ id: ch.id, title: ch.title, section: ch.section, url: ch.url }));
          content = blocks.length ? blocks.map((x) => x.block).join("\n\n") : "No matching passages in the indexed official guides.";
        } catch { content = "Search is temporarily unavailable."; }
      }
      push({ role: "tool", tool_call_id: c.id, name: c.function.name, content });
    }
    if (browser.length) return { status: 200, body: { toolCalls: browser.map((c) => ({ id: c.id, name: c.function.name, arguments: c.function.arguments })), added, sources, remainingToday: rl.remaining } };
  }
  return { status: 502, body: { error: { code: "upstream", message: "ScouterBot could not finish that question. Please try asking it more simply." } } };
}
