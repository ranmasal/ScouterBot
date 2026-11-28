// POST /api/interpret: the LLM reads the leader's question and decides what is being asked, returning a small
// structured plan. It never sees troop data (the extension runs troop plans locally) and names arrive already replaced
// by "Person 1", "Person 2"... Output is validated against a strict whitelist; anything else is rejected.
// Logging policy as everywhere: route/status/timing only, never the question.
import { chat } from "./ai.js";
import { utcDay, validInstallId, NEURON_KEY } from "./ratelimit.js";
import { neutralize } from "./sanitize.js";

const ROUTES = ["troop", "page", "policy", "ideas", "clarify"];
const OPS = ["item_status", "scout_progress", "ready_for_review", "needs_awarding", "ranking", "totals", "earned_list", "in_progress_list", "unsupported"];
const KINDS = ["rank", "rank_requirement", "merit_badge", "merit_badge_requirement", "award"];
const FOCUS = ["not_completed", "completed", "in_progress", "all"];
const OF = ["merit_badge", "award", "rank"];
const STATUS = ["completed", "approved", "awarded"];
const squash = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
export const GENERIC_CLARIFY = "Could you tell me a bit more? For example, which merit badge, rank or award you mean, or whether you're asking about your troop's records or the official rules.";

export const INTERPRET_SYSTEM = `You route questions for ScouterBot, an assistant for adult volunteer leaders of Scouting America (formerly BSA).
Reply with ONE JSON object and nothing else. No prose, no markdown fences.

"route" is one of:
- "troop": about the leader's OWN unit's Scouts and their advancement records (who has, needs, started or finished something; one Scout's progress; counts; most popular; what needs awarding; who is ready for a board of review; what was earned in a period).
- "page": about the web page the leader has open ("this page", "on my screen", "this roster").
- "policy": official rules, procedures or requirement text (Guide to Safe Scouting, Guide to Advancement, what a rank or merit badge requirement says, who may sign off, how many badges Eagle needs).
- "ideas": program ideas, games, activities, meeting plans.
- "clarify": only if you truly cannot tell between troop data and policy, or a needed detail is missing. Put one short question in "question".

Names of people were replaced with placeholders like "Person 1". Copy placeholders exactly; never invent names.

For route "troop" add "op" and its fields:
- "item_status": who has / has not / started a specific item. Fields: "item": {"kind": "rank"|"rank_requirement"|"merit_badge"|"merit_badge_requirement"|"award", "name": string, "requirement": string or null}, "focus": "not_completed"|"completed"|"in_progress"|"all".
  rank names: Scout, Tenderfoot, Second Class, First Class, Star, Life, Eagle. Merit badge name without "merit badge" (e.g. "First Aid"). Requirement like "5a".
  If the leader names a requirement by TOPIC instead of number ("the buddy system requirement", "the swim test"), do NOT guess a number: set "requirement": null and "topic": a few words (e.g. "buddy system").
- "scout_progress": what one Scout still needs. Fields: "scout": placeholder, "rank": rank name or null (null = their next rank).
- "ready_for_review": who is ready for a Scoutmaster conference / board of review. No fields.
- "needs_awarding": items approved but not yet presented (Court of Honor list). Fields: "of": "merit_badge"|"award"|"rank"|null, "from": date or null, "to": date or null.
- "ranking": most/least popular items, or which Scouts have the most. Fields: "of": "merit_badge"|"award"|"rank", "order": "most"|"least", "by": "item"|"scout", "limit": number 1-25, "status": "completed"|"approved"|"awarded".
- "totals": how many were earned. Fields: "of": "merit_badge"|"award"|"rank", "from": date or null, "to": date or null, "status": "completed"|"approved"|"awarded".
  "status": "awarded" when the leader says awarded / presented / handed out / received; "approved" when they say approved / signed off; otherwise "completed" (includes items still waiting for approval).
- "earned_list": what was completed in a period and/or by one Scout. Fields: "scout": placeholder or null, "of": "merit_badge"|"award"|"rank"|null, "from": date or null, "to": date or null.
- "in_progress_list": everything started but not finished (requirements recorded, item not complete), for the whole troop or one Scout. Fields: "of": "merit_badge"|"award"|"rank"|null, "scout": placeholder or null, "by": "scout"|"item".
  For ONE named item ("anybody partway through Cooking?") use "item_status" with "focus": "in_progress" instead.
- "unsupported": the question IS about the troop's own records but none of the ops above can answer it. Fields: "need": a short description of what was asked (no names; keep placeholders).
A question that asks to list, count, show or compare the troop's Scouts or their records is ALWAYS route "troop" (use "unsupported" if no op fits). Never send such a question to "policy".
A progress report, "how are we doing", "what's pending", or suggestions for helping OUR Scouts advance is route "troop" with op "unsupported" (the troop assistant reads the records and writes it), never "ideas" or "policy".
Dates are YYYY-MM-DD. Resolve them from TODAY using whole calendar periods: "last month" = the first to the last day of the previous calendar month; "this month" = the 1st of this month to TODAY; "this year" = January 1 to TODAY; "in June" = June 1-30 of the most recent June; "this summer" = June 1 to August 31.
Prefer "policy" over "clarify" for questions about rules, roles or permissions ("who can sign off", "who may approve") and for national or council-wide statistics (policy will say if the guides do not cover it). Use "clarify" only when it could be either the troop's own records or a rule.

For "policy" and "ideas" add nothing else.

FOLLOW-UPS: if PREVIOUS is given, it is the leader's last question and how you understood it. Use it to resolve short follow-ups ("the least popular one?", "what about Cooking?", "and last month?", "who are they?"): keep everything from the previous plan that the new question does not change. Never answer "clarify" by repeating the leader's own words; if you must clarify, ask a specific question.

Examples (TODAY 2026-11-27):
Q: Who still needs Tenderfoot 5a?
{"route":"troop","op":"item_status","item":{"kind":"rank_requirement","name":"Tenderfoot","requirement":"5a"},"focus":"not_completed"}
Q: How many Scouts have outstanding requirements for American Heritage?
{"route":"troop","op":"item_status","item":{"kind":"merit_badge","name":"American Heritage","requirement":null},"focus":"in_progress"}
Q: What does Person 1 have left for First Class?
{"route":"troop","op":"scout_progress","scout":"Person 1","rank":"First Class"}
Q: Which merit badges did our Scouts finish this summer?
{"route":"troop","op":"earned_list","scout":null,"of":"merit_badge","from":"2026-06-01","to":"2026-08-31"}
Q: What's our most popular merit badge?
{"route":"troop","op":"ranking","of":"merit_badge","order":"most","by":"item","limit":10}
Q: What do I need to buy for the court of honor?
{"route":"troop","op":"needs_awarding","of":null,"from":null,"to":null}
Q: Has everyone done the swim test requirement for Second Class?
{"route":"troop","op":"item_status","item":{"kind":"rank_requirement","name":"Second Class","requirement":null,"topic":"swim test"},"focus":"not_completed"}
Q: How many ranks were earned last month?
{"route":"troop","op":"totals","of":"rank","from":"2026-10-01","to":"2026-10-31"}
Q: Can you list all awards in progress by Scout?
{"route":"troop","op":"in_progress_list","of":"award","scout":null,"by":"scout"}
Q: What is Person 1 working on right now?
{"route":"troop","op":"in_progress_list","of":null,"scout":"Person 1","by":"item"}
Q: Can you give me a progress report of the troop and suggestions to get our Scouts moving in rank?
{"route":"troop","op":"unsupported","need":"troop progress report with suggestions"}
Q: Which Scouts have the most camping nights?
{"route":"troop","op":"unsupported","need":"camping nights per Scout"}
Q: What is Tenderfoot requirement 5a?
{"route":"policy"}
Q: Who can sign off Tenderfoot requirements?
{"route":"policy"}
Q: What is the most popular merit badge nationwide?
{"route":"policy"}
Q: Can a 17-year-old Scout drive to the campout?
{"route":"policy"}
Q: Fun games to teach knots?
{"route":"ideas"}
Q: How many Scouts on this page are First Class?
{"route":"page"}`;

