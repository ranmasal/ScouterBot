// Agent v3 (docs/AGENT-V3-DESIGN.md): purpose-built tools. Each answers one kind of question exactly, by Scoutbook's
// rules, from the session library (codes only, on the leader's computer). The model chooses the tool and its
// parameters; the code does the record-keeping. Each result is kept whole for the leader's table, and sent to the
// model as text (capped), headed "RESULT n".
import { itemKey } from '../library/db.js';

export const RANKS = ['Scout', 'Tenderfoot', 'Second Class', 'First Class', 'Star', 'Life', 'Eagle'];

// item_progress statuses in the leader's words (Scoutbook's own terms: completed = waiting for approval).
const STATUS_WORDS = { approved: 'earned', 'counselor approved': 'counselor approved, needs leader approval', completed: 'completed, awaiting approval', started: 'started', 'not started': 'not started' };
const STATUS_FILTER = {
  earned: ['approved'],
  'not earned': ['counselor approved', 'completed', 'started', 'not started'],
  'awaiting approval': ['completed', 'counselor approved'],
  'counselor approved': ['counselor approved'],
  'in progress': ['started', 'completed', 'counselor approved'],
  started: ['started'],
  'not started': ['not started'],
  // Scoutbook's own words (held-out H5, 2026-12-11: "approved" was refused): approved = earned; completed = done by the
  // Scout, waiting for approval.
  approved: ['approved'],
  completed: ['completed'],
};
const REQ_WORDS = { approved: 'approved', completed: 'completed, awaiting approval', 'not recorded': 'not done' };
const REQ_FILTER = { approved: ['approved'], 'awaiting approval': ['completed'], 'not done': ['not recorded'], 'not approved': ['completed', 'not recorded'], completed: ['completed'], earned: ['approved'] };
const CATEGORY = { rank: 'rank', ranks: 'rank', 'merit badge': 'merit_badge', merit_badge: 'merit_badge', 'merit badges': 'merit_badge', award: 'award', awards: 'award' };

const placeholders = (n) => Array(n).fill('?').join(',');
const list = (v) => (Array.isArray(v) ? v : v === undefined || v === null || v === '' ? [] : String(v).split(/\s*,\s*/));
const ranksIn = (v) => list(v).map((r) => RANKS.find((x) => x.toLowerCase() === String(r).trim().toLowerCase())).filter(Boolean);
// One status, or several ("not started, awaiting approval"; "started or completed"): their union. Any unknown one
// refuses the whole lookup (core run 2026-12-11, Totin' Chip: a list was refused, then only "not started" was asked).
const statusList = (map, v) => {
  const s = String(v || '').trim().toLowerCase();
  if (!s) return [];
  if (map[s]) return map[s];
  const parts = s.split(/\s*(?:,|;|\/|\bor\b|\band\b)\s*/).filter(Boolean);
  if (parts.length < 2 || parts.some((p) => !map[p])) return null;
  return [...new Set(parts.flatMap((p) => map[p]))];
};

/** The rank a name stands for: "Eagle", "Eagle Scout", "Eagle Scout (award)", "Tenderfoot rank"; else null. */
export const rankNamed = (name) => {
  const s = String(name || '').replace(/\([^)]*\)/g, ' ').replace(/\s+/g, ' ').trim().toLowerCase();
  return RANKS.find((r) => { const k = r.toLowerCase(); return s === k || s === `${k} scout` || s === `${k} rank` || s === `${k} scout rank`; }) || null;
};

// The leader's rule: Eagle's board of review and approval are the council's, not Scoutbook's. The records show Eagle as
// "started" or "earned" like any rank, so a lookup that shows it says so too (eagle_bor: 6 of 13 saved answers since 12-11
// never mentioned the council; none of the 6 had searched the guides).
export const EAGLE_NOTE = 'Eagle rank: the board of review and the approval go through the council (Eagle Scout Application), not Scoutbook; a unit leader cannot approve them in Scoutbook, which shows Eagle as earned once the council has approved it.';
/** Does a result show the Eagle rank itself (as the item or the rank worked on), not just a Scout who holds it? */
export const showsEagle = (columns, rows) => {
  const at = columns.map((c, i) => (/^(item|rank|working_on)$/i.test(String(c)) ? i : -1)).filter((i) => i >= 0);
  return at.length > 0 && rows.some((r) => at.some((i) => r[i] === 'Eagle'));
};

/** Match the leader's spelling of an item to the names in the records (all versions share one name). */
export function findItem(lib, name, category) {
  // "Eagle Scout" is the rank the records call "Eagle" (same for every rank).
  const asRank = rankNamed(name);
  if (asRank) name = asRank;
  const cat = CATEGORY[String(category || '').toLowerCase()] || null;
  const found = findIn(lib, name, cat);
  if (found.matches.length || (found.candidates && found.candidates.length) || !cat) return found;
  // Not in the category given: the model guessed the category wrong (held-out H4, 2026-12-12: an award asked for as a
  // merit badge was "not found"). Look in every category and say what the item is.
  const any = findIn(lib, name, null);
  if (!any.matches.length) return found;
  const kinds = [...new Set(any.matches.map(([c]) => c.replace('_', ' ')))].join(' / ');
  const an = (w) => (/^[aeiou]/i.test(w) ? `an ${w}` : `a ${w}`);
  return { ...any, versions: `${any.versions ? `${any.versions} ` : ''}"${name}" is ${an(kinds)}, not ${an(String(category))}; looked it up as ${an(kinds)}.` };
}
function findIn(lib, name, cat) {
  const want = itemKey(name);
  const all = lib.select(`SELECT DISTINCT category, item FROM item_progress${cat ? ' WHERE category = ?' : ''}`, cat ? [cat] : []).rows;
  const exact = all.filter(([, i]) => itemKey(i) === want);
  if (exact.length) return { matches: exact };
  const near = all.filter(([, i]) => { const k = itemKey(i); return want && (k.startsWith(want + ' ') || want.startsWith(k + ' ') || k.includes(want)); });
  // Versions of one item (grades, "Retired(...)") are the same item to the leader: use them all and say so, rather
  // than refusing (held-out H4, 2026-12-11: "Cyber Chip" matched three retired versions and the lookup was refused).
  const base = (i) => itemKey(String(i).replace(/\([^)]*\)/g, ' ').replace(/\bretired\b.*$/i, ' '));
  if (near.length > 1 && new Set(near.map(([c, i]) => `${c}|${base(i)}`)).size === 1)
    return { matches: near, versions: `"${name}" has ${near.length} versions in the records, all included (each row names its version): ${near.map(([, i]) => i).join('; ')}.` };
  // More was asked than the item: "Eagle board of review" was answered with the whole Eagle rank, unsaid, and the AI
  // told the leader 26 boards were waiting for approval (live 2026-12-23).
  // ("Camping merit badge" asks for nothing more than Camping.)
  if (near.length === 1 && want.startsWith(`${itemKey(near[0][1])} `) && !/^(merit badge|mb|badge|award|pin|patch|rank)s?$/.test(want.slice(itemKey(near[0][1]).length + 1)))
    return { matches: near, versions: `Nothing in the records is named "${name}"; this is each Scout's status on "${near[0][1]}" as a whole. One requirement of it is in requirement_status.` };
  return { matches: near.length === 1 ? near : [], candidates: near.slice(0, 8).map(([c, i]) => `${i} (${c.replace('_', ' ')})`) };
}

