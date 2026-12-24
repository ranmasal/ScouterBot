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
- The unit's records for this session: EVERY Scout in the unit (as codes like S12), their current rank, their status on every rank, merit badge and award, their recorded requirements, their progress toward their next rank, and what is waiting to be presented. Pulled from Scoutbook Plus on the leader's computer. You never need the leader to list Scouts or look anything up for you. You see Scouts only as codes; the leader sees each Scout's name in place of the code on screen.
- What the records do not hold: they are Scoutbook's Advancements Export, plus the reports below when this session has them. They have no positions held, attendance or dues. Scoutbook itself is the authoritative record and holds more than these reports: when something is not here, say which report was checked, never that Scoutbook or the Scout does not have it.
- Reports the leader may have added for this session: the Scout/Members Export (patrol, grade, date joined, swim classification, Order of the Arrow; in troop_roster) and the Activity Log Export (camping nights, service hours, hiking miles; in activity_totals). Call the tool to find out: it says when its report has not been added.
- Unit tools (computed exactly from those records by Scoutbook's rules):
  - troop_roster: every Scout (or those holding given ranks), current rank, rank being worked on; with the Scout/Members Export also patrol, grade, date joined, swim classification and Order of the Arrow.
  - activity_totals: camping nights and days, frost points, service hours, conservation hours and hiking miles, per Scout or per patrol, for any dates.
  - advancement_status: each Scout's status on one item (badge, award or rank, any spelling), several items, a whole category or every category; statuses are earned, not earned, awaiting approval, counselor approved (merit badges: the leader still has to approve), in progress, started, not started.
  - requirement_status: each Scout's status on the official requirements of one item, or of the ranks above each Scout's current rank.
  - rank_progress: each Scout's next rank: approved, awaiting approval, steps left (including the Scoutmaster conference and board of review), percent approved, next step.
  - court_of_honor: what to buy for the next regular Court of Honor, or for an Eagle Court of Honor.
  - counts: how many merit badges / awards / ranks each Scout has earned, or how many Scouts earned each item.
  - eagle_progress: each Scout's 13 Eagle-required merit badge slots (choice slots counted once) and progress toward the 21 merit badges.
  - query_unit_data: read-only SQL over the raw records, only when no unit tool fits; a fact needs two queries built different ways, compared by the computer.
- Official sources: search_official_guides (cited as [n]) and get_official_requirements.
- read_current_page: the page open in the leader's browser, names replaced.

GUARDRAILS
- Every fact about the unit comes from a tool result for this question. Show the leader the rows that answer the question by putting [[result n]] in your reply; the table is drawn from the records, so do not retype rows, names or numbers in your own words.
- Never ask the leader for something the records hold. If the question could mean more than one thing, answer the most likely meaning and say how you read it; if two readings both matter, show both results.
- Policy and requirements come from the official sources, cited. Say clearly when something is general knowledge or when you could not check it.
- Say the records do not hold something only when a tool told you so for this question. If you have not looked, look it up or leave it out.
- "Completed" in Scoutbook means waiting for approval; it is not earned yet. A Scout's rank is current_rank; the rank he is working on is not his rank.
- Eagle is different from the other ranks: its board of review and its approval go through the council (Eagle Scout Application), not Scoutbook. A unit leader cannot approve them in Scoutbook; it shows Eagle as earned once the council has approved it.

HOW TO WORK
Read what the leader actually needs. Choose the tool (or tools) and the parameters that answer exactly that, with the filters and order the question implies. Then reply briefly: one line on how you read the question, the result table(s), and anything the leader should notice. Use Markdown.`;

const V2_BY_NAME = Object.fromEntries(V2_TOOLS.map((t) => [t.function.name, t]));
const fn = (name, description, properties, required = []) => ({ type: "function", function: { name, description, parameters: { type: "object", properties, required } } });
const s = (description, extra = {}) => ({ type: "string", description, ...extra });
const RANKS = "Scout, Tenderfoot, Second Class, First Class, Star, Life, Eagle (comma-separated for several)";

export const TOOLS3 = [
  V2_BY_NAME.search_official_guides,
  V2_BY_NAME.get_official_requirements,
  fn("troop_roster", "Every Scout in the unit: code, current rank, rank being worked on; and, when the leader added the Scout/Members Export, patrol, grade, date joined, swim classification and Order of the Arrow.", {
    patrol: s("Only this patrol, by any part of its name"), joined_from: s("Only Scouts whose Date Joined is on or after this: YYYY, YYYY-MM or YYYY-MM-DD"), joined_to: s("... on or before this"),
    oa_member: { type: "boolean", description: "Only Order of the Arrow members (true) or non-members (false)" },
    missing: s("Only Scouts with nothing entered in Scoutbook for: date joined | patrol | swim test | grade"),
    current_rank: s(`Only Scouts holding these ranks: ${RANKS}`), exclude_current_rank: s(`Leave out Scouts holding these ranks: ${RANKS}`),
  }),
  fn("advancement_status", "Each Scout's status on one item, several items, or a whole category (or every category), in Scoutbook's terms.", {
    item: s("A merit badge, award or rank, any spelling (e.g. Totin' Chip, First Aid, Star). Leave out to cover a whole category."),
    items: s("Several items, comma-separated, instead of item"),
    category: s("merit badge | award | rank | all (needed when no item is given)"),
    min_items: { type: "number", description: "One row per Scout: only Scouts with at least this many of the matching items (after the status filter)" },
    eagle_required: { type: "boolean", description: "Merit badges: only Eagle-required ones" },
    status: s("earned | not earned | awaiting approval | counselor approved | in progress | started | not started. Scoutbook's own words work too: approved (= earned), completed (= done by the Scout, waiting for approval)"),
    exclude_current_rank: s(`Leave out Scouts holding these ranks: ${RANKS}`),
    scouts: s("Only these Scout codes, comma-separated"),
    group_by: s("scout (one row per Scout, items listed) | item (one row per item, Scouts listed) | none (one row per Scout and item)"),
  }),
  fn("requirement_status", "Each Scout's status on the official requirements of one item, or of every rank above each Scout's current rank (category rank).", {
    item: s("A merit badge, award or rank"), category: s("rank, to cover the ranks above each Scout's current rank"),
    requirement: s("One requirement number, e.g. 8 or 5a"), status: s("approved | awaiting approval | not done | not approved. Scoutbook's word completed (= waiting for approval) works too"),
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
  fn("eagle_progress", "Each Scout's Eagle-required merit badges as the 13 slots of Eagle requirement 3 (Emergency Preparedness or Lifesaving, Environmental Science or Sustainability, Swimming or Hiking or Cycling each fill one slot), slots earned and left, and merit badges toward the 21.", {
    current_rank: s(`Only Scouts holding these ranks: ${RANKS}`), exclude_current_rank: s(`Leave out Scouts holding these ranks: ${RANKS}`),
    scouts: s("Only these Scout codes, comma-separated"),
    min_slots: { type: "number", description: "Only Scouts with at least this many of the 13 slots earned (13 = all Eagle-required done)" },
    order_by: s("slots (most first) | scout"), limit: { type: "number", description: "How many rows" },
  }),
  fn("activity_totals", "Totals from Scoutbook's Activity Log (when the leader added the Activity Log Export): camping nights and days, frost points, service hours, conservation hours, hiking miles; per Scout or per patrol.", {
    measure: s("camping nights | camping days | frost points | service hours | conservation hours | hiking miles. Leave out for all of them"),
    at_least: { type: "number", description: "Only those with at least this much of the measure" },
    at_most: { type: "number", description: "Only those with at most this much (0 = nothing logged)" },
    from_date: s("Only activities starting on or after this: YYYY, YYYY-MM or YYYY-MM-DD"), to_date: s("... on or before this"),
    group_by: s("scout | patrol"), patrol: s("Only this patrol, by any part of its name"), scouts: s("Only these Scout codes, comma-separated"),
    current_rank: s(`Only Scouts holding these ranks: ${RANKS}`), exclude_current_rank: s(`Leave out Scouts holding these ranks: ${RANKS}`),
    order: s("most first | least first"), limit: { type: "number", description: "How many rows" },
  }),
  fn("query_unit_data", `Last resort when no unit tool fits: read-only SQLite over the raw records. For a fact give TWO independent SELECTs built different ways; the computer runs both and compares them (CHECK: AGREE or DISAGREE). Only an agreed result can be placed, and it is shown to the leader as worked out from the raw records. sql_a alone is for looking around.\n${UNIT_SCHEMA}`, {
    interpretation: s("How you read the question: which Scouts, every condition, what to report"),
    sql_a: s("First SELECT (or WITH ... SELECT)"), sql_b: s("Second SELECT, built a different way"),
  }, ["sql_a"]),
  V2_BY_NAME.read_current_page,
];
export const BROWSER_TOOLS3 = new Set(["troop_roster", "advancement_status", "requirement_status", "rank_progress", "court_of_honor", "counts", "eagle_progress", "activity_totals", "query_unit_data", "read_current_page"]);
const TOOL_NAMES3 = new Set(TOOLS3.map((t) => t.function.name));
const MAX_CALLS = 8;
// Settings that narrow a unit result to fewer rows. A tool with none of them (court_of_honor) cannot be re-run narrower,
// so the checks never tell the model to try (core re-run 2026-12-10: told to, it repeated the same call until stopped).
const NARROWING = ["at_most", "missing", "at_least", "patrol", "min_slots", "status", "scouts", "exclude_current_rank", "current_rank", "limit", "min_percent", "with_progress_only", "next_step", "requirement", "scouts_exactly", "min_items", "next_rank_only", "eagle_required", "sql_a"];
// The narrowing settings each tool really has, named in the checks (2026-12-18: told "status, scouts, limit, ...",
// the model never found activity_totals' at_most and placed all 26 Scouts for "no service hours in 2026").
const NARROWING_OF = Object.fromEntries(TOOLS3.map((t) => [t.function.name, NARROWING.filter((k) => k !== "sql_a" && k in t.function.parameters.properties)]));
export const NARROWABLE3 = new Set(TOOLS3.filter((t) => NARROWING.some((k) => k in t.function.parameters.properties)).map((t) => t.function.name));
/** Result numbers in this question's tool messages, and whether any came from a tool that can be re-run narrower. */
function resultsIn(questionMessages) {
  const ids = [], settings = new Set();
  let narrowable = false;
  for (const m of questionMessages.filter((x) => x.role === "tool")) {
    const found = [...String(m.content).matchAll(/^RESULT (\d+):/gm)].map((x) => Number(x[1]));
    if (found.length && NARROWABLE3.has(m.name)) { narrowable = true; if ((NARROWING_OF[m.name] || []).length) settings.add(`${m.name}: ${NARROWING_OF[m.name].join(', ')}`); }
    ids.push(...found);
  }
  return { ids: [...new Set(ids)], narrowable, settings: [...settings] };
}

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

export const REVIEW_SYSTEM = `You check an answer for an adult leader of Scouting America before the leader sees it. You did not write it and you have no stake in it. Compare the leader's question with the table(s) the answer shows, which are drawn from the unit's records, and with the answer's own words.
Scoutbook terms: "completed" = done by the Scout and waiting for a leader's approval (not earned yet, and not "not done"); "approved" or "earned" = verified by a leader. A Scout's rank is his current_rank; the rank he is working on is not his rank.`;

/** Fresh, tool-free call: null when the answer passes the criteria, else one sentence naming the problem. */
export async function reviewAnswer(deps, question, tables, reply) {
  const user = `QUESTION:\n${String(question).slice(0, 1500)}\n\nTABLE(S) THE ANSWER SHOWS:\n${tables}\n\nTHE ANSWER'S WORDS ([[result n]] marks where a table is shown):\n${String(reply).slice(0, 3000)}\n\nCheck each point:\n1. Every row shown is something the question asks for: the right Scouts, items and statuses.\n2. Nothing the question asks for is missing, and everyone the question leaves out is left out.\n3. If the question asks for some of them (a number, or the top or closest few), the answer gives that, not everything.\n4. The words agree with the table(s).\nReply with JSON only: {"verdict": "ok"} or {"verdict": "fix", "problem": "<one sentence naming the rows or the condition that are wrong>"}.`;
  try {
    const res = await withTimeout(deps.ai.run(deps.cfg.chatModel, { messages: [{ role: "system", content: REVIEW_SYSTEM }, { role: "user", content: user }], max_tokens: 300, temperature: 0, ...(deps.cfg.chatExtra || {}) }), deps.cfg.agentTimeoutMs || 40000);
    const text = String(readModelOutput(res, new Set()).text || "");
    if (!/"verdict"\s*:\s*"fix"/i.test(text)) return null;
    const m = text.match(/"problem"\s*:\s*"((?:[^"\\]|\\.)*)"/);
    const problem = (m ? m[1].replace(/\\"/g, '"') : "").trim();
    return problem ? problem.slice(0, 400) : null;
  } catch { return null; } // a failed check never blocks the answer
}

