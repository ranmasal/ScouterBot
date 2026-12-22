// D37: the session library. Scoutbook Plus reports the agent asked for are loaded into an in-memory SQLite database
// (sql.js) on the leader's computer, queried by the agent with read-only SQL, and destroyed when the session ends.
// Tables hold Scout CODES only (S1, S2...); names stay in the code->name map, which never leaves the browser.
// Pure module: the SQL.js constructor is passed in, so the same code runs in the extension and in Node tests.
import { parseCsv } from '../advancement/csv.js';
import { buildModel, SB_RANKS, normReq, FINAL_STEP } from '../advancement/model.js';
import { RANK_REQS } from '../advancement/rank-reqs.js';
import { AWARD_PROGRAMS } from './award-programs.js';
import { MERIT_BADGES, AWARDS } from './catalog.js';
import { ITEM_REQS } from './item-reqs.js';
import { parseMembers, parseActivities, parseInProgress } from './reports.js';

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
export const SCHEMA = `TABLES (SQLite). Scouts are codes like 'S12'. Built from the Scoutbook Plus Advancements Export.
scouts(scout TEXT, current_rank TEXT -- highest Scouts BSA rank held, or NULL, current_rank_order INT -- 0 Scout .. 6 Eagle, -1 none)
item_progress(scout TEXT, category TEXT -- 'rank' | 'merit_badge' | 'award', item TEXT, program TEXT -- 'Scouts BSA' | 'Cub Scouts' | 'Any program' | other,
  eagle_required INT -- 1 for Eagle-required merit badges, mb_category TEXT -- merit badge subject area,
  status TEXT -- what Scoutbook shows: 'approved' | 'counselor approved' | 'completed' | 'started' | 'not started',
  requirements_approved INT, requirements_completed INT -- counts of that Scout's requirement rows for the item, last_activity TEXT -- latest date recorded)
  -- one row per Scout for EVERY current merit badge, Scouts BSA youth award and Scouts BSA rank (most are 'not started'), plus anything else in the Scout's records
earned(scout TEXT, program TEXT, category TEXT -- 'rank' | 'merit_badge' | 'award' | 'other', item TEXT -- the same name item_progress uses, e.g. 'First Class', 'First Aid', 'Totin'' Chip' (all versions of one award share one name), version TEXT,
  date_completed TEXT -- 'YYYY-MM-DD', status TEXT -- 'completed' | 'counselor approved' | 'to present' (approved, not yet presented: what to buy and present at a Court of Honor) | 'presented',
  counselor_approved_date TEXT, leader_approved_date TEXT, awarded_date TEXT, export_item TEXT -- the name exactly as the Scoutbook export wrote it, e.g. 'Totin'' Chip (2024)')   -- one row per rank, merit badge or award a Scout has completed
requirements(scout TEXT, program TEXT, category TEXT, item TEXT -- same names as item_progress, requirement TEXT -- number like '5a' or the requirement text, version TEXT, date_completed TEXT,
  status TEXT -- 'approved' | 'completed', counselor_approved_date TEXT, leader_approved_date TEXT, export_item TEXT -- the name as the export wrote it)   -- one row per requirement a Scout has recorded
rank_progress(scout TEXT, rank TEXT -- a Scouts BSA rank ABOVE the Scout's current rank, rank_order INT -- 0 Scout .. 6 Eagle (next rank = current_rank_order + 1),
  version TEXT -- current official requirements version, requirement TEXT -- official number like '5a', description TEXT -- short official name,
  final_step INT -- 1 for the Scoutmaster conference and the board of review, status TEXT -- 'approved' | 'completed' | 'not recorded')
  -- every official requirement of every rank a Scout does not hold yet, with that Scout's status on it (ranks already held have no rows)
rank_readiness(scout TEXT, current_rank TEXT, rank TEXT, rank_order INT, is_next_rank INT -- 1 for the rank right after current_rank,
  requirements INT, approved INT, completed INT, not_recorded INT, open_before_final INT -- requirements other than the conference and board that are NOT approved,
  conference TEXT, board TEXT -- status of the Scoutmaster conference and the board of review: 'approved' | 'completed' | 'not recorded' (board is NULL for Scout rank, which has none),
  next_step TEXT -- what the Scout is waiting on for this rank: 'requirements' (some other requirement not approved yet) | 'scoutmaster conference' | 'board of review' | 'eagle application to council' | 'rank approval',
  pct_approved INT -- approved / requirements, as a whole percent, pct_approved_or_completed INT -- (approved + completed) / requirements)
  -- one row per Scout per Scouts BSA rank not yet held (Scouts who hold Eagle have no rows). "Ready for / waiting for a Scoutmaster conference" = is_next_rank = 1 AND next_step = 'scoutmaster conference'. "Ready for a board of review" = next_step = 'board of review'.
  -- When leaders say a Scout has "all requirements approved" for readiness, they mean every requirement EXCEPT the Scoutmaster conference and board of review (those come last).
  -- "Their rank requirements" / "progress on their rank" means each Scout's NEXT rank (is_next_rank = 1) unless a rank is named. Use pct_ columns for percentages; never calculate them yourself.
WHAT THE STATUSES MEAN (Scoutbook's own terms): 'completed' = marked complete and WAITING FOR APPROVAL; it does not count yet. 'approved' = verified; only approved counts as done. 'started' = some requirements recorded but the item is not completed. 'not started' / 'not recorded' = nothing entered. So "completed requirements waiting to be approved" = status 'completed'.
APPROVAL RULES: Rank requirements (Scout through Eagle) count when a unit leader approves them. Merit badges need both the counselor's and a unit leader's approval; 'counselor approved' = the counselor signed off and a leader still has to approve. The export holds approval dates, not who approved.
EAGLE SCOUT: the Eagle board of review and the rank approval do not happen in Scoutbook. The unit submits the completed Eagle Scout Application to the council office; only after the council approves does Scoutbook show Eagle as approved/recorded (then it is awarded from "To Award" on the unit roster). An Eagle conference or board that shows 'completed' is normal while the council process is under way; do not call it an approval the unit leader can give.
requirement_progress(scout TEXT, category TEXT -- 'merit_badge' | 'award', item TEXT, version TEXT, requirement TEXT -- official number like '8', '1a', '10(a)',
  option_group TEXT, options_needed INT -- set when the requirement is one option of "Do N of the following" (group = parent number), description TEXT -- start of the official text,
  status TEXT -- 'approved' | 'completed' | 'not recorded')
  -- every official requirement of every merit badge and award a Scout has STARTED but not finished (status started / completed / counselor approved in item_progress), with that Scout's status on it.
  -- "Who still needs (to complete) requirement X of item Y" = rows with status 'not recorded' (nothing entered yet); "waiting to be approved" = 'completed'. Option requirements: a group is done when options_needed of its options are approved.
WHERE TO LOOK: status of a badge, award or rank per Scout (approved / started / not started, Eagle-required) -> item_progress. Readiness for a conference or board -> rank_readiness. Individual requirements of a rank -> rank_progress. Individual requirements of a merit badge or award in progress -> requirement_progress. Requirement rows as recorded (any item) -> requirements.
Link tables by scout: e.g. what Scouts who are currently Life have earned = earned e JOIN scouts s ON s.scout = e.scout WHERE s.current_rank = 'Life'.`;