/** Rank requirements whose description contains the name: [[rank, requirement, description], ...]. */
function rankRequirementsNamed(lib, name) {
  const want = String(name || '').trim().toLowerCase();
  if (want.length < 4) return [];
  return lib.select("SELECT rank, requirement, description, MIN(rank_order) o FROM rank_progress WHERE LOWER(description) LIKE ? GROUP BY rank, requirement, description ORDER BY o, requirement", [`%${want}%`]).rows.slice(0, 8);
}

const notFound = (name, found) => ({ columns: [], rows: [], note: found.candidates && found.candidates.length
  ? `"${name}" matches more than one item: ${found.candidates.join('; ')}. Call again with the exact name.`
  : `No item named "${name}" in the unit's records or the official catalog.` });

/** Each Scout's status on badges / awards / ranks, in Scoutbook's terms. */
function advancementStatus(lib, a) {
  const where = [], params = [];
  let title;
  const notes = [];
  const wanted = a.item ? [a.item] : list(a.items);
  if (wanted.length) {
    const found = [];
    for (const w of wanted) {
      const f = findItem(lib, w, a.category);
      // Several items: use the ones found and name the ones not found, rather than refusing them all.
      if (!f.matches.length) {
        const rr = f.candidates && f.candidates.length ? [] : rankRequirementsNamed(lib, w);
        const miss = rr.length
          ? `"${w}" is not a badge or award; it is a rank requirement: ${rr.map(([rank, req, d]) => `${rank} ${req} (${d})`).join('; ')}. Each Scout's status on it is in requirement_status (item "${w}").`
          : notFound(w, f).note;
        if (wanted.length === 1) return { columns: [], rows: [], note: miss };
        notes.push(miss); continue;
      }
      if (f.versions) notes.push(f.versions);
      found.push(...f.matches);
    }
    if (!found.length) return { columns: [], rows: [], note: notes.join(' ') };
    where.push(`(i.category || '|' || i.item) IN (${placeholders(found.length)})`); params.push(...found.map(([c, i]) => `${c}|${i}`));
    title = found.map(([, i]) => i).join(', ');
  } else {
    const all = /^(all|any|every|everything)$/i.test(String(a.category || '').trim());
    const cat = CATEGORY[String(a.category || '').toLowerCase()];
    if (!cat && !all) return { columns: [], rows: [], note: 'Give an item, several items, or a category: merit badge, award, rank or all.' };
    if (cat) { where.push('i.category = ?'); params.push(cat); }
    title = all ? 'Every rank, merit badge and award' : String(a.category);
    if (cat === 'merit_badge' && (a.eagle_required === true || a.eagle_required === 'true')) {
      where.push('i.eagle_required = 1'); title = 'Eagle-required merit badges';
      // Badges in the records that the current official list does not have were discontinued (leader, 2026-12-08:
      // Citizenship in Society was removed as Eagle-required, then discontinued). Say so; never drop them silently.
      const gone = lib.select("SELECT DISTINCT item FROM item_progress WHERE category = 'merit_badge' AND eagle_required IS NULL ORDER BY item").rows.map((x) => x[0]);
      if (gone.length) notes.push(`Not in the current official merit badge list (discontinued), so not Eagle-required; a Scout who already earned one keeps it as an elective toward the 21: ${gone.join(', ')}.`);
    }
    if (cat !== 'merit_badge') where.push("(i.category = 'merit_badge' OR i.program <> 'Cub Scouts')");
    if (cat !== 'merit_badge' && cat !== 'award' && /approv|progress|not earned/i.test(String(a.status || '')))
      notes.push('These are whole items. Single rank requirements done and awaiting approval, inside a rank not yet complete, are in requirement_status (category rank).');
  }
  const st = statusList(STATUS_FILTER, a.status);
  if (st === null) return { columns: [], rows: [], note: `Unknown status "${a.status}". Use one of: ${Object.keys(STATUS_FILTER).join(', ')}.` };
  if (st.length) { where.push(`i.status IN (${placeholders(st.length)})`); params.push(...st); }
  // What Scoutbook calls Started can show as "not started" here unless the In-Progress report was added (2026-12-17).
  if (st.includes('not started') && lib.loaded && !lib.loaded.has('in_progress') && (wanted.length ? true : /merit|all|any|every/i.test(String(a.category || ''))))
    notes.push('From completed requirements only: a merit badge Scoutbook shows as Started with no requirement completed yet counts as not started here, unless the leader adds the Merit Badge In-Progress Report.');
  const ex = ranksIn(a.exclude_current_rank);
  if (ex.length) { where.push(`(s.current_rank IS NULL OR s.current_rank NOT IN (${placeholders(ex.length)}))`); params.push(...ex); }
  const scouts = list(a.scouts).filter((c) => /^S\d{1,3}$/.test(c));
  if (scouts.length) { where.push(`i.scout IN (${placeholders(scouts.length)})`); params.push(...scouts); }
  const base = `FROM item_progress i JOIN scouts s ON s.scout = i.scout WHERE ${where.join(' AND ')}`;
  const order = "CAST(SUBSTR(i.scout, 2) AS INT)";
  const minItems = Number(a.min_items) > 0 ? Math.floor(Number(a.min_items)) : 0;
  const group = minItems ? 'scout' : a.group_by || (a.item ? 'none' : 'scout');
  const words = (col) => `CASE ${col} ${Object.entries(STATUS_WORDS).map(([k, v]) => `WHEN '${k}' THEN '${v}'`).join(' ')} ELSE ${col} END`;
  let r;
  if (group === 'item') r = lib.select(`SELECT i.item, ${words('i.status')} AS status, COUNT(*) AS scouts, GROUP_CONCAT(i.scout, ', ') AS which ${base} GROUP BY i.item, i.status ORDER BY i.item`, params);
  else if (group === 'scout') r = lib.select(`SELECT i.scout, COALESCE(s.current_rank, 'no rank yet') AS current_rank, COUNT(*) AS items, GROUP_CONCAT(i.item || ' (' || ${words('i.status')} || ')', '; ') AS which ${base} GROUP BY i.scout${minItems ? ` HAVING COUNT(*) >= ${minItems}` : ''} ORDER BY ${minItems ? 'COUNT(*) DESC, ' : ''}${order}`, params);
  else {
    const mixed = wanted.length > 1 || /^(all|any|every|everything)$/i.test(String(a.category || '').trim());
    r = lib.select(`SELECT i.scout, COALESCE(s.current_rank, 'no rank yet') AS current_rank, ${mixed ? "REPLACE(i.category, '_', ' ') AS category, " : ''}i.item, ${words('i.status')} AS status, i.last_activity ${base} ORDER BY ${order}, i.item`, params);
  }
  return { ...r, title: `${title}${a.status ? ` (${a.status})` : ''}${minItems ? `; Scouts with at least ${minItems} of them` : ''}`, ...(notes.length ? { note: notes.join(' ') } : {}) };
}