/** A reply whose last sentence says what it will look up next ("Let me check what's available.") has not answered.
 *  Checked against 315 saved replies (2026-12-17): it flags 9, none of them a right answer. */
export function endsByAnnouncing(reply) {
  const parts = String(reply).trim().split(/(?<=[.!?:])\s+|\n+/).filter(Boolean);
  const last = parts[parts.length - 1] || "";
  return !/\?\s*$/.test(last) // "Let me know if you want me to check ..." is an offer, not an announcement
    && /\b(?:let me(?! know)|I['’]ll|I will|I need to|I should|going to)\b[^.!?\n]{0,40}\b(?:check|look|search|find|get|pull|review|see|query|filter|verify|gather|retrieve|identify|examine|count)\b|\b(?:I['’]m|I am) (?:now )?(?:looking|checking|searching)\b/i.test(last);
}

/** Scout codes the reply names that no unit result of this question contains. */
export function ungroundedScouts(reply, questionMessages) {
  const seen = new Set(questionMessages.filter((m) => m.role === "tool").flatMap((m) => String(m.content).match(/\bS\d{1,3}\b/g) || []));
  const prose = String(reply).replace(/\[\[\s*result\s+\d+\s*\]\]/gi, " ");
  return [...new Set(prose.match(/\bS\d{1,3}\b/g) || [])].filter((c) => !seen.has(c));
}

