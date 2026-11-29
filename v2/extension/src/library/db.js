// D37: the session library. Scoutbook Plus reports the agent asked for are loaded into an in-memory SQLite database
// (sql.js) on the leader's computer, queried by the agent with read-only SQL, and destroyed when the session ends.
// Tables hold Scout CODES only (S1, S2...); names stay in the code->name map, which never leaves the browser.
// Pure module: the SQL.js constructor is passed in, so the same code runs in the extension and in Node tests.
import { parseCsv } from '../advancement/csv.js';
import { buildModel, SB_RANKS, normReq, FINAL_STEP } from '../advancement/model.js';
import { RANK_REQS } from '../advancement/rank-reqs.js';
import { AWARD_PROGRAMS } from './award-programs.js';

const CUB_RANKS = ['Lion Rank', 'Tiger Rank', 'Bobcat Rank', 'Wolf Rank', 'Bear Rank', 'Webelos Rank', 'Arrow of Light Rank'];
const CUB_WORDS = /\bcub scout|webelos|arrow of light|bobcat|whittling chip|\blion\b|\btiger\b|\((?:wolf|bear|lion|tiger)\)|- (?:wolf|bear|lion|tiger|webelos)\b|grades [1-5]-[1-5]|supernova|\bnova\b/i;
const SB_WORDS = /\(scouts bsa\)|eagle palm|totin'? chip|firem'?n chit|grades 6-8/i;
const isoOf = (mdy) => { const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})/.exec(String(mdy || '').trim()); return m ? `${m[3]}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}` : null; };
const yes = (v) => (/^true$/i.test(String(v || '').trim()) ? 1 : 0);

/** One export row -> { category, item, is_requirement, program } */
export function classify(type, adv) {
  const t = String(type || '').trim(), a = String(adv || '').trim();
  let category, item, req = 0, m;
  if (t === 'Rank') { category = 'rank'; item = a.replace(/ Scout Rank$/, '').replace(/ Rank$/, ''); }
  else if (t === 'Merit Badges') { category = 'merit_badge'; item = a.replace(/\s+MB$/, ''); }
  else if (t === 'Awards') { category = 'award'; item = a; }
  else if ((m = /^(.+) Merit Badge Requirements$/.exec(t))) { category = 'merit_badge'; item = m[1]; req = 1; }
  else if ((m = /^(.+) Rank Requirements$/.exec(t))) { category = 'rank'; item = m[1].replace(/ Scout$/, ''); req = 1; }
  else if ((m = /^(.+) Award Requirements$/.exec(t))) { category = 'award'; item = m[1]; req = 1; }
  else if ((m = /^(.+) Requirements$/.exec(t))) { category = 'other'; item = m[1]; req = 1; }
  else { category = 'other'; item = a || t; }
  let program;
  if (category === 'merit_badge') program = 'Scouts BSA';
  else if (category === 'rank') program = CUB_RANKS.some((r) => r.startsWith(item + ' ')) || CUB_RANKS.includes(`${item} Rank`) ? 'Cub Scouts' : 'Scouts BSA';
  else {
    const p = AWARD_PROGRAMS[item.toLowerCase()] || AWARD_PROGRAMS[`${item} award`.toLowerCase()];
    program = CUB_WORDS.test(item) || p === 'Cub Scouting' ? 'Cub Scouts' : SB_WORDS.test(item) || p === 'Scouts BSA' ? 'Scouts BSA' : p ? (p === 'All' ? 'Any program' : p) : 'Unknown';
  }
  return { category, item, is_requirement: req, program };
}