/** Official requirements of one item (or every rank above each Scout's current rank) with each Scout's status. */
function requirementStatus(lib, a) {
  const st = statusList(REQ_FILTER, a.status);
  if (st === null) return { columns: [], rows: [], note: `Unknown status "${a.status}". Use one of: ${Object.keys(REQ_FILTER).join(', ')}.` };
  const words = (col) => `CASE ${col} ${Object.entries(REQ_WORDS).map(([k, v]) => `WHEN '${k}' THEN '${v}'`).join(' ')} ELSE ${col} END`;
  const cat = a.item ? null : CATEGORY[String(a.category || '').toLowerCase()];
  const where = [], params = [];
  if (st.length) { where.push(`p.status IN (${placeholders(st.length)})`); params.push(...st); }
  if (a.requirement) { where.push('LOWER(p.requirement) = LOWER(?)'); params.push(String(a.requirement).replace(/^req(uirement)?\s*/i, '')); }
  const scouts = list(a.scouts).filter((c) => /^S\d{1,3}$/.test(c));
  if (scouts.length) { where.push(`p.scout IN (${placeholders(scouts.length)})`); params.push(...scouts); }
  const order = 'CAST(SUBSTR(p.scout, 2) AS INT)';
  // "Life Scout", "Tenderfoot rank": the rank. Without this they were looked up as a badge or award and the AI was told
  // the rank has no official requirement list "(retired or discontinued)" (found 2026-12-23).
  const rankAsked = a.item ? ranksIn(a.item)[0] || rankNamed(a.item) : null;
  if (cat === 'rank' || rankAsked) {
    if (a.item) { where.push('p.rank = ?'); params.push(rankAsked); }
    const nextOnly = a.next_rank_only === true || a.next_rank_only === 'true';
    if (nextOnly) where.push('p.rank_order = (SELECT current_rank_order FROM scouts s WHERE s.scout = p.scout) + 1');
    const r = lib.select(`SELECT p.scout, p.rank, p.requirement, p.description, ${words('p.status')} AS status FROM rank_progress p${where.length ? ' WHERE ' + where.join(' AND ') : ''} ORDER BY ${order}, p.rank_order, p.rowid`, params);
    return { ...r, title: `${a.item || 'rank'} requirements${a.status ? ` (${a.status})` : ''}`, note: nextOnly ? 'Each Scout\'s next rank only.' : 'Every rank above each Scout\'s current rank (Scouts often work ahead).' };
  }
  if (!a.item) return { columns: [], rows: [], note: 'Give an item (merit badge, award or rank), or category: rank.' };
  const f = findItem(lib, a.item, a.category);
  if (!f.matches.length) {
    // Not a badge or award: it may be a rank requirement by name (held-out H4, 2026-12-14: "Personal Safety
    // Awareness" is Scout 6b and Star 6b). Look those requirements up and say so.
    const rr = f.candidates && f.candidates.length ? [] : rankRequirementsNamed(lib, a.item);
    if (!rr.length) return notFound(a.item, f);
    const w = [`(p.rank || '|' || p.requirement) IN (${placeholders(rr.length)})`], pr = rr.map(([rank, req]) => `${rank}|${req}`);
    if (st.length) { w.push(`p.status IN (${placeholders(st.length)})`); pr.push(...st); }
    if (scouts.length) { w.push(`p.scout IN (${placeholders(scouts.length)})`); pr.push(...scouts); }
    const r = lib.select(`SELECT p.scout, p.rank, p.requirement, p.description, ${words('p.status')} AS status FROM rank_progress p WHERE ${w.join(' AND ')} ORDER BY ${order}, p.rank_order, p.rowid`, pr);
    return { ...r, title: `"${a.item}" (rank requirements)${a.status ? ` (${a.status})` : ''}`,
      note: `"${a.item}" is not a badge or award; it is a rank requirement: ${rr.map(([rank, req, d]) => `${rank} ${req} (${d})`).join('; ')}. Shown for each rank above each Scout's current rank; a Scout who already holds that rank completed it and is not listed.` };
  }
  const keys = f.matches.map(([c, i]) => `${c}|${i}`);
  const official = lib.select(`SELECT COUNT(*) FROM requirement_progress WHERE (category || '|' || item) IN (${placeholders(keys.length)})`, keys).rows[0][0];
  if (!official) {
    // No official requirement list (a retired award, a discontinued badge): show what Scoutbook recorded instead of
    // nothing (H4, 2026-12-14: 47 recorded Cyber Chip rows were dropped; 33 awards and 32 badges are like this).
    const w = [`(r.category || '|' || r.item) IN (${placeholders(keys.length)})`], pr = [...keys];
    const recorded = st.filter((x) => x !== 'not recorded');
    if (st.length) { if (!recorded.length) w.push('0'); else { w.push(`r.status IN (${placeholders(recorded.length)})`); pr.push(...recorded); } }
    if (a.requirement) { w.push('LOWER(r.requirement) = LOWER(?)'); pr.push(String(a.requirement).replace(/^req(uirement)?\s*/i, '')); }
    if (scouts.length) { w.push(`r.scout IN (${placeholders(scouts.length)})`); pr.push(...scouts); }
    const r = lib.select(`SELECT r.scout, r.item, r.requirement, ${words('r.status')} AS status, r.date_completed FROM requirements r WHERE ${w.join(' AND ')} ORDER BY CAST(SUBSTR(r.scout, 2) AS INT), r.item, r.requirement`, pr);
    const named = f.matches.map(([, i]) => i).join(', ');
    return { ...r, title: `${named} requirements as recorded${a.requirement ? ` ${a.requirement}` : ''}${a.status ? ` (${a.status})` : ''}`,
      note: `${f.versions ? `${f.versions} ` : ''}There is no official requirement list for ${named} (retired or discontinued), so these are the requirements as recorded in Scoutbook. A requirement never recorded cannot be listed${st.includes('not recorded') ? ', so "not done" cannot be answered here' : ''}; each Scout's status on the whole item is in advancement_status.` };
  }
  where.push(`(p.category || '|' || p.item) IN (${placeholders(f.matches.length)})`); params.push(...keys);
  const r = lib.select(`SELECT p.scout, p.item, p.requirement, p.description, ${words('p.status')} AS status FROM requirement_progress p WHERE ${where.join(' AND ')} ORDER BY ${order}, p.rowid`, params);
  const notStarted = lib.select(`SELECT COUNT(*) FROM item_progress WHERE (category || '|' || item) IN (${placeholders(f.matches.length)}) AND status = 'not started'`, f.matches.map(([c, i]) => `${c}|${i}`)).rows[0][0];
  const named = f.matches.map(([, i]) => i).join(', ');
  return { ...r, title: `${named} requirements${a.requirement ? ` ${a.requirement}` : ''}${a.status ? ` (${a.status})` : ''}`,
    note: `${f.versions ? `${f.versions} ` : ''}Only Scouts who have started ${named} are listed${notStarted ? `; ${notStarted} Scout(s) have not started it at all. The records do show which: advancement_status with item "${named}" and status "not started" lists them ("not earned" lists everyone still without it)` : ''}.` };
}