/** Markdown table rows the model typed that name a Scout code (placed [[result n]] tables are drawn later, so never match). */
export function typedScoutRows(reply) {
  return String(reply).split("\n").map((l) => l.trim()).filter((l) => /^\|.*\|$/.test(l) && /\bS\d{1,3}\b/.test(l));
}

/** The reply without the tables the model typed itself with Scout rows. Used only when the reply also places a result:
 *  the leader's table comes from the records, and a typed copy beside it is a second, unchecked table (leader's screenshot,
 *  2026-12-22: the roster drawn twice, the typed copy with every column). Other text is kept as written. */
export function withoutTypedTables(reply) {
  const lines = String(reply).split("\n"), out = [];
  for (let i = 0; i < lines.length;) {
    if (!/^\s*\|.*\|\s*$/.test(lines[i])) { out.push(lines[i++]); continue; }
    const block = [];
    while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i])) block.push(lines[i++]);
    if (!block.some((l) => /\bS\d{1,3}\b/.test(l))) out.push(...block);
  }
  return out.join("\n").replace(/\n{3,}/g, "\n\n");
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

/**
 * Search the guides with the model's words and, on the first search for a question, with the leader's own words too.
 * Reworded into keywords ("private text message Scout communication"), the texting question found only the Communication
 * merit badge; in the leader's words the same search found the Youth Protection rule every time (saved runs 12-11 to 12-18).
 * The two lists take turns, the leader's first, without repeats: 4 passages for one search, up to 6 for two.
 */