const str = (v, max = 80) => (typeof v === "string" && v.trim() && v.length <= max ? v.trim() : null);
const date = (v) => (v === null || v === undefined ? null : typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v)) ? v : undefined);
const placeholder = (v) => (typeof v === "string" && /^Person \d{1,2}$/.test(v.trim()) ? v.trim() : null);

/** Strict whitelist. Returns a clean plan or null. */
export function validatePlan(p) {
  if (!p || typeof p !== "object" || !ROUTES.includes(p.route)) return null;
  if (p.route === "clarify") { const q = str(p.question, 240); return q ? { route: "clarify", question: q } : null; }
  if (p.route !== "troop") return { route: p.route };
  if (!OPS.includes(p.op)) return null;
  const out = { route: "troop", op: p.op };
  const range = () => { const f = date(p.from), t = date(p.to); if (f === undefined || t === undefined) return false; out.from = f; out.to = t; return true; };
  const ofOrNull = (v) => (v === null || v === undefined ? null : OF.includes(v) ? v : undefined);
  switch (p.op) {
    case "item_status": {
      const it = p.item || {};
      if (!KINDS.includes(it.kind) || !str(it.name)) return null;
      const req = it.requirement === null || it.requirement === undefined ? null : str(String(it.requirement), 12);
      const topic = req ? null : str(it.topic, 60);
      if ((it.kind === "rank_requirement" || it.kind === "merit_badge_requirement") && !req && !topic) return null;
      out.item = { kind: it.kind, name: str(it.name), requirement: req, ...(topic ? { topic } : {}) };
      out.focus = FOCUS.includes(p.focus) ? p.focus : "all";
      return out;
    }
    case "scout_progress":
      if (!placeholder(p.scout)) return null;
      out.scout = placeholder(p.scout);
      out.rank = p.rank === null || p.rank === undefined ? null : str(p.rank, 20);
      return out;
    case "ready_for_review": return out;
    case "needs_awarding": { const o = ofOrNull(p.of); if (o === undefined || !range()) return null; out.of = o; return out; }
    case "ranking":
      if (!OF.includes(p.of) || !["most", "least"].includes(p.order) || !["item", "scout"].includes(p.by)) return null;
      out.of = p.of; out.order = p.order; out.by = p.by;
      out.limit = Number.isInteger(p.limit) && p.limit >= 1 && p.limit <= 25 ? p.limit : 10;
      out.status = STATUS.includes(p.status) ? p.status : "completed";
      return out;
    case "totals": if (!OF.includes(p.of) || !range()) return null; out.of = p.of; out.status = STATUS.includes(p.status) ? p.status : "completed"; return out;
    case "in_progress_list": {
      const o = ofOrNull(p.of);
      if (o === undefined) return null;
      if (p.scout !== null && p.scout !== undefined && !placeholder(p.scout)) return null;
      out.of = o; out.scout = placeholder(p.scout); out.by = p.by === "item" ? "item" : "scout";
      return out;
    }
    case "unsupported": { const need = str(p.need, 120); if (!need) return null; out.need = need; return out; }
    case "earned_list": {
      const o = ofOrNull(p.of);
      if (o === undefined || !range()) return null;
      if (p.scout !== null && p.scout !== undefined && !placeholder(p.scout)) return null;
      out.of = o; out.scout = placeholder(p.scout);
      return out;
    }
  }
  return null;
}