/**
 * Each Scout's next rank: what is approved, awaiting approval and left, steps left, percent, next step, and the status of
 * the conference and the board. Those two were not in the result, so the model told leaders it could not check them
 * (live 2026-12-22 and -23). The leader's table opens them with "Show all columns" (lead: the first 8 columns).
 */
function rankProgress(lib, a) {
  const words = (col) => `CASE ${col} ${Object.entries(REQ_WORDS).map(([k, v]) => `WHEN '${k}' THEN '${v}'`).join(' ')} ELSE ${col} END`;
  const where = ['r.is_next_rank = 1'], params = [];
  const ns = String(a.next_step || '').toLowerCase();
  if (ns) { where.push('r.next_step = ?'); params.push(ns); }
  const ex = ranksIn(a.exclude_current_rank);
  if (ex.length) { where.push(`(r.current_rank IS NULL OR r.current_rank NOT IN (${placeholders(ex.length)}))`); params.push(...ex); }
  const only = ranksIn(a.current_rank);
  if (only.length) { where.push(`r.current_rank IN (${placeholders(only.length)})`); params.push(...only); }
  if (Number.isFinite(Number(a.min_percent)) && a.min_percent !== undefined && a.min_percent !== '') { where.push('r.pct_approved >= ?'); params.push(Number(a.min_percent)); }
  if (a.with_progress_only) where.push('r.approved > 0');
  const scouts = list(a.scouts).filter((c) => /^S\d{1,3}$/.test(c));
  if (scouts.length) { where.push(`r.scout IN (${placeholders(scouts.length)})`); params.push(...scouts); }
  const order = /step/i.test(a.order_by || '') ? '(r.requirements - r.approved) ASC, r.pct_approved DESC' : /percent|pct/i.test(a.order_by || '') ? 'r.pct_approved DESC, (r.requirements - r.approved) ASC' : 'CAST(SUBSTR(r.scout, 2) AS INT)';
  const limit = Number(a.limit) > 0 ? ` LIMIT ${Math.min(200, Math.floor(Number(a.limit)))}` : '';
  const r = lib.select(`SELECT r.scout, COALESCE(r.current_rank, 'no rank yet') AS current_rank, r.rank AS working_on, r.approved, r.completed AS awaiting_approval,
      r.requirements - r.approved AS steps_left, r.pct_approved AS percent_approved, r.next_step,
      ${words('r.conference')} AS scoutmaster_conference, COALESCE(${words('r.board')}, 'none for this rank') AS board_of_review
    FROM rank_readiness r WHERE ${where.join(' AND ')} ORDER BY ${order}${limit}`, params);
  // A Scout at the Eagle stage is never on the board of review list: named when there is one. Said every time, it made the
  // AI add a remark about Eagle that nobody asked for (live 2026-12-24, both answers).
  const atCouncil = ns === 'board of review' ? lib.select("SELECT scout FROM rank_readiness WHERE is_next_rank = 1 AND next_step = 'eagle application to council' ORDER BY CAST(SUBSTR(scout, 2) AS INT)", []).rows.map((x) => x[0]) : [];
  // The leader's rule (2026-12-18): closest to the next rank = fewest steps left. By percent, a Scout with 8 steps left can
  // come before one with 2.
  const byPercent = !/step/i.test(a.order_by || '') && /percent|pct/i.test(a.order_by || '');
  return { ...r, lead: 8, title: `Progress toward next rank${ns ? ` (next step: ${ns})` : ''}`,
    note: `steps_left counts every requirement not yet approved, including the Scoutmaster conference and board of review. percent_approved counts approved requirements only (completed = awaiting approval does not count). scoutmaster_conference and board_of_review give their status for the rank being worked on.${byPercent ? ' Sorted by percent approved, highest first. "Closest to the next rank" means fewest steps left, which is order_by "steps left".' : ''}${atCouncil.length ? ` Not in this list: ${atCouncil.join(', ')}, whose next step is the Eagle Scout Application to the council.` : ''}` };
}

/** What to buy for a Court of Honor, by the leader's rules (2026-12-07). */
function courtOfHonor(lib, a) {
  const eagleWait = "EXISTS (SELECT 1 FROM earned x WHERE x.scout = e.scout AND x.item = 'Eagle' AND x.status = 'to present')";
  const eagleItem = "(e.item = 'Eagle' OR e.item LIKE 'Eagle Palm%')";
  if (String(a.kind || 'regular').toLowerCase() === 'eagle') {
    const r = lib.select(`SELECT e.scout, e.item, e.date_completed FROM earned e WHERE e.status = 'to present' AND ${eagleItem} AND ${eagleWait} ORDER BY e.scout, e.item`);
    return { ...r, title: 'For an Eagle Court of Honor', note: 'Eagle and the Eagle Palms earned so far, for each Scout whose Eagle is still to be presented. His other badges go to regular Courts of Honor.' };
  }
  const r = lib.select(`SELECT e.category, e.item, COUNT(*) AS how_many, GROUP_CONCAT(e.scout, ', ') AS for_scouts FROM earned e
    WHERE e.status = 'to present' AND e.program <> 'Cub Scouts' AND NOT (${eagleItem} AND ${eagleWait}) GROUP BY e.category, e.item ORDER BY e.category, e.item`);
  const cub = lib.select("SELECT e.item, GROUP_CONCAT(e.scout, ', ') FROM earned e WHERE e.status = 'to present' AND e.program = 'Cub Scouts' GROUP BY e.item").rows;
  const eagle = lib.select(`SELECT DISTINCT e.scout FROM earned e WHERE e.status = 'to present' AND ${eagleItem} AND ${eagleWait}`).rows.map((x) => x[0]);
  const notes = ['Items approved and not yet presented.'];
  if (eagle.length) notes.push(`Left out: Eagle and Eagle Palms for ${eagle.join(', ')}, whose Eagle is still to be presented (they go to that Scout's own Eagle Court of Honor).`);
  if (cub.length) notes.push(`Left out: Cub Scout items still showing as not awarded in Scoutbook (presented at the pack crossover, not by the troop): ${cub.map(([i, s]) => `${i} (${s})`).join('; ')}.`);
  return { ...r, title: 'To buy for the next regular Court of Honor', note: notes.join(' ') };
}