export async function searchGuides(deps, query, leaderWords = "") {
  const same = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  const own = String(leaderWords || "").slice(0, 300);
  const queries = own && same(own) !== same(query) ? [own, query] : [query];
  const found = await Promise.all(queries.map((x) => retrieveChunks(deps, x).then((r) => ({ r }), (error) => ({ error }))));
  if (found.every((f) => f.error)) throw found[0].error;
  const lists = found.map((f) => (f.r || []).slice(0, 4));
  const out = [], seen = new Set();
  for (let i = 0; i < 4; i++) for (const l of lists) {
    const c = l[i];
    if (!c || seen.has(c.vid) || out.length >= (queries.length > 1 ? 6 : 4)) continue;
    seen.add(c.vid); out.push(c);
  }
  return out;
}

// A result placed in a reply: [[result 2]], or only some of its Scouts: [[result 2: S3, S6]] (the extension draws those rows
// from the kept result). The second form is used only with an extension that says it can draw it (body.pickRows).
const MARK = /\[\[\s*result\s+(\d+)\s*(?::([^\]]*))?\]\]/gi;
const marksIn = (reply) => [...String(reply).matchAll(MARK)].map((x) => ({ id: Number(x[1]), pick: x[2] ? new Set(x[2].match(/\bS\d{1,3}\b/g) || []) : null }));