/** Describes the tables to the agent (the Worker sends this with the query tool; a test keeps the copies identical). */
export const SCHEMA = `TABLES (SQLite). Scouts are codes like 'S12'. Rows exist only for what has been recorded in Scoutbook.
scouts(scout TEXT, current_rank TEXT -- highest Scouts BSA rank held, or NULL, current_rank_order INT -- 0 Scout .. 6 Eagle, -1 none)
earned(scout TEXT, program TEXT -- 'Scouts BSA' | 'Cub Scouts' | 'Any program' | other, category TEXT -- 'rank' | 'merit_badge' | 'award' | 'other',
  item TEXT -- e.g. 'First Class', 'First Aid', 'Totin'' Chip', version TEXT, date_completed TEXT -- 'YYYY-MM-DD',
  status TEXT -- 'completed' (awaiting approval) | 'to present' (approved, not yet presented: what to buy and present at a Court of Honor) | 'presented',
  awarded_date TEXT)   -- one row per rank, merit badge or award a Scout has completed
requirements(scout TEXT, program TEXT, category TEXT, item TEXT, requirement TEXT -- number like '5a' or the requirement text, version TEXT, date_completed TEXT,
  status TEXT -- 'approved' | 'completed')   -- one row per requirement a Scout has recorded; the item itself may or may not be in earned
rank_progress(scout TEXT, rank TEXT -- a Scouts BSA rank ABOVE the Scout's current rank, rank_order INT -- 0 Scout .. 6 Eagle (next rank = current_rank_order + 1),
  version TEXT -- current official requirements version, requirement TEXT -- official number like '5a', description TEXT -- short official name,
  final_step INT -- 1 for the Scoutmaster conference and the board of review, status TEXT -- 'approved' | 'completed' | 'not recorded')
  -- every official requirement of every rank a Scout does not hold yet, with that Scout's status on it (ranks already held have no rows)
WHAT THE STATUSES MEAN (Scoutbook's own terms): 'completed' = marked complete and WAITING FOR APPROVAL by someone authorized to approve; it does not count toward a rank yet. 'approved' = verified; only approved counts as done for readiness. 'not recorded' = nothing entered. So "completed requirements waiting to be approved" = status 'completed'; "ready for a Scoutmaster conference" needs every other requirement 'approved'.
Link tables by scout: e.g. what Scouts who are currently Life have earned = earned e JOIN scouts s ON s.scout = e.scout WHERE s.current_rank = 'Life'.`;

/** Advancements Export CSV -> rows for the scouts, earned and requirements tables, plus the code maps. */
export function advancementTables(csvText) {
  const model = buildModel(csvText); // validates the format, sorts Scouts, finds their rank
  const codeOf = new Map(), nameOf = new Map(), codeById = new Map();
  model.scouts.forEach((s, i) => { const c = `S${i + 1}`; codeOf.set(s, c); nameOf.set(c, s.name); codeById.set(s.id, c); });
  const rows = parseCsv(csvText);
  const h = rows[0].map((x) => x.trim());
  const col = (n) => h.indexOf(n);
  const [ci, ct, ca, cv, cd, cap, caw, cad] = ['BSA Member ID', 'Advancement Type', 'Advancement', 'Version', 'Date Completed', 'Approved', 'Awarded', 'Awarded Date'].map(col);
  const earned = [], reqs = [];
  for (const r of rows.slice(1)) {
    if (r.length < h.length) continue;
    const code = codeById.get(String(r[ci] || '').trim());
    if (!code) continue;
    const c = classify(r[ct], r[ca]);
    const ap = yes(r[cap]), aw = caw >= 0 ? yes(r[caw]) : 0;
    const version = String(r[cv] || '').trim() || null, date = isoOf(r[cd]);
    if (c.is_requirement) reqs.push([code, c.program, c.category, c.item, normReq(r[ca]), version, date, ap ? 'approved' : 'completed']);
    else earned.push([code, c.program, c.category, c.item, version, date, !ap ? 'completed' : aw ? 'presented' : 'to present', cad >= 0 ? isoOf(r[cad]) : null]);
  }
  const scouts = model.scouts.map((s) => [codeOf.get(s), s.rankIndex >= 0 ? SB_RANKS[s.rankIndex].label : null, s.rankIndex]);
  // Official requirements of every rank above each Scout's current rank, with the Scout's status on each (exact
  // match on the requirement number, as Scoutbook records them).
  const progress = [];
  for (const s of model.scouts) {
    for (let idx = s.rankIndex + 1; idx < SB_RANKS.length; idx++) {
      const R = SB_RANKS[idx];
      const def = RANK_REQS[R.reqType];
      if (!def) continue;
      const rec = new Map(s.items.filter((i) => i.type === R.reqType).map((i) => [i.req, i]));
      for (const q of def.reqs) {
        const it = rec.get(q.n);
        progress.push([codeOf.get(s), R.label, idx, def.version, q.n, q.short, FINAL_STEP.test(q.short) ? 1 : 0, !it ? 'not recorded' : it.approved ? 'approved' : 'completed']);
      }
    }
  }
  return { scouts, earned, reqs, progress, codeOf, nameOf, model };
}