/** Counts and rankings of what has been earned (approved: to present or presented). */
function counts(lib, a) {
  const cat = CATEGORY[String(a.category || 'merit badge').toLowerCase()] || 'merit_badge';
  const params = [cat];
  if (String(a.group_by || 'scout') === 'item') {
    const having = Number(a.scouts_exactly) > 0 ? ` HAVING COUNT(DISTINCT e.scout) = ${Math.floor(Number(a.scouts_exactly))}` : '';
    const r = lib.select(`SELECT e.item, COUNT(DISTINCT e.scout) AS scouts, GROUP_CONCAT(DISTINCT e.scout) AS which FROM earned e
      WHERE e.category = ? AND e.status IN ('to present', 'presented') AND e.program <> 'Cub Scouts' GROUP BY e.item${having} ORDER BY scouts ${a.order === 'asc' ? 'ASC' : 'DESC'}, e.item`, params);
    return { ...r, title: `${cat.replace('_', ' ')}s earned, by item${having ? ` (exactly ${a.scouts_exactly} Scout(s))` : ''}` };
  }
  const r = lib.select(`SELECT s.scout, COALESCE(s.current_rank, 'no rank yet') AS current_rank, COUNT(e.item) AS earned FROM scouts s LEFT JOIN earned e ON e.scout = s.scout AND e.category = ? AND e.status IN ('to present', 'presented') AND e.program <> 'Cub Scouts'
    GROUP BY s.scout ORDER BY earned ${a.order === 'asc' ? 'ASC' : 'DESC'}, CAST(SUBSTR(s.scout, 2) AS INT)${Number(a.limit) > 0 ? ` LIMIT ${Math.floor(Number(a.limit))}` : ''}`, params);
  return { ...r, title: `${cat.replace('_', ' ')}s earned per Scout` };
}

// Eagle Scout requirement 3 (BSA, current): 21 merit badges, 13 of them from this list; each choice slot is filled by
// any one of its badges, and a second badge of a slot counts as an elective. Citizenship in Society is discontinued
// (leader, 2026-12-08) and counts only as an elective. Held-out H5, 2026-12-14: no tool counted these slots.
export const EAGLE_SLOTS = [['Camping'], ['Citizenship in the Community'], ['Citizenship in the Nation'], ['Citizenship in the World'], ['Communication'], ['Cooking'],
  ['Emergency Preparedness', 'Lifesaving'], ['Environmental Science', 'Sustainability'], ['Family Life'], ['First Aid'], ['Personal Fitness'], ['Personal Management'], ['Swimming', 'Hiking', 'Cycling']];

/** Each Scout's Eagle-required merit badge slots (13) and progress toward the 21 merit badges. */
function eagleProgress(lib, a = {}) {
  const where = [], params = [];
  const only = ranksIn(a.current_rank);
  if (only.length) { where.push(`s.current_rank IN (${placeholders(only.length)})`); params.push(...only); }
  const ex = ranksIn(a.exclude_current_rank);
  if (ex.length) { where.push(`(s.current_rank IS NULL OR s.current_rank NOT IN (${placeholders(ex.length)}))`); params.push(...ex); }
  const scouts = list(a.scouts).filter((c) => /^S\d{1,3}$/.test(c));
  if (scouts.length) { where.push(`s.scout IN (${placeholders(scouts.length)})`); params.push(...scouts); }
  const roster = lib.select(`SELECT s.scout, COALESCE(s.current_rank, 'no rank yet') FROM scouts s${where.length ? ` WHERE ${where.join(' AND ')}` : ''} ORDER BY CAST(SUBSTR(s.scout, 2) AS INT)`, params).rows;
  const status = new Map();
  for (const [sc, item, st] of lib.select("SELECT scout, item, status FROM item_progress WHERE category = 'merit_badge'").rows) status.set(`${sc}|${item}`, st);
  const word = (st) => STATUS_WORDS[st] || st;
  const rows = [];
  for (const [sc, rank] of roster) {
    const earned = EAGLE_SLOTS.map((slot) => slot.find((i) => status.get(`${sc}|${i}`) === 'approved'));
    const left = EAGLE_SLOTS.filter((_, k) => !earned[k]).map((slot) => {
      const working = slot.map((i) => [i, status.get(`${sc}|${i}`)]).filter(([, st]) => st && st !== 'not started' && st !== 'approved');
      return `${slot.join(' or ')}${working.length ? ` [${working.map(([i, st]) => `${slot.length > 1 ? `${i}: ` : ''}${word(st)}`).join('; ')}]` : ''}`;
    });
    const total = lib.select("SELECT COUNT(DISTINCT item) FROM item_progress WHERE scout = ? AND category = 'merit_badge' AND status = 'approved'", [sc]).rows[0][0];
    const slots = earned.filter(Boolean).length;
    rows.push([sc, rank, slots, 13 - slots, total, Math.max(13 - slots, 21 - total), left.join('; ')]);
  }
  const min = Number(a.min_slots) > 0 ? Number(a.min_slots) : 0;
  let out = rows.filter((r) => r[2] >= min);
  if (/slot|most|progress/i.test(a.order_by || '')) out = [...out].sort((x, y) => y[2] - x[2] || y[4] - x[4]);
  if (Number(a.limit) > 0) out = out.slice(0, Math.floor(Number(a.limit)));
  // Never drop an Eagle-required badge silently: one flagged in the records but in no slot is named.
  const known = new Set(EAGLE_SLOTS.flat());
  const extra = lib.select("SELECT DISTINCT item FROM item_progress WHERE category = 'merit_badge' AND eagle_required = 1 ORDER BY item").rows.map((x) => x[0]).filter((i) => !known.has(i));
  return { columns: ['scout', 'current_rank', 'eagle_slots_earned', 'eagle_slots_left', 'merit_badges_earned', 'badges_still_needed', 'slots_left (status if started)'], rows: out,
    title: `Eagle-required merit badges (13 slots) and the 21${min ? `; at least ${min} slots earned` : ''}`,
    note: `Eagle needs 21 merit badges, 13 of them Eagle-required. Choice slots: Emergency Preparedness or Lifesaving; Environmental Science or Sustainability; Swimming, Hiking or Cycling (one fills the slot; a second counts as an elective). Earned = approved by a leader. badges_still_needed = the larger of slots left and badges short of 21. Citizenship in Society is discontinued and counts as an elective only.${extra.length ? ` Flagged Eagle-required in the records but in no slot here: ${extra.join(', ')}.` : ''}` };
}