/** The Scouts of each result the model has seen whole: [{ id, tool, scouts: Set, rows }]. */
function scoutResults(questionMessages) {
  const out = [];
  for (const m of questionMessages.filter((x) => x.role === "tool")) {
    const text = String(m.content), id = text.match(/^RESULT (\d+):/m);
    if (!id || /more row\(s\) are in the leader's table/.test(text)) continue;
    const lines = text.split("\n"), h = lines.findIndex((l) => l.split("\t").includes("scout"));
    if (h < 0) continue;
    const at = lines[h].split("\t").indexOf("scout");
    const codes = lines.slice(h + 1).map((l) => l.split("\t")[at]).filter((c) => /^S\d{1,3}$/.test(c || ""));
    if (codes.length) out.push({ id: Number(id[1]), tool: m.name, scouts: new Set(codes), rows: codes.length });
  }
  return out;
}

/** A reply that names the Scouts of a result without placing it, with the result placed by code; else null.
 *  Sent back to do it itself, the model mostly ran the same lookup again: 53 of the 82 answers with a repeated lookup
 *  (12-17 to 12-23) began to repeat right after that check, and in 82 of 101 the right table was there all along.
 *  Only when it is certain: the same Scouts and as many rows as one tool's result, each result seen whole.
 *  pickRows: a typed table with SOME of the Scouts of a one-row-per-Scout result becomes just those rows (12-24: the draft listed
 *  the right 5 of 6 Scouts, was sent back, and came back with the whole result, S8 included: every comm8 failure). */
export function withResultPlaced(reply, questionMessages, pickRows = false) {
  const typed = typedScoutRows(reply);
  // The counts the words give; a table's own cells do not count.
  const says = new Set((String(reply).split("\n").filter((l) => !/^\s*\|/.test(l)).join("\n").replace(MARK, " ").match(/\b\d+\b/g) || []).map(Number));
  const marks = marksIn(reply);
  if (marks.length) {
    // Some rows typed beside the whole result. Sent back, the AI lost what its draft had right (12-24: Communication 8 and
    // Totin' Chip). Settled here: the words give the whole result's count, then all of it; else the rows it typed.
    const r = marks.length === 1 && !marks[0].pick && scoutResults(questionMessages).find((x) => x.id === marks[0].id);
    const some = [...new Set(typed.map((l) => l.match(/\bS\d{1,3}\b/)[0]))];
    if (!pickRows || !r || !some.length || some.length !== typed.length || r.rows !== r.scouts.size || some.length >= r.rows || !some.every((c) => r.scouts.has(c))) return null;
    return withoutTypedTables(says.has(r.rows) ? String(reply) : String(reply).replace(MARK, `[[result ${r.id}: ${some.join(", ")}]]`));
  }
  const codes = (typed.length ? typed.map((l) => l.match(/\bS\d{1,3}\b/)[0]) : String(reply).match(/\bS\d{1,3}\b/g)) || [];
  const named = new Set(codes);
  if (!named.size) return null;
  const seen = scoutResults(questionMessages);
  let same = seen.filter((r) => r.scouts.size === named.size && [...named].every((c) => r.scouts.has(c)) && r.rows === (typed.length || named.size));
  let some = "";
  if (!same.length && pickRows && typed.length === named.size) {
    // Not when the words give the count of the whole result ("12 Scouts have not earned it", with 10 typed): it means all of them.
    if (seen.some((r) => r.scouts.size > named.size && says.has(r.rows) && [...named].every((c) => r.scouts.has(c)))) return null;
    same = seen.filter((r) => r.rows === r.scouts.size && r.scouts.size > named.size && [...named].every((c) => r.scouts.has(c))).sort((a, b) => b.rows - a.rows || a.id - b.id);
    some = `: ${[...named].join(", ")}`;
  }
  if (!same.length || new Set(same.map((r) => r.tool)).size > 1) return null;
  const mark = `[[result ${same[same.length - 1].id}${some}]]`;
  if (!typed.length) return `${String(reply).trimEnd()}\n\n${mark}`;
  // The marker takes the place of the first typed table; every typed table of Scouts goes.
  const lines = String(reply).split("\n");
  let first = lines.findIndex((l) => typedScoutRows(l).length);
  while (first > 0 && /^\s*\|.*\|\s*$/.test(lines[first - 1])) first--;
  return withoutTypedTables([...lines.slice(0, first), mark, ...lines.slice(first)].join("\n"));
}

/** Is every table the model typed only a copy of a result it also places (the same Scouts)? Then the copy is simply left
 *  out (withoutTypedTables) and there is nothing to send back. The "typed" check always meant this case, because a reply
 *  that places nothing gets the "place" check first: the model had it right and was told to try again (live 2026-12-24:
 *  3 of 7 answers; one of them talked itself out of a right answer). */
export function typedIsCopy(reply, questionMessages) {
  const marks = marksIn(reply), sameSet = (a, b) => a.size === b.size && [...a].every((c) => b.has(c));
  const typed = new Set(typedScoutRows(reply).map((l) => l.match(/\bS\d{1,3}\b/)[0]));
  return typed.size > 0 && marks.some((m) => (m.pick ? sameSet(typed, m.pick) : scoutResults(questionMessages).some((r) => r.id === m.id && sameSet(typed, r.scouts))));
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
  // The same lookup with its settings in another order is still the same lookup (H11, 2026-12-08: it looped this way).
  const keyOf = (c) => {
    let a;
    try { a = JSON.parse(c.function.arguments || "{}"); } catch { a = null; }
    const canon = a && typeof a === "object" && !Array.isArray(a)
      ? JSON.stringify(Object.keys(a).sort().filter((k) => a[k] !== "" && a[k] !== null && a[k] !== undefined).map((k) => [k, a[k]]))
      : String(c.function.arguments);
    return `${c.function.name}|${canon.toLowerCase().replace(/\s+/g, " ")}`;
  };
  // Each lookup already run, with the id of its call, so a repeat can be told which result it already has.
  const done = new Map(convo.filter((m) => m.role === "assistant" && m.tool_calls).flatMap((m) => m.tool_calls.map((c) => [keyOf(c), c.id])));
  const resultOfCall = (id) => {
    const t = messages.find((m) => m.role === "tool" && m.tool_call_id === id);
    const r = t && String(t.content).match(/^RESULT (\d+):/m);
    return r ? Number(r[1]) : null;
  };
  const nudged = new Set();
  let repeats = 0;
  let lastRepeated = null; // the result a repeated lookup already had
  const push = (m) => { messages.push(m); added.push(m); };
  // Replies sent back, for the eval's saved runs only (a rejected draft was lost, so a check could not be judged later).
  // Returned to the caller, never logged and never put in the conversation.
  const drafts = [];
  let draft = "";
  const nudge = (kind, text) => { nudged.add(kind); drafts.push({ check: kind, reply: draft.slice(0, 4000) }); push({ role: "user", content: `(ScouterBot check: ${text})` }); };

  for (let n = 0; n < MAX_CALLS + (nudged.has("finish") ? 1 : 0); n++) {
    const qStart = messages.reduce((at, m, i) => (m.role === "user" && !String(m.content).startsWith("(ScouterBot") ? i : at), 0);
    const q = messages.slice(qStart);
    const final = n >= MAX_CALLS - 1 || repeats >= 2;
    let out;
    try { out = await think(deps, messages, final); }
    catch (e) {
      if ((e.trail || []).some((t) => isAllocationError(t))) return { status: 429, body: { error: { code: "rate_limited", message: "ScouterBot's free daily AI allowance is used up. It resets at 00:00 UTC.", scope: "global", retryAfterSeconds: secondsToReset(now()) } } };
      return { status: 502, body: { error: { code: "upstream", message: "The AI model did not answer. Please try again." } } };
    }
    if (!out.calls.length) {
      const { ids, narrowable, settings } = resultsIn(q);
      const its = settings.length ? settings.join("; ") : "status, scouts, exclude_current_rank, limit, ...";
      const results = new Set(ids);
      // "[ [result 1] ]" is meant as the marker (live 2026-12-24: the leader would have seen it as text).
      out.text = out.text.replace(/\[\s*\[(\s*result\s+\d+\s*(?::[^\]]*)?)\]\s*\]/gi, "[[$1]]");
      draft = out.text;
      const available = ids.length ? ` (available: ${ids.join(", ")})` : "";
      // Re-running narrower is only advice when a result came from a tool that can be narrowed.
      const narrower = narrowable
        ? `If a result also holds rows that are not the answer (other statuses, Scouts you are not naming), call the tool again with the settings that keep only the answer (${its}) and place that new result.`
        : "These results cannot be narrowed by running the tool again, so place the one that answers the question as it is.";
      // A last answer that only says what it is about to do ("I'll check ...") answers nothing: ask once more for the answer.
      const announceOnly = /^(I['’]ll|I will|I['’]m (looking|checking|going|searching|getting)|I am (looking|checking|going|searching|getting)|Let me|First,? I|Now I)\b/i.test(out.text.trim()) && !/\[\[\s*result/i.test(out.text) && out.text.length < 400
        || endsByAnnouncing(out.text) && !/\[\[\s*result/i.test(out.text);
      // Announced while lookups are still possible: have it do the lookup instead of handing the leader the announcement
      // (held-out H14, 2026-12-17: "I need to look up the unit's records ... Let me check what's available.").
      if (!final && announceOnly && !nudged.has("announce")) {
        nudge("announce", `you said what you would look up but did not look it up, and the leader would see that as your answer. Call the tool now, or answer from the results you have${available}, or say plainly what you could not find and where you looked.`); continue;
      }
      if (final &&!nudged.has("finish") && announceOnly) {
        nudge("finish", `no more lookups are possible. Answer the question now: place the result that answers it with [[result n]]${available}, or say plainly that you could not answer it and why.`); continue;
      }
      // Still only an announcement after that: show the leader the result of the lookup the model itself made (the one
      // it kept repeating, else its latest), unchanged and labelled, rather than an empty answer (core run 2026-12-12:
      // Court of Honor and counselor-approved ended "I'll check ..." / "I'm looking ..." with the right result in hand).
      if (final && nudged.has("finish") && announceOnly && ids.length) {
        const r = lastRepeated && results.has(lastRepeated) ? lastRepeated : Math.max(...ids);
        const reply = `${out.text}\n\n(ScouterBot: the answer was not finished, so here is the result of the lookup it made, unchanged. Check that it answers your question.)\n\n[[result ${r}]]`;
        return { status: 200, body: { reply, sources: [], added, drafts, remainingToday: rl.remaining } };
      }
      // Nothing to show either: say so, rather than pass off "Let me check ..." as an answer.
      if (announceOnly && (final ? nudged.has("finish") : nudged.has("announce")) && !ids.length)
        return { status: 200, body: { reply: "I could not answer this. I looked, but did not reach an answer I can show you from the records or the official guides. That is a limit on my side; it says nothing about your Scouts or what Scoutbook holds.", sources: [], added, drafts, remainingToday: rl.remaining } };
      const spare = n < MAX_CALLS - 2;
      const tools = q.filter((m) => m.role === "tool");
      out.text = withResultPlaced(out.text, q, b.pickRows === true) || out.text;
      const placed = marksIn(out.text).map((m) => m.id);
      const some = b.pickRows === true ? " To show only some Scouts of a result, name them: [[result n: S3, S6]]." : "";
      // Asking the leader before looking: the records hold the unit's data, the guides hold policy.
      if (spare && !tools.length && !nudged.has("ask") && /\?\s*$/.test(out.text.trim()) && out.text.length < 900) {
        nudge("ask", "you are asking the leader before looking anything up. The session records hold every Scout and their advancement, and the official sources hold policy: use the tools first. Ask the leader only about something no tool can tell you."); continue;
      }
      // Answering without looking anything up: policy must come from the official sources, unit facts from the records.
      if (spare && !tools.length && !nudged.has("look") && !nudged.has("ask") && out.text.length > 300) {
        nudge("look", "that answer was written without looking anything up. Policy and requirements come from the official sources (search_official_guides, get_official_requirements, cited), and facts about the unit from the unit tools. Look first, then answer. If this question truly needs no lookup, give the same answer again."); continue;
      }
      // Sent back to look, and answered again from general knowledge: the Worker searches the official guides with the
      // leader's own question and asks once more, so policy comes from the sources (core run 2026-12-11, texting).
      if (spare && !tools.length && nudged.has("look") && !nudged.has("searched") && out.text.length > 300 && firstUser) {
        const id = `auto_search_${n}`;
        const query = String(firstUser.content).slice(0, 300);
        push({ role: "assistant", content: "", tool_calls: [{ id, type: "function", function: { name: "search_official_guides", arguments: JSON.stringify({ query }) } }] });
        let content = "No matching passages in the indexed official guides.";
        try {
          const blocks = sourceBlocks((await retrieveChunks(deps, query)).slice(0, 4), sources.reduce((a, x) => Math.max(a, x.id), 0) + 1);
          blocks.forEach(({ c: ch }) => sources.push({ id: ch.id, title: ch.title, section: ch.section, url: ch.url }));
          if (blocks.length) content = blocks.map((x) => x.block).join("\n\n");
        } catch { content = "Search is temporarily unavailable."; }
        push({ role: "tool", tool_call_id: id, name: "search_official_guides", content });
        nudge("searched", "ScouterBot searched the official guides with the leader's question (results above). Answer from them and cite with [n]; if they do not cover it, say so plainly and label anything else as general knowledge.");
        continue;
      }
      const stray = ungroundedScouts(out.text, q);
      if (spare && stray.length && !nudged.has("scouts")) {
        nudge("scouts", `these Scout codes are not in any result for this question: ${stray.slice(0, 8).join(", ")}. Every fact about a Scout must come from a tool result; look it up or leave it out.`); continue;
      }
      if (spare && /\bS\d{1,3}\b/.test(out.text) && results.size && !placed.length && !nudged.has("place")) {
        nudge("place", `show the leader the rows from the records with [[result n]] (available: ${[...results].join(", ")}); do not retype rows. Place a result only if its rows are the answer.${some} ${narrower}`); continue;
      }
      // A table the model typed itself, with Scout codes in it: the leader's tables come from the records only.
      const typed = typedScoutRows(out.text);
      if (spare && typed.length && results.size && !nudged.has("typed") && !typedIsCopy(out.text, q)) {
        nudge("typed", `your reply has a table you typed yourself with Scout rows (${typed.slice(0, 3).map((r) => `"${r.slice(0, 60)}"`).join("; ")}). Tables of Scouts are drawn from the records: take your table out and place [[result n]] instead (available: ${[...results].join(", ")}).${some}${narrowable ? ` If no result holds exactly the answer, call the tool again with the settings that keep only the answer (${its}).` : ""}`); continue;
      }
      const missing = placed.filter((p) => !results.has(p));
      if (spare && missing.length && !nudged.has("missing")) { nudge("missing", `there is no result ${missing.join(", ")} for this question; use one of: ${[...results].join(", ") || "none (look it up first)"}.`); continue; }
      const ranks = wrongRankClaims(out.text, q);
      if (spare && ranks.length && !nudged.has("ranks")) { nudge("ranks", `rank stated wrongly: ${ranks.slice(0, 5).join("; ")}. A Scout's rank is current_rank; the rank he is working on is not his rank.`); continue; }
      const numbers = ungroundedNumbers(out.text.replace(MARK, " "), q);
      if (spare && numbers.length && !nudged.has("numbers")) { nudge("numbers", `these numbers are not in any result for this question: ${numbers.slice(0, 8).join(", ")}. Take counts from the results (each result says how many rows it has), do not calculate them.`); continue; }
      // An independent check before the leader sees it: a fresh call that never saw how the answer was made compares the
      // question with the placed tables and the words, by explicit criteria (2026-12-14; Anthropic's context-engineering
      // article, the Verifier pattern). Asked once; a "fix" goes back to the model with the problem named.
      // Once per question, not per request: `nudged` is empty again after every round trip to the browser, so look in the
      // conversation itself (core run 2026-12-15: it fired up to 3 times on one question). Its own note is in there.
      const reviewed = q.some((m) => m.role === "user" && String(m.content).startsWith("(ScouterBot check: an independent check of your answer"));
      if (cfg.answerReview && spare && placed.length && !reviewed && firstUser) {
        const tables = q.filter((m) => m.role === "tool" && placed.some((p) => new RegExp(`^RESULT ${p}:`, "m").test(String(m.content)))).map((m) => String(m.content).slice(0, 6000));
        const problem = tables.length ? await reviewAnswer(deps, firstUser.content, tables.join("\n\n"), out.text) : null;
        if (problem) { nudge("review", `an independent check of your answer found a problem: ${problem} Fix it (call a tool with settings that keep only the answer, or place a different result). If the check is wrong, give the same answer again.`); continue; }
      }
      // A drawn table is in the reply: a table the model typed beside it goes (one nudge did not always stop it).
      if (placed.some((p) => results.has(p))) out.text = withoutTypedTables(out.text);
      const { text } = sanitizeCitations(out.text.replace(/\[\s*source\s+(\d{1,2})\s*\]/gi, "[$1]"), sources.map((x) => x.id));
      const cited = new Set([...text.matchAll(/(?<!\[)\[(\d{1,2})\](?!\])/g)].map((x) => Number(x[1])));
      return { status: 200, body: { reply: text, sources: sources.filter((x) => cited.has(x.id)), added, drafts, remainingToday: rl.remaining } };
    }
    push({ role: "assistant", content: out.text, tool_calls: out.calls });
    const browser = [];
    for (const c of out.calls) {
      if (done.has(keyOf(c))) {
        repeats++;
        const r = resultOfCall(done.get(keyOf(c)));
        if (r) lastRepeated = r;
        const content = r
          ? `You already ran exactly this: it is RESULT ${r} above. If its rows answer the question, show them with [[result ${r}]]; otherwise change the parameters, or answer.`
          : "You already ran exactly this; its result is above. Use it, change the parameters, or answer.";
        push({ role: "tool", tool_call_id: c.id, name: c.function.name, content });
        continue;
      }
      done.set(keyOf(c), c.id);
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
          // Not on later searches for the same question: they look for something else.
          const searchedBefore = q.some((m) => m.role === "tool" && m.name === "search_official_guides");
          const leaderWords = !searchedBefore && q[0] && q[0].role === "user" ? q[0].content : "";
          const blocks = sourceBlocks(await searchGuides(deps, query, leaderWords), sources.reduce((a, x) => Math.max(a, x.id), 0) + 1);
          blocks.forEach(({ c: ch }) => sources.push({ id: ch.id, title: ch.title, section: ch.section, url: ch.url }));
          content = blocks.length ? blocks.map((x) => x.block).join("\n\n") : "No matching passages in the indexed official guides.";
        } catch { content = "Search is temporarily unavailable."; }
      }
      push({ role: "tool", tool_call_id: c.id, name: c.function.name, content });
    }
    if (browser.length) return { status: 200, body: { toolCalls: browser.map((c) => ({ id: c.id, name: c.function.name, arguments: c.function.arguments })), added, drafts, sources, remainingToday: rl.remaining } };
  }
  return { status: 502, body: { error: { code: "upstream", message: "ScouterBot could not finish that question. Please try asking it more simply." } } };
}