// Matches catalog names to export names: "Totin' Chip (2024)" ~ "Totin' Chip", "World Conservation Award v2016 (Scouts BSA)"
// ~ "World Conservation Award (Boy Scouts)". Parentheses that name a variant, such as "(Camping)", are kept.
export const itemKey = (s) => String(s || '').toLowerCase().replace(/[’']/g, '')
  .replace(/\((?:scouts bsa|boy scouts|bsa|\d{4}|youth|current)\)/g, ' ').replace(/\bv\d{4}\b/g, ' ').replace(/\s+mb$/, '').replace(/\baward\b/g, ' ')
  .replace(/[^a-z0-9#()]+/g, ' ').trim();

/** Advancements Export CSV -> rows for every table, plus the code maps. */
export function advancementTables(csvText) {
  const model = buildModel(csvText); // validates the format, sorts Scouts, finds their rank
  const codeOf = new Map(), nameOf = new Map(), codeById = new Map();
  model.scouts.forEach((s, i) => { const c = `S${i + 1}`; codeOf.set(s, c); nameOf.set(c, s.name); codeById.set(s.id, c); });
  const rows = parseCsv(csvText);
  const h = rows[0].map((x) => x.trim());
  const col = (n) => h.indexOf(n);
  const [ci, ct, ca, cv, cd, cap, caw, cad, ccd, cld] = ['BSA Member ID', 'Advancement Type', 'Advancement', 'Version', 'Date Completed', 'Approved', 'Awarded', 'Awarded Date', 'Counselor Approved Date', 'Leader Approved Date'].map(col);
  const at = (r, i) => (i >= 0 ? isoOf(r[i]) : null);
  const earned = [], reqs = [];
  const perScout = new Map(); // code -> Map(itemKey -> {category, item, program, earned, approved, completed, last})
  const touch = (code, c) => {
    if (!perScout.has(code)) perScout.set(code, new Map());
    const m = perScout.get(code);
    const k = `${c.category}|${itemKey(c.item)}`;
    if (!m.has(k)) m.set(k, { category: c.category, item: c.item, program: c.program, earned: null, approved: 0, completed: 0, last: null });
    return m.get(k);
  };
  for (const r of rows.slice(1)) {
    if (r.length < h.length) continue;
    const code = codeById.get(String(r[ci] || '').trim());
    if (!code) continue;
    const c = classify(r[ct], r[ca]);
    const ap = yes(r[cap]), aw = caw >= 0 ? yes(r[caw]) : 0;
    const version = String(r[cv] || '').trim() || null, date = isoOf(r[cd]);
    const counselor = at(r, ccd), leader = at(r, cld);
    const p = c.category === 'other' ? null : touch(code, c);
    if (p && date && (!p.last || date > p.last)) p.last = date;
    if (c.is_requirement) {
      reqs.push([code, c.program, c.category, c.item, normReq(r[ca]), version, date, ap ? 'approved' : 'completed', counselor, leader]);
      if (p) p[ap ? 'approved' : 'completed']++;
    } else {
      const status = ap ? (aw ? 'presented' : 'to present') : counselor ? 'counselor approved' : 'completed';
      earned.push([code, c.program, c.category, c.item, version, date, status, counselor, leader, at(r, cad)]);
      if (p) { p.earned = status; p.item = c.item; }
    }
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
  // Item level, as Scoutbook shows it: every Scout x every current merit badge, Scouts BSA award and rank.
  const items = [];
  const mbInfo = new Map(MERIT_BADGES.map((b) => [itemKey(b.name), b]));
  // Export names that differ from the catalog ("Paul Bunyan (current)" vs "Paul Bunyan Woodsman") join the catalog row
  // when exactly one catalog name starts with the other.
  const catKeys = { rank: SB_RANKS.map((r) => itemKey(r.label)), merit_badge: MERIT_BADGES.map((b) => itemKey(b.name)), award: AWARDS.map((a) => itemKey(a)) };
  const resolve = (category, k) => {
    const keys = catKeys[category] || [];
    if (keys.includes(k)) return k;
    const near = keys.filter((c) => c.startsWith(k + ' ') || k.startsWith(c + ' '));
    return near.length === 1 ? near[0] : k;
  };
  for (const m of perScout.values()) {
    for (const [key, p] of [...m]) {
      const k2 = `${p.category}|${resolve(p.category, key.slice(p.category.length + 1))}`;
      if (k2 !== key && !m.has(k2)) { m.delete(key); m.set(k2, p); }
    }
  }
  // One name per item in every table: earned and requirements use the catalog name item_progress uses ("Totin' Chip"),
  // so versions Scoutbook names differently ("Totin' Chip" and "Totin' Chip (2024)") match one query. Scoutbook's own
  // text stays in export_item. (Eval 2026-12-07: two spellings made both self-check queries miss.)
  const catName = { rank: new Map(SB_RANKS.map((r) => [itemKey(r.label), r.label])), merit_badge: new Map(MERIT_BADGES.map((b) => [itemKey(b.name), b.name])), award: new Map(AWARDS.map((a) => [itemKey(a), a])) };
  const plainName = (category, item) => (catName[category] && catName[category].get(resolve(category, itemKey(item)))) || item;
  for (const e of earned) { e.push(e[3]); e[3] = plainName(e[2], e[3]); }
  for (const q of reqs) { q.push(q[3]); q[3] = plainName(q[2], q[3]); }
  const statusOf = (p) => (!p ? 'not started' : p.earned ? (p.earned === 'to present' || p.earned === 'presented' ? 'approved' : p.earned) : p.approved + p.completed ? 'started' : 'not started');
  for (const s of model.scouts) {
    const code = codeOf.get(s);
    const mine = perScout.get(code) || new Map();
    const used = new Set();
    const add = (category, item, program, k) => {
      const p = mine.get(`${category}|${k}`);
      if (p) used.add(`${category}|${k}`);
      let status = statusOf(p);
      if (category === 'rank') { const idx = SB_RANKS.findIndex((r) => r.label === item); if (idx >= 0 && s.rankIndex >= idx && status !== 'approved') status = 'approved'; }
      const b = category === 'merit_badge' ? mbInfo.get(k) : null;
      items.push([code, category, item, p ? p.program : program, b ? (b.eagleRequired ? 1 : 0) : null, b ? b.category : null, status, p ? p.approved : 0, p ? p.completed : 0, p ? p.last : null]);
    };
    for (const r of SB_RANKS) add('rank', r.label, 'Scouts BSA', itemKey(r.label));
    for (const b of MERIT_BADGES) add('merit_badge', b.name, 'Scouts BSA', itemKey(b.name));
    for (const a of AWARDS) add('award', a, 'Scouts BSA', itemKey(a));
    for (const [k, p] of mine) if (!used.has(k)) items.push([code, p.category, p.item, p.program, null, null, statusOf(p), p.approved, p.completed, p.last]);
  }
  // D41: every official requirement of every merit badge and award a Scout has started (not yet approved), with the
  // Scout's status on it, so "who still needs requirement 8 of Communication" is a direct filter (ranks: rank_progress).
  const reqKey = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const textKey = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const recs = new Map(); // code|category|catalog key -> [{key, text, status}]
  for (const r of reqs) {
    const [code, , category, item, req, , , status] = r;
    if (category !== 'merit_badge' && category !== 'award') continue;
    const k = `${code}|${category}|${resolve(category, itemKey(item))}`;
    if (!recs.has(k)) recs.set(k, []);
    recs.get(k).push({ key: reqKey(req), text: textKey(req), status });
  }
  const itemProgress = [];
  const best = (list) => (list.some((x) => x.status === 'approved') ? 'approved' : list.length ? 'completed' : 'not recorded');
  for (const row of items) {
    const [code, category, item, , , , status] = row;
    if ((category !== 'merit_badge' && category !== 'award') || !['started', 'completed', 'counselor approved'].includes(status)) continue;
    const def = ITEM_REQS[category] && ITEM_REQS[category][item];
    if (!def) continue;
    const mine = recs.get(`${code}|${category}|${itemKey(item)}`) || [];
    for (const q of def.r) {
      if (!q.n) continue; // unnumbered intro lines are not requirements
      const qk = reqKey(q.n), qt = textKey(q.t).slice(0, 30);
      const hits = mine.filter((x) => (qk && x.key === qk) || (category === 'award' && qt && (x.text.startsWith(qt) || (x.text.length >= 15 && qt.startsWith(x.text.slice(0, 30))))));
      itemProgress.push([code, category, item, def.v, q.n, q.g || null, q.k || null, q.t, best(hits)]);
    }
  }
  // Readiness summary per Scout per rank not yet held (built from rank_progress rows).
  const readiness = [];
  const byKey = new Map();
  for (const p of progress) { const k = `${p[0]}|${p[1]}`; if (!byKey.has(k)) byKey.set(k, []); byKey.get(k).push(p); }
  for (const rowsFor of byKey.values()) {
    const [code, rank, order] = rowsFor[0];
    const s = model.scouts.find((x) => codeOf.get(x) === code);
    const n = (st) => rowsFor.filter((p) => p[7] === st).length;
    const fin = (re) => { const p = rowsFor.find((x) => x[6] === 1 && re.test(x[5])); return p ? p[7] : null; };
    readiness.push([code, s && s.rankIndex >= 0 ? SB_RANKS[s.rankIndex].label : null, rank, order, s && order === s.rankIndex + 1 ? 1 : 0,
      rowsFor.length, n('approved'), n('completed'), n('not recorded'), rowsFor.filter((p) => p[6] === 0 && p[7] !== 'approved').length,
      fin(/conference/i), fin(/board/i)]);
    // What the Scout is waiting on next (Eagle: after the conference the unit sends the Eagle Scout Application to the council).
    const r = readiness[readiness.length - 1];
    const [open, conf, board] = [r[9], r[10], r[11]];
    r.push(open > 0 ? 'requirements' : conf !== 'approved' ? 'scoutmaster conference' : rank === 'Eagle' ? 'eagle application to council'
      : board !== null && board !== 'approved' ? 'board of review' : 'rank approval');
    const [total, appr, comp] = [r[5], r[6], r[7]];
    r.push(total ? Math.round((100 * appr) / total) : 0, total ? Math.round((100 * (appr + comp)) / total) : 0);
  }
  return { scouts, earned, reqs, progress, items, readiness, itemProgress, codeOf, nameOf, model };
}

const READ_ONLY = /^\s*(?:with|select)\b/i;
const FORBIDDEN = /\b(?:insert|update|delete|drop|alter|create|attach|detach|pragma|vacuum|replace|reindex|load_extension)\b/i;
export const MAX_ROWS = 200;

/** A session library over one SQL.js instance. */
export function createLibrary(SQL) {
  const db = new SQL.Database();
  db.run(`CREATE TABLE scouts (scout TEXT PRIMARY KEY, current_rank TEXT, current_rank_order INT);
          CREATE TABLE earned (scout TEXT, program TEXT, category TEXT, item TEXT, version TEXT, date_completed TEXT, status TEXT, counselor_approved_date TEXT, leader_approved_date TEXT, awarded_date TEXT, export_item TEXT);
          CREATE TABLE requirements (scout TEXT, program TEXT, category TEXT, item TEXT, requirement TEXT, version TEXT, date_completed TEXT, status TEXT, counselor_approved_date TEXT, leader_approved_date TEXT, export_item TEXT);
          CREATE TABLE item_progress (scout TEXT, category TEXT, item TEXT, program TEXT, eagle_required INT, mb_category TEXT, status TEXT, requirements_approved INT, requirements_completed INT, last_activity TEXT);
          CREATE TABLE requirement_progress (scout TEXT, category TEXT, item TEXT, version TEXT, requirement TEXT, option_group TEXT, options_needed INT, description TEXT, status TEXT);
          CREATE TABLE rank_readiness (scout TEXT, current_rank TEXT, rank TEXT, rank_order INT, is_next_rank INT, requirements INT, approved INT, completed INT, not_recorded INT, open_before_final INT, conference TEXT, board TEXT, next_step TEXT, pct_approved INT, pct_approved_or_completed INT);
          CREATE TABLE rank_progress (scout TEXT, rank TEXT, rank_order INT, version TEXT, requirement TEXT, description TEXT, final_step INT, status TEXT);
          CREATE TABLE members (scout TEXT, patrol TEXT, grade TEXT, date_joined TEXT, swim TEXT, swim_date TEXT, oa_member INT, oa_active INT, oa_election TEXT, oa_ordeal TEXT, oa_brotherhood TEXT, oa_vigil TEXT);
          CREATE TABLE activities (scout TEXT, log TEXT, start_date TEXT, end_date TEXT, hours REAL, nights REAL, days REAL, frost_points REAL, miles REAL, repeated INT);`);
  let codeById = new Map(); // BSA Member ID -> code, from the Advancements Export; the other reports join on it
  const loaded = new Map(); // report -> { at: Date, rows }
  const insert = (table, rows, n) => {
    const st = db.prepare(`INSERT INTO ${table} VALUES (${Array(n).fill('?').join(',')})`);
    db.run('BEGIN'); for (const r of rows) st.run(r); db.run('COMMIT'); st.free();
  };
  return {
    loaded,
    loadAdvancements(csvText, pulledAt = new Date()) {
      const t = advancementTables(csvText);
      db.run('DELETE FROM scouts; DELETE FROM earned; DELETE FROM requirements; DELETE FROM rank_progress; DELETE FROM item_progress; DELETE FROM rank_readiness; DELETE FROM requirement_progress; DELETE FROM members; DELETE FROM activities;');
      loaded.clear(); // codes may change with a new export, so the other reports are added again after it
      codeById = new Map([...t.codeOf].map(([s, c]) => [String(s.id), c]));
      insert('scouts', t.scouts, 3); insert('earned', t.earned, 11); insert('requirements', t.reqs, 11); insert('item_progress', t.items, 10); insert('rank_progress', t.progress, 8); insert('rank_readiness', t.readiness, 15); insert('requirement_progress', t.itemProgress, 9);
      loaded.set('advancements', { at: pulledAt, rows: t.earned.length + t.reqs.length });
      return t;
    },
    /** Another Scoutbook report (reports.js), after loadAdvancements. Returns counts for the leader: what was used, what
     *  could not be. People who are not Scouts of this unit (adults, former Scouts) are counted, not loaded. */
    loadReport(kind, csvText, at = new Date()) {
      if (!codeById.size) throw new Error('load the Advancements Export first');
      const others = new Set();
      const code = (id) => { const c = codeById.get(id); if (!c) others.add(id); return c; };
      let used = 0; const problems = [];
      // Unit check: a file in which nobody is a Scout of the Advancements Export belongs to another unit (the Boys and
      // Girls troops both show as "Troop 2020"). It is not used, and what was loaded before stays.
      const otherUnit = (matched) => (matched === 0 && others.size > 0
        ? { kind, used: 0, others: others.size, problems: [`none of the ${others.size} people in this file are Scouts in the Advancements Export, so it looks like another unit's report; it was not used`], wrongUnit: true }
        : null);
      if (kind === 'members') {
        const rows = [...parseMembers(csvText)].map(([id, m]) => [code(id), m.patrol || null, m.grade || null, m.date_joined, m.swim || null, m.swim_date, m.oa_member, m.oa_active, m.oa_election, m.oa_ordeal, m.oa_brotherhood, m.oa_vigil]).filter((r) => r[0]);
        const wrong = otherUnit(rows.length); if (wrong) return wrong;
        db.run('DELETE FROM members'); insert('members', rows, 12); used = rows.length;
        if (rows.length < codeById.size) problems.push(`${codeById.size - rows.length} Scout(s) of the Advancements Export are not in this file`);
      } else if (kind === 'activities') {
        const { rows: all, otherLogs } = parseActivities(csvText);
        const rows = all.map((a) => [code(a.id), a.log, a.start, a.end, a.hours, a.nights, a.days, a.frost, a.miles, a.repeat]).filter((r) => r[0]);
        const wrong = otherUnit(rows.length); if (wrong) return wrong;
        db.run('DELETE FROM activities'); insert('activities', rows, 10); used = rows.length;
        if (otherLogs.length) problems.push(`log types not read: ${otherLogs.join(', ')}`);
      } else if (kind === 'in_progress') {
        const { rows, unknown } = parseInProgress(csvText);
        // Scoutbook calls a badge Started once a counselor, a leader signature or a comment is on it; the Advancements
        // Export shows only completed requirements, so those badges looked "not started".
        const names = new Map(this.select("SELECT DISTINCT item FROM item_progress WHERE category = 'merit_badge'").rows.map(([i]) => [itemKey(i), i]));
        const wrong = otherUnit(rows.filter((r) => code(r.id)).length); if (wrong) return wrong;
        for (const r of rows) {
          const c = code(r.id), item = names.get(itemKey(r.item));
          if (!c) continue;
          if (!item) { problems.push(`badge not matched: ${r.item}`); continue; }
          db.run("UPDATE item_progress SET status = 'started' WHERE scout = ? AND category = 'merit_badge' AND item = ? AND status = 'not started'", [c, item]); used++;
        }
        for (const u of unknown) problems.push(`badge not matched: ${u}`);
      } else throw new Error(`unknown report: ${kind}`);
      loaded.set(kind, { at, rows: used });
      return { kind, used, others: others.size, problems };
    },
    /** Read-only query -> text table for the agent (codes only). */
    query(sql, { maxRows = MAX_ROWS, maxChars = 12000 } = {}) {
      const q = String(sql || '').trim().replace(/;\s*$/, '');
      if (!q) return 'Give a SQL SELECT query.';
      // Checks run on the query with quoted text removed, so '; ' separators or LIKE '%Create%' are fine.
      const bare = q.replace(/'(?:[^']|'')*'/g, "''").replace(/"(?:[^"]|"")*"/g, '""');
      if (!READ_ONLY.test(bare) || FORBIDDEN.test(bare) || bare.includes(';')) return 'Only one read-only SELECT (or WITH ... SELECT) query is allowed.';
      let res;
      try { res = db.exec(q); } catch (e) {
        const msg = String(e.message || e).slice(0, 200);
        // Names like Totin' Chip break a quoted value unless the apostrophe is doubled; say so plainly (seen in the eval).
        const oddQuotes = (q.match(/'/g) || []).length % 2 === 1; // an apostrophe inside a quoted name leaves an odd count
        const quote = /syntax error|unrecognized token|incomplete input/i.test(msg) && (oddQuotes || /[A-Za-z]'[A-Za-z]/.test(q))
          ? " A name that contains an apostrophe must have it doubled inside the quotes, for example item = 'Totin'' Chip'." : "";
        return `SQL error: ${msg}.${quote} Check the table and column names in the schema and try again.`;
      }
      const recheck = '\n(An empty or zero result often means the query is wrong: re-check the joins and filters before concluding there is nothing.)';
      if (!res.length) return '0 rows.' + recheck;
      if (res[0].values.length === 1 && res[0].values[0].length === 1 && res[0].values[0][0] === 0) return `1 row(s)\n${res[0].columns[0]}\n0${recheck}`;
      const { columns, values } = res[0];
      const shown = values.slice(0, maxRows);
      const lines = [columns.join('\t'), ...shown.map((r) => r.map((v) => (v === null ? '' : String(v))).join('\t'))];
      let out = lines.join('\n');
      if (out.length > maxChars) out = out.slice(0, maxChars) + '\n(cut short: narrow the query or aggregate)';
      if (values.length > maxRows) out += `\n(${values.length - maxRows} more rows not shown: aggregate, e.g. GROUP_CONCAT per Scout, or add LIMIT)`;
      if (values.length > 25) out += '\n(Many rows: for any count, total or ranking, run a COUNT / GROUP BY query instead of counting these rows yourself.)';
      return `${values.length} row(s)\n${out}`;
    },
    /** Structured read for the purpose-built tools (agent v3): SQL fixed in code, values bound as parameters. */
    select(sql, params = []) {
      const st = db.prepare(sql);
      try {
        st.bind(params);
        const columns = st.getColumnNames(), rows = [];
        while (st.step()) rows.push(st.get());
        return { columns, rows };
      } finally { st.free(); }
    },
    close() { try { db.close(); } catch { /* already closed */ } loaded.clear(); },
  };
}

/**
 * D40 self-check: compare the results of two independent queries for the same question. Code decides, not a model.
 * Agree when: both are one value and equal; or one is a single count equal to the other's row count; or both name the
 * same set of Scout codes; or (no codes) both have the same rows.
 * @returns {{ agree: boolean, why: string }}
 */
export function checkAgreement(a, b) {
  const parse = (t) => {
    const s = String(t || '');
    if (/^SQL error|^Only one read-only|^Give a SQL/.test(s)) return { error: s.split('\n')[0] };
    if (/^0 rows\./.test(s)) return { rows: [], count: 0 };
    const lines = s.split('\n').filter((l) => l && !/^\(/.test(l));
    const count = Number((/^(\d+) row\(s\)/.exec(lines[0]) || [])[1] || 0);
    const rows = lines.slice(2).map((l) => l.split('\t'));
    return { count, rows };
  };
  const A = parse(a), B = parse(b);
  if (A.error || B.error) return { agree: false, why: `a query failed (${A.error || B.error})` };
  const single = (R) => (R.count === 1 && R.rows[0] && R.rows[0].length === 1 && /^-?\d+(?:\.\d+)?$/.test(R.rows[0][0]) ? Number(R.rows[0][0]) : null);
  const codes = (R) => new Set(R.rows.flat().filter((c) => /^S\d{1,3}$/.test(c)));
  const sa = single(A), sb = single(B);
  if (sa !== null && sb !== null) return sa === sb ? { agree: true, why: `both give ${sa}` } : { agree: false, why: `A gives ${sa}, B gives ${sb}` };
  if (sa !== null || sb !== null) {
    const v = sa !== null ? sa : sb, other = sa !== null ? B : A;
    const n = codes(other).size || other.count;
    return v === n ? { agree: true, why: `count ${v} matches the ${n} listed` } : { agree: false, why: `count ${v} but ${n} listed` };
  }
  const ca = codes(A), cb = codes(B);
  const norm = (R) => R.rows.map((r) => r.join('|')).sort().join('\n');
  const width = (R) => (R.rows[0] ? R.rows[0].length : 0);
  // Same shape: every row must match (same Scouts with different badges is a disagreement).
  if ((ca.size || cb.size) && width(A) === width(B)) {
    return A.count === B.count && norm(A) === norm(B) ? { agree: true, why: `same ${A.count} rows` } : { agree: false, why: `A has ${A.count} rows, B has ${B.count}, contents differ` };
  }
  if (ca.size || cb.size) {
    const onlyA = [...ca].filter((c) => !cb.has(c)), onlyB = [...cb].filter((c) => !ca.has(c));
    return !onlyA.length && !onlyB.length ? { agree: true, why: `both list the same ${ca.size} Scouts` }
      : { agree: false, why: `only in A: ${onlyA.join(', ') || 'none'}; only in B: ${onlyB.join(', ') || 'none'}` };
  }
  return A.count === B.count && norm(A) === norm(B) ? { agree: true, why: `same ${A.count} rows` } : { agree: false, why: `A has ${A.count} rows, B has ${B.count}, contents differ` };
}

/** Runs both queries of a checked lookup and reports them with the agreement verdict (text for the agent). */
export const CHECKED_SHOW_ROWS = 60;
export function checkedLookup(lib, args) {
  // Compare the FULL results; show the agent at most CHECKED_SHOW_ROWS rows of each (keeps the conversation small).
  const full = { maxRows: 100000, maxChars: 10_000_000 }, shown = { maxRows: CHECKED_SHOW_ROWS, maxChars: 6000 };
  const v = checkAgreement(lib.query(String(args.sql_a || ''), full), lib.query(String(args.sql_b || ''), full));
  const a = lib.query(String(args.sql_a || ''), shown);
  if (v.agree) return `CHECK: AGREE (${v.why})\nRESULT (query A; query B matched):\n${a}`;
  return `CHECK: DISAGREE (${v.why})\nQUERY A RESULT:\n${a}\nQUERY B RESULT:\n${lib.query(String(args.sql_b || ''), shown)}`;
}