const has = (lib, kind) => Boolean(lib.loaded && lib.loaded.has(kind));
const notAdded = (label) => ({ refuse: `this needs Scoutbook's ${label}, which has not been added in this session. Tell the leader which report it needs and that it can be added under Settings, "Scoutbook reports". Say nothing about what the Scouts have or lack.` });
/** '2026', '2026-05' or '2026-05-01' -> the first (or last) day it covers; null when it is not a date. */
const dayOf = (v, end) => { const m = /^(\d{4})(?:-(\d{2}))?(?:-(\d{2}))?$/.exec(String(v ?? '').trim()); return m ? `${m[1]}-${m[2] || (end ? '12' : '01')}-${m[3] || (end ? '31' : '01')}` : null; };
const badDate = (v) => ({ refuse: `"${v}" is not a date this tool reads. Use YYYY, YYYY-MM or YYYY-MM-DD.` });
/** Scouts of one patrol, by any part of its name; null when no patrol fits. */
function patrolScouts(lib, name) {
  const want = String(name).trim().toLowerCase().replace(/\s+patrol$/, '');
  const all = lib.select('SELECT scout, patrol FROM members WHERE patrol IS NOT NULL').rows;
  const hit = all.filter(([, p]) => p.toLowerCase().includes(want));
  return hit.length ? hit.map(([s]) => s) : { refuse: `no patrol matches "${name}". The patrols are: ${[...new Set(all.map(([, p]) => p))].join('; ')}.` };
}

const ROSTER_COLS = {
  'working on': "COALESCE(r.rank, '-') AS working_on",
  patrol: 'm.patrol',
  grade: 'm.grade',
  'date joined': 'm.date_joined',
  swim: "CASE WHEN m.swim IS NULL THEN 'none recorded' WHEN m.swim_date IS NULL THEN m.swim || ' (no test date)' ELSE m.swim END AS swim_level, m.swim_date",
  'order of the arrow': "CASE m.oa_member WHEN 1 THEN 'yes' ELSE 'no' END AS order_of_the_arrow, m.oa_ordeal, m.oa_brotherhood, m.oa_vigil",
};
const ROSTER_ALIAS = { patrol: 'patrol', grade: 'grade', 'date joined': 'date joined', 'join date': 'date joined', joined: 'date joined', swim: 'swim', 'swim test': 'swim', 'swim level': 'swim', 'swim classification': 'swim', 'order of the arrow': 'order of the arrow', oa: 'order of the arrow' };

function roster(lib, a = {}) {
  const where = [], params = [], notes = [];
  const only = ranksIn(a.current_rank);
  if (only.length) { where.push(`s.current_rank IN (${placeholders(only.length)})`); params.push(...only); }
  const ex = ranksIn(a.exclude_current_rank);
  if (ex.length) { where.push(`(s.current_rank IS NULL OR s.current_rank NOT IN (${placeholders(ex.length)}))`); params.push(...ex); }
  const more = has(lib, 'members');
  if (!more && ['patrol', 'joined_from', 'joined_to', 'oa_member', 'missing'].some((k) => a[k] !== undefined && a[k] !== '')) return notAdded('Scout/Members Export');
  if (more) {
    if (a.patrol) { const p = patrolScouts(lib, a.patrol); if (p.refuse) return p; where.push(`s.scout IN (${placeholders(p.length)})`); params.push(...p); }
    for (const [k, op, end] of [['joined_from', '>=', false], ['joined_to', '<=', true]]) if (a[k]) { const d = dayOf(a[k], end); if (!d) return badDate(a[k]); where.push(`m.date_joined ${op} ?`); params.push(d); }
    if (a.missing) {
      const field = { 'date joined': 'm.date_joined', 'join date': 'm.date_joined', patrol: 'm.patrol', 'swim test': 'm.swim_date', swim: 'm.swim_date', grade: 'm.grade' }[String(a.missing).trim().toLowerCase().replace(/_/g, ' ')];
      if (!field) return { refuse: `"${a.missing}" is not a field this tool checks. Use one of: date joined, patrol, swim test, grade.` };
      where.push(`m.scout IS NOT NULL AND (${field} IS NULL OR ${field} = '')`); // not in the export at all is not "nothing entered"
      const absent = lib.select('SELECT s.scout FROM scouts s LEFT JOIN members m ON m.scout = s.scout WHERE m.scout IS NULL ORDER BY CAST(SUBSTR(s.scout, 2) AS INT)').rows.map((x) => x[0]);
      if (absent.length) notes.push(`Not in the Scout/Members Export at all, so not checked: ${absent.join(', ')}.`);
    }
    if (a.oa_member !== undefined && a.oa_member !== '') { where.push('COALESCE(m.oa_member, 0) = ?'); params.push(/^(true|1|yes)$/i.test(String(a.oa_member)) ? 1 : 0); }
  }
  // Columns (leader, 2026-12-22: a pointed question gets a pointed answer). The model sees every column; the leader's table
  // starts with code, current rank and the columns of the filters used, and the rest open with "Show all columns" (lead).
  const lead = new Set();
  if (more) {
    if (a.patrol) lead.add('patrol');
    if (a.joined_from || a.joined_to) lead.add('date joined');
    if (a.oa_member !== undefined && a.oa_member !== '') lead.add('order of the arrow');
    if (a.missing) lead.add(ROSTER_ALIAS[String(a.missing).trim().toLowerCase().replace(/_/g, ' ')]);
    const blank = lib.select('SELECT scout FROM members WHERE date_joined IS NULL ORDER BY CAST(SUBSTR(scout, 2) AS INT)').rows.map((x) => x[0]);
    if (blank.length) notes.push(`No Date Joined is entered in Scoutbook for ${blank.join(', ')}${a.joined_from || a.joined_to ? ', so they cannot be placed by date and are left out' : ''}.`);
    notes.push('swim_level is what Scoutbook holds; without a test date it may never have been tested, and it does not replace a current swim check before aquatics.');
    notes.push('date_joined is the date entered in Scoutbook for this unit; it is typed in by leaders and is not total years in Scouting.');
  }
  const offered = Object.keys(ROSTER_COLS).filter((c) => more || c === 'working on');
  const order = [...offered.filter((c) => lead.has(c)), ...offered.filter((c) => !lead.has(c))];
  const cols = order.map((c) => `, ${ROSTER_COLS[c]}`).join('');
  const r = lib.select(`SELECT s.scout, COALESCE(s.current_rank, 'no rank yet') AS current_rank${cols} FROM scouts s
    LEFT JOIN rank_readiness r ON r.scout = s.scout AND r.is_next_rank = 1${more ? ' LEFT JOIN members m ON m.scout = s.scout' : ''}${where.length ? ` WHERE ${where.join(' AND ')}` : ''} ORDER BY CAST(SUBSTR(s.scout, 2) AS INT)`, params);
  const width = (c) => ROSTER_COLS[c].split(/,(?![^(]*\))/).length; // SQL columns in a group (swim: 2, OA: 4)
  const leadCols = 2 + [...lead].reduce((n, c) => n + width(c), 0);
  return { ...r, title: `Troop roster${a.patrol ? ` (patrol: ${a.patrol})` : ''}${a.missing ? ` (no ${a.missing} entered in Scoutbook)` : ''}`, lead: leadCols, ...(notes.length ? { note: notes.join(' ') } : {}) };
}