/** First {...} block in the model output, parsed. */
export function extractJson(text) {
  const s = String(text || "").replace(/<think>[\s\S]*?<\/think>/gi, "");
  const a = s.indexOf("{"), b = s.lastIndexOf("}");
  if (a < 0 || b <= a) return null;
  try { return JSON.parse(s.slice(a, b + 1)); } catch { return null; }
}

export const INTERPRET_CAP_FACTOR = 3; // interpret calls are ~5x cheaper than answers; allow 3x the chat caps

export async function handleInterpret(deps, b) {
  const bad = (m) => ({ status: 400, body: { error: { code: "bad_request", message: m } } });
  if (!b || typeof b !== "object") return bad("body must be a JSON object");
  if (!validInstallId(b.installId)) return bad("installId is required");
  if (typeof b.message !== "string" || !b.message.trim() || b.message.length > 600) return bad("message must be 1..600 characters");
  const { store, cfg, now } = deps;
  const day = utcDay(now());
  const keys = { [`xi:${b.installId}`]: cfg.dailyCap * INTERPRET_CAP_FACTOR };
  if (cfg.globalDailyCap > 0) keys.xg = cfg.globalDailyCap * INTERPRET_CAP_FACTOR;
  let used;
  try { used = await store.getUsage(day, [...Object.keys(keys), NEURON_KEY]); } catch { return { status: 503, body: { error: { code: "not_ready", message: "Usage limiter unavailable." } } }; }
  if (Object.entries(keys).some(([k, cap]) => (used[k] || 0) >= cap)) return { status: 200, body: { route: "unknown", reason: "limit" } };
  if (cfg.neuronBudget > 0 && (used[NEURON_KEY] || 0) >= cfg.neuronBudget) return { status: 200, body: { route: "unknown", reason: "limit" } };
  await store.bumpUsage(day, Object.keys(keys));
  const today = day;
  // Optional follow-up context: the previous (already name-masked) question and the plan it produced.
  const prev = b.previous && typeof b.previous === "object" && typeof b.previous.question === "string" && b.previous.question.length <= 600
    ? `PREVIOUS Q: ${neutralize(b.previous.question.trim())}\nPREVIOUS PLAN: ${JSON.stringify(validatePlan(b.previous.plan) || { route: "unknown" })}\n` : "";
  const messages = [
    { role: "system", content: INTERPRET_SYSTEM },
    { role: "user", content: `TODAY ${today}\n${prev}Q: ${neutralize(b.message.trim())}` },
  ];
  try {
    const { text } = await chat(deps.ai, { ...cfg, maxOutputTokens: 300, temperature: 0, firstTokenMs: 8000, modelTimeoutMs: 12000 }, messages);
    const raw = extractJson(text);
    let plan = validatePlan(raw);
    // Safety net: the model knew it was a troop question but produced a plan we can't run. Answer honestly
    // ("can't do that yet") instead of letting it fall through to a policy search.
    if (!plan && raw && raw.route === "troop") plan = { route: "troop", op: "unsupported", need: str(raw.need, 120) || "a troop records question ScouterBot could not map" };
    // Never bounce the leader's own words back as a "clarifying question".
    if (plan && plan.route === "clarify" && (squash(plan.question) === squash(b.message) || squash(b.message).includes(squash(plan.question)))) plan.question = GENERIC_CLARIFY;
    return { status: 200, body: plan || { route: "unknown", reason: "unparsed" } };
  } catch {
    return { status: 200, body: { route: "unknown", reason: "model" } };
  }
}
