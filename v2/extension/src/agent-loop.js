// The agent's conversation loop, shared by the side panel and the eval runner (eval/run-unit.mjs), so the eval
// measures exactly what leaders use. The Worker is stateless: each round posts the anonymized conversation, gets back
// the messages it added, and either a reply or tool calls that run here (on the leader's computer).
// No DOM, no chrome.* here: the caller supplies post() (the network call), runTool() (the browser tools) and,
// optionally, beforeRound() (size checks that may ask the leader) and onRound() (progress display).
import { checkedLookup } from './library/db.js';
import { runUnitTool, placeResults, findItem, EAGLE_NOTE } from './agent/tools.js';

/** Agent v3: runs the purpose-built tools for one question and keeps every result whole, numbered, for the leader's
 *  tables. run() returns the text for the model, or null for tools it does not handle (e.g. read_current_page). */
const TOOL_HINT = 'advancement_status (any item, several items or a whole category, by status: earned, completed = waiting for approval, counselor approved, started, not started), requirement_status (requirements of one item, or of ranks), rank_progress (next rank, steps left, next step), counts, court_of_honor, troop_roster.';

/** Item names a raw query looks for (item = / LIKE / IN) that nothing in the records has. Two queries about such an item
 *  always "agree" that every Scout lacks it, which is not a fact (held-out H14, 2026-12-17: an award the export does not
 *  carry was reported as missing for the whole troop). */
export function unknownItems(lib, ...sqls) {
  const missing = new Set();
  const known = (op, name) => lib.select(`SELECT 1 FROM (SELECT item FROM item_progress UNION SELECT item FROM earned UNION SELECT export_item FROM earned UNION SELECT item FROM requirements UNION SELECT export_item FROM requirements) WHERE item ${op} ? LIMIT 1`, [name]).rows.length > 0;
  const check = (op, literal) => { const name = literal.replace(/''/g, "'"); if (!known(op, name)) missing.add(name.replace(/^%+|%+$/g, '')); };
  for (const sql of sqls) {
    for (const m of String(sql).matchAll(/\b(?:export_)?item\s*\)?\s*(=|LIKE)\s*(?:LOWER\s*\(\s*)?'((?:[^']|'')*)'/gi)) check(/LOWER\s*\(/i.test(m[0]) || /\)\s*(=|LIKE)/i.test(m[0]) ? 'LIKE' : m[1].toUpperCase(), m[2]);
    for (const m of String(sql).matchAll(/\b(?:export_)?item\s+IN\s*\(\s*('(?:[^']|'')*'(?:\s*,\s*'(?:[^']|'')*')*)\s*\)/gi))
      for (const x of m[1].matchAll(/'((?:[^']|'')*)'/g)) check('=', x[1]);
  }
  return [...missing];
}