const MEASURES = { 'camping nights': 'camping_nights', 'camping days': 'camping_days', 'frost points': 'frost_points', 'service hours': 'service_hours', 'conservation hours': 'conservation_hours', 'hiking miles': 'hiking_miles' };
const LOG_OF = { camping_nights: 'camping', camping_days: 'camping', frost_points: 'camping', service_hours: 'service', conservation_hours: 'conservation', hiking_miles: 'hiking' };
/** Camping, service, conservation and hiking totals from Scoutbook's Activity Log, per Scout or per patrol. */
function activityTotals(lib, a = {}) {
  if (!has(lib, 'activities')) return notAdded('Activity Log Export');
  const key = String(a.measure || '').trim().toLowerCase().replace(/_/g, ' ');
  if (key && !MEASURES[key]) return { refuse: `"${a.measure}" is not a measure. Use one of: ${Object.keys(MEASURES).join(', ')}; or leave it out for all of them.` };
  const join = ["x.scout = s.scout"], jp = [], where = [], wp = [];
  for (const [k, op, end] of [['from_date', '>=', false], ['to_date', '<=', true]]) if (a[k]) { const d = dayOf(a[k], end); if (!d) return badDate(a[k]); join.push(`x.start_date ${op} ?`); jp.push(d); }
  const only = ranksIn(a.current_rank), ex = ranksIn(a.exclude_current_rank);
  if (only.length) { where.push(`s.current_rank IN (${placeholders(only.length)})`); wp.push(...only); }
  if (ex.length) { where.push(`(s.current_rank IS NULL OR s.current_rank NOT IN (${placeholders(ex.length)}))`); wp.push(...ex); }
  const scouts = list(a.scouts).filter((c) => /^S\d{1,3}$/.test(c));
  if (scouts.length) { where.push(`s.scout IN (${placeholders(scouts.length)})`); wp.push(...scouts); }
  const byPatrol = /patrol/i.test(String(a.group_by || ''));
  if ((a.patrol || byPatrol) && !has(lib, 'members')) return notAdded('Scout/Members Export');
  if (a.patrol) { const p = patrolScouts(lib, a.patrol); if (p.refuse) return p; where.push(`s.scout IN (${placeholders(p.length)})`); wp.push(...p); }
  const sum = (col, log) => `ROUND(SUM(CASE WHEN x.log = '${log}' THEN x.${col} ELSE 0 END), 2)`;
  const cols = { camping_nights: sum('nights', 'camping'), camping_days: sum('days', 'camping'), frost_points: sum('frost_points', 'camping'), service_hours: sum('hours', 'service'), conservation_hours: sum('hours', 'conservation'), hiking_miles: sum('miles', 'hiking') };
  const shown = key ? [MEASURES[key]] : Object.keys(cols);
  const rank = shown[0], least = Number(a.at_least);
  const most = Number(a.at_most), given = (v) => v !== undefined && v !== '' && v !== null;
  const bounded = given(a.at_least) && Number.isFinite(least), capped = given(a.at_most) && Number.isFinite(most);
  if ((bounded || capped) && !key) return { refuse: `at_least and at_most need a measure: ${Object.keys(MEASURES).join(', ')}.` };
  const having = [...(bounded ? [`${cols[rank]} >= ?`] : []), ...(capped ? [`${cols[rank]} <= ?`] : [])];
  const order = key || /most|desc|least|asc/i.test(String(a.order || '')) ? `${cols[rank]} ${/least|asc/i.test(String(a.order || '')) ? 'ASC' : 'DESC'}, ` : '';
  const limit = Number(a.limit) > 0 ? ` LIMIT ${Math.floor(Number(a.limit))}` : '';
  const members = has(lib, 'members') ? ' LEFT JOIN members m ON m.scout = s.scout' : '';
  const group = byPatrol ? "COALESCE(m.patrol, 'no patrol')" : 's.scout';
  const r = lib.select(`SELECT ${byPatrol ? `${group} AS patrol, COUNT(DISTINCT s.scout) AS scouts` : "s.scout, COALESCE(s.current_rank, 'no rank yet') AS current_rank"}, ${shown.map((c) => `${cols[c]} AS ${c}`).join(', ')}, COALESCE(SUM(${key ? `CASE WHEN x.log = '${LOG_OF[MEASURES[key]]}' THEN x.repeated ELSE 0 END` : 'x.repeated'}), 0) AS repeated_entries
    FROM scouts s${members} LEFT JOIN activities x ON ${join.join(' AND ')}${where.length ? ` WHERE ${where.join(' AND ')}` : ''} GROUP BY ${group}${having.length ? ` HAVING ${having.join(' AND ')}` : ''} ORDER BY ${order}${byPatrol ? group : 'CAST(SUBSTR(s.scout, 2) AS INT)'}${limit}`, [...jp, ...wp, ...(bounded ? [least] : []), ...(capped ? [most] : [])]);
  const span = a.from_date || a.to_date ? `; activities starting ${a.from_date ? `from ${a.from_date} ` : ''}${a.to_date ? `to ${a.to_date}` : ''}`.trimEnd() : '';
  return { ...r, title: `${key || 'Activity totals'} from the Activity Log, per ${byPatrol ? 'patrol' : 'Scout'}${bounded ? ` (at least ${least})` : ''}${capped ? (most === 0 ? ' (none logged)' : ` (at most ${most})`) : ''}${a.patrol ? ` (patrol: ${a.patrol})` : ''}${span}`,
    note: '0 means nothing is logged in Scoutbook, not that the Scout did nothing. Conservation hours are logged separately from service hours and are not added to them. repeated_entries = exact repeats of another entry of the same Scout; Scoutbook counts them in its totals, so they are counted here too, and the leader may want to check them. These are all logged nights, not the nights a requirement or Order of the Arrow would accept.' };
}

export const UNIT_TOOLS = {
  troop_roster: roster,
  advancement_status: advancementStatus,
  requirement_status: requirementStatus,
  rank_progress: rankProgress,
  court_of_honor: courtOfHonor,
  counts,
  eagle_progress: eagleProgress,
  activity_totals: activityTotals,
};