const READ_ONLY = /^\s*(?:with|select)\b/i;
const FORBIDDEN = /\b(?:insert|update|delete|drop|alter|create|attach|detach|pragma|vacuum|replace|reindex|load_extension)\b/i;
export const MAX_ROWS = 200;

/** A session library over one SQL.js instance. */
export function createLibrary(SQL) {
  const db = new SQL.Database();
  db.run(`CREATE TABLE scouts (scout TEXT PRIMARY KEY, current_rank TEXT, current_rank_order INT);
          CREATE TABLE earned (scout TEXT, program TEXT, category TEXT, item TEXT, version TEXT, date_completed TEXT, status TEXT, awarded_date TEXT);
          CREATE TABLE requirements (scout TEXT, program TEXT, category TEXT, item TEXT, requirement TEXT, version TEXT, date_completed TEXT, status TEXT);
          CREATE TABLE rank_progress (scout TEXT, rank TEXT, rank_order INT, version TEXT, requirement TEXT, description TEXT, final_step INT, status TEXT);`);
  const loaded = new Map(); // report -> { at: Date, rows }
  const insert = (table, rows, n) => {
    const st = db.prepare(`INSERT INTO ${table} VALUES (${Array(n).fill('?').join(',')})`);
    db.run('BEGIN'); for (const r of rows) st.run(r); db.run('COMMIT'); st.free();
  };
  return {
    loaded,
    loadAdvancements(csvText, pulledAt = new Date()) {
      const t = advancementTables(csvText);
      db.run('DELETE FROM scouts; DELETE FROM earned; DELETE FROM requirements; DELETE FROM rank_progress;');
      insert('scouts', t.scouts, 3); insert('earned', t.earned, 8); insert('requirements', t.reqs, 8); insert('rank_progress', t.progress, 8);
      loaded.set('advancements', { at: pulledAt, rows: t.earned.length + t.reqs.length });
      return t;
    },
    /** Read-only query -> text table for the agent (codes only). */
    query(sql) {
      const q = String(sql || '').trim().replace(/;\s*$/, '');
      if (!q) return 'Give a SQL SELECT query.';
      // Checks run on the query with quoted text removed, so '; ' separators or LIKE '%Create%' are fine.
      const bare = q.replace(/'(?:[^']|'')*'/g, "''").replace(/"(?:[^"]|"")*"/g, '""');
      if (!READ_ONLY.test(bare) || FORBIDDEN.test(bare) || bare.includes(';')) return 'Only one read-only SELECT (or WITH ... SELECT) query is allowed.';
      let res;
      try { res = db.exec(q); } catch (e) { return `SQL error: ${String(e.message || e).slice(0, 200)}. Check the table and column names in the schema and try again.`; }
      const recheck = '\n(An empty or zero result often means the query is wrong: re-check the joins and filters before concluding there is nothing.)';
      if (!res.length) return '0 rows.' + recheck;
      if (res[0].values.length === 1 && res[0].values[0].length === 1 && res[0].values[0][0] === 0) return `1 row(s)\n${res[0].columns[0]}\n0${recheck}`;
      const { columns, values } = res[0];
      const shown = values.slice(0, MAX_ROWS);
      const lines = [columns.join('\t'), ...shown.map((r) => r.map((v) => (v === null ? '' : String(v))).join('\t'))];
      let out = lines.join('\n');
      if (out.length > 12000) out = out.slice(0, 12000) + '\n(cut short: narrow the query or aggregate)';
      if (values.length > MAX_ROWS) out += `\n(${values.length - MAX_ROWS} more rows not shown: aggregate or add LIMIT)`;
      if (values.length > 25) out += '\n(Many rows: for any count, total or ranking, run a COUNT / GROUP BY query instead of counting these rows yourself.)';
      return `${values.length} row(s)\n${out}`;
    },
    close() { try { db.close(); } catch { /* already closed */ } loaded.clear(); },
  };
}