// A raw query that asks for the Eagle rank (item or rank = / LIKE / IN 'Eagle...'); "current_rank" is only who holds it.
const asksEagle = (a) => /\bboard\b/i.test(`${(a && (a.sql_a || a.sql)) || ''} ${(a && a.sql_b) || ''}`) || /\b(?:item|rank)\s*\)?\s*(?:(?:=|LIKE)\s*(?:LOWER\s*\(\s*)?|IN\s*\(\s*(?:'[^']*'\s*,\s*)*)'%?eagle(?: scout)?%?'/i.test(`${(a && (a.sql_a || a.sql)) || ''} ; ${(a && a.sql_b) || ''}`);

export function unitTools3(lib) {
  const results = new Map();
  let n = 0;
  return {
    results,
    run(name, args) {
      const text = this.lookup(name, args);
      return name === 'query_unit_data' && text && asksEagle(args) ? `${text}\n(${EAGLE_NOTE})` : text;
    },
    lookup(name, args) {
      if (name === 'query_unit_data') {
        // The last-resort raw query (D40 self-check, as in v2): two queries built different ways, compared by code.
        // Only an agreed result becomes a table the leader sees; one query alone is looking around, not a fact.
        const a = args || {};
        const sqlA = String(a.sql_a || a.sql || '');
        // Names the records spell differently, before anything else: "Eagle Scout" (the records say "Eagle") gave a plain
        // "0 rows", and the AI told the leader that nobody holds Eagle (live 2026-12-23).
        const unknown = unknownItems(lib, sqlA, a.sql_b || '');
        const meant = unknown.map((x) => [x, findItem(lib, x).matches.map(([, i]) => i)]).filter(([, m]) => m.length);
        if (meant.length) return `Not run: the records call ${meant.map(([x, m]) => `"${x}" ${m.map((i) => `"${i}"`).join(' or ')}`).join('; ')}. Use that name, or advancement_status, which matches any spelling.`;
        if (!a.sql_b) return `${lib.query(sqlA)}\n(Looked around only: nothing here can be placed for the leader. For a fact, call query_unit_data with sql_a and sql_b, two queries built different ways; the computer compares them. Most questions have a unit tool that gives a table you can place: ${TOOL_HINT})`;
        // The same query twice checks nothing (H11, 2026-12-08).
        const same = (x) => String(x).toLowerCase().replace(/\s+/g, ' ').replace(/;\s*$/, '').trim();
        // Held-out H8, 2026-12-12: the same query twice, three times over, then a result that did not exist was placed.
        if (same(sqlA) === same(a.sql_b)) return `${lib.query(sqlA)}\n(Looked around only: sql_b is the same query as sql_a, so nothing was checked and nothing can be placed. A check needs a second query built a different way, for example from another table or with NOT EXISTS instead of NOT IN. Most questions have a unit tool that gives a table you can place: ${TOOL_HINT})`;
        if (unknown.length) return `Not run: nothing in the records is named ${unknown.map((x) => `"${x}"`).join(' or ')}, so a query cannot show who has it or lacks it. If the name may be spelled differently, advancement_status matches any spelling. If the records do not have it, tell the leader plainly that Scoutbook's advancement export does not include it; do not report Scouts as missing it.`;
        const checked = checkedLookup(lib, { sql_a: sqlA, sql_b: a.sql_b });
        if (!/^CHECK: AGREE/.test(checked)) return `${checked}\n(No result to place: the two queries disagree. Read both, decide which reading of the question is right, and try again, or use a unit tool.)`;
        const lines = lib.query(sqlA, { maxRows: 100000, maxChars: 10_000_000 }).split('\n').filter((l) => !/^\(/.test(l));
        if (!/row\(s\)$/.test(lines[0] || '')) return checked;
        const num = ++n;
        results.set(num, { title: 'Worked out from the raw records', columns: lines[1].split('\t'), rows: lines.slice(2).map((l) => l.split('\t')), note: '(worked out from the raw records with two free-form queries that agreed)' });
        return `RESULT ${num}: worked out from the raw records (checked two ways)\n${checked}\nTo show the leader this table, put [[result ${num}]] in your reply.`;
      }
      const out = runUnitTool(lib, name, args, n + 1);
      if (!out) return null;
      if (!out.result) return out.text; // refused before running: no result number, nothing to place
      n = out.n;
      results.set(out.n, out.result);
      return out.text;
    },
    /** The reply with every [[result n]] replaced by its table (codes; the side panel restores names on screen). */
    place(reply) { return placeResults(reply, results); },
  };
}

export const AGENT_ROUNDS = 8;

/** Run one question. Returns { reply, messages, sources, trace, neurons, rounds } or { exhausted: true, ... } when the
 *  rounds ran out, or { stopped, ... } when beforeRound stopped it. Network errors from post() are thrown. */
export async function runAgentLoop({ post, messages, sources = [], runTool, beforeRound, onRound, rounds = AGENT_ROUNDS }) {
  const trace = []; // one entry per round: what the Worker added, and what each tool returned (for saved trajectories)
  let neurons = 0, metered = true;
  for (let round = 0; round < rounds; round++) {
    if (beforeRound) {
      const r = await beforeRound(messages, round);
      if (r && r.stop) return { stopped: r.stop, messages, sources, trace, neurons: metered ? neurons : null, rounds: round };
      if (r && r.messages) messages = r.messages;
    }
    const res = await post({ messages, sources });
    if (Number.isFinite(res.neurons)) neurons += res.neurons; else metered = false;
    const added = Array.isArray(res.added) ? res.added : [];
    messages = [...messages, ...added];
    sources = Array.isArray(res.sources) ? res.sources : sources;
    const step = { round, added, neurons: Number.isFinite(res.neurons) ? res.neurons : null, results: [], ...(Array.isArray(res.drafts) && res.drafts.length ? { drafts: res.drafts } : {}) };
    trace.push(step);
    if (onRound) onRound(res, step);
    if (!res.toolCalls) return { reply: String(res.reply || ''), messages, sources, trace, neurons: metered ? neurons : null, rounds: round + 1 };
    for (const call of res.toolCalls) {
      let args = {};
      try { args = JSON.parse(call.arguments || '{}'); } catch { /* the tool sees empty arguments and says so */ }
      const content = await runTool(call, args);
      step.results.push({ name: call.name, args, content });
      messages = [...messages, { role: 'tool', tool_call_id: call.id, name: call.name, content }];
    }
  }
  return { exhausted: true, reply: null, messages, sources, trace, neurons: metered ? neurons : null, rounds };
}

/** The two session-library tools, identical in the side panel and the eval. Returns null for other tools. */
export function unitLibraryTool(lib, name, args) {
  if (name === 'query_unit_data_checked') return checkedLookup(lib, args); // D40: two queries compared by code
  if (name === 'query_unit_data') return lib.query(String((args && args.sql) || ''));
  return null;
}

/** One line per thing the agent tried this round, for the "here is what I tried" message. show() restores names. */
export function describeRound(added, show = (s) => s) {
  const out = [];
  for (const m of added) {
    if (m.role === 'assistant' && m.tool_calls) for (const c of m.tool_calls) {
      let a = {};
      try { a = JSON.parse(c.function.arguments || '{}'); } catch { /* ignore */ }
      out.push(c.function.name === 'query_unit_data_checked' ? `Checked your records, reading the question as: ${show(String(a.interpretation || '').slice(0, 200))}`
        : c.function.name === 'search_official_guides' ? `Searched the official guides for "${String(a.query || '').slice(0, 80)}"`
        : c.function.name === 'get_official_requirements' ? `Looked up the official requirements of ${String(a.item || '').slice(0, 60)}` : `Used ${c.function.name}`);
    }
    if (m.role === 'user' && /^\(ScouterBot check:/.test(m.content)) out.push(`ScouterBot sent an answer back: ${m.content.replace(/^\(ScouterBot check:\s*/, '').slice(0, 120)}…`);
  }
  return out;
}