const SHOW_MODEL_ROWS = 60;
const SHOW_MODEL_CHARS = 12000; // same cap as a raw query; the leader's table always has every row
// Settings that narrow a result. When a result comes back empty, each is tried alone without it, so the model (and the
// leader) can see which setting emptied it instead of reading "no rows" as "no Scouts".
const NARROWING = ['exclude_current_rank', 'current_rank', 'scouts', 'status', 'next_step', 'requirement', 'min_percent', 'with_progress_only', 'eagle_required', 'scouts_exactly', 'min_items', 'min_slots', 'patrol', 'joined_from', 'joined_to', 'oa_member', 'from_date', 'to_date', 'at_least', 'at_most', 'missing'];
const RANK_SCOPED = new Set(['advancement_status', 'rank_progress', 'troop_roster', 'eagle_progress', 'activity_totals']);

/** Which Scouts a result covers, said plainly in its title (so a reply cannot claim a filter that was not applied). */
function scopeOf(name, a) {
  if (!RANK_SCOPED.has(name)) return '';
  const only = list(a.scouts).filter((c) => /^S\d{1,3}$/.test(c));
  if (only.length) return `only ${only.join(', ')}`;
  const ex = ranksIn(a.exclude_current_rank), inc = ranksIn(a.current_rank);
  if (ex.length === RANKS.length) return 'every rank left out, so no Scout can match';
  if (inc.length) return `only Scouts holding ${inc.join(', ')}`;
  if (ex.length) return `Scouts of every rank except ${ex.join(', ')}`;
  return 'Scouts of every rank, Eagle included';
}

/** Run one tool. Returns { n, result, text }: the whole result for the leader's table and a capped text for the model. */
export function runUnitTool(lib, name, args, n) {
  const fn = UNIT_TOOLS[name];
  if (!fn) return null;
  const a = args || {};
  // A filter that leaves out every rank can match no Scout: refuse it rather than return "0 rows", which reads as an
  // answer (core run 2026-12-11: "no Scouts are waiting for a conference", from a call that excluded every rank).
  if (ranksIn(a.exclude_current_rank).length === RANKS.length)
    return { n: n - 1, result: null, text: `Not run: exclude_current_rank lists every rank (${a.exclude_current_rank}), so no Scout could match. Leave out only the ranks the question leaves out (for example Eagle), or leave the setting out.` };
  const run = (x) => { try { return fn(lib, x); } catch (e) { return { columns: [], rows: [], note: `This lookup failed (${String(e.message || e).slice(0, 120)}). Try different parameters.` }; } };
  const result = run(a);
  if (result.refuse) return { n: n - 1, result: null, text: `Not run: ${result.refuse}` };
  // Asked for, or shown: the Eagle rank comes with the leader's rule, also when no row matched.
  if (name === 'eagle_progress' || [a.item, ...list(a.items)].some((x) => /\beagle\b(?!.*\bpalm)/i.test(String(x || ''))) || showsEagle(result.columns, result.rows))
    result.note = `${result.note ? `${result.note} ` : ''}${EAGLE_NOTE}`;
  const scope = scopeOf(name, a);
  if (scope) result.title = `${result.title || name}; ${scope}`;
  if (!result.rows.length && result.columns.length) {
    const without = NARROWING.filter((k) => a[k] !== undefined && a[k] !== '' && a[k] !== false)
      .map((k) => { const x = { ...a }; delete x[k]; return `without ${k} (${JSON.stringify(a[k])}): ${run(x).rows.length} row(s)`; });
    if (without.length) result.note = `${result.note ? `${result.note} ` : ''}No rows match all these settings together. To show which setting empties it, each was left out in turn (those rows do not fit what was asked; never report them as the answer): ${without.join('; ')}.`;
  }
  const head = `RESULT ${n}: ${result.title || name} (${result.rows.length} row(s))`;
  let shown = 0, chars = 0;
  const lines = [];
  // A row longer than its share of the cap is cut short rather than hiding every row (held-out H4, 2026-12-11: each
  // Scout's row of every award ran ~15,000 characters, so the model was shown none of the 26 Scouts).
  const perRow = Math.max(300, Math.floor(SHOW_MODEL_CHARS / Math.max(1, Math.min(result.rows.length, SHOW_MODEL_ROWS))) - 2);
  let cut = 0;
  for (const r of result.rows.slice(0, SHOW_MODEL_ROWS)) {
    let line = r.map((v) => (v === null ? '' : String(v))).join('\t');
    if (line.length > perRow) { line = `${line.slice(0, perRow - 1)}…`; cut++; }
    if (chars + line.length > SHOW_MODEL_CHARS) break;
    lines.push(line); chars += line.length + 1; shown++;
  }
  const body = result.columns.length ? [result.columns.join('\t'), ...lines].join('\n') : '';
  const more = (cut ? `\n(${cut} row(s) cut short here (…) to fit; the leader's table has them whole. Narrow the settings (a status, an item) to see them in full.)` : '')
    + (result.rows.length > shown ? `\n(${result.rows.length - shown} more row(s) are in the leader's table; they are not shown to you. Narrow the settings to see them.)` : '');
  const how = result.rows.length ? `\nTo show the leader this table, put [[result ${n}]] in your reply. Place it only if its rows are the answer; if it also holds rows that are not (other statuses, Scouts you are not naming), call the tool again with settings that keep only the answer, and place that result.` : '';
  return { n, result, text: `${head}${result.note ? `\n${result.note}` : ''}${body ? `\n${body}` : ''}${more}${how}` };
}

/** Replace [[result n]] markers in a reply with Markdown tables of the kept results (codes; names restored on screen).
 *  [[result n: S3, S6]] draws only those Scouts' rows and says how many rows were left out. */
export function placeResults(reply, results) {
  const esc = (v) => String(v === null || v === undefined ? '' : v).replace(/\|/g, '/').replace(/\n/g, ' ');
  const table = (r) => {
    if (!r || !r.columns.length) return '';
    if (!r.rows.length) return '_(no rows)_';
    // Columns after the first r.lead are marked "---+": the side panel shows them with "Show all columns".
    const lead = Number.isInteger(r.lead) && r.lead > 0 ? r.lead : r.columns.length;
    return [`| ${r.columns.map((c) => esc(c).replace(/_/g, ' ')).join(' | ')} |`, `|${r.columns.map((_, k) => (k < lead ? '---' : '---+')).join('|')}|`, ...r.rows.map((row) => `| ${row.map(esc).join(' | ')} |`)].join('\n');
  };
  return String(reply).replace(/\[\[\s*result\s+(\d+)\s*(?::([^\]]*))?\]\]/gi, (m, n, only) => {
    const r = results.get(Number(n));
    if (!r) return m;
    const pick = new Set(String(only || '').match(/\bS\d{1,3}\b/g) || []), at = r.columns.indexOf('scout');
    const rows = pick.size && at >= 0 ? r.rows.filter((row) => pick.has(row[at])) : r.rows;
    if (!rows.length || rows.length === r.rows.length) return `\n${table(r)}\n`; // nothing to pick by: the whole result
    return `\n${table({ ...r, rows })}\n\n_${rows.length} of the ${r.rows.length} rows of this lookup are shown._\n`;
  });
}
