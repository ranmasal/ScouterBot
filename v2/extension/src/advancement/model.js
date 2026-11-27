// Turns the Scoutbook Plus "Advancements Export" CSV into a per-Scout model. Pure functions, no browser APIs.
// The export lists COMPLETED items only (one row per rank, requirement, merit badge or award), so "still needs X"
// means: no row for X, and the Scout does not already hold that rank (or a higher one).
import { parseCsv } from './csv.js';

// Scouts BSA ladder, lowest first. `rank` = Advancement value on "Rank" rows; `reqType` = Advancement Type of its requirement rows.
export const SB_RANKS = [
  { key: 'scout', label: 'Scout', rank: 'Scout Rank', reqType: 'Scout Rank Requirements' },
  { key: 'tenderfoot', label: 'Tenderfoot', rank: 'Tenderfoot Rank', reqType: 'Tenderfoot Rank Requirements' },
  { key: 'second class', label: 'Second Class', rank: 'Second Class Rank', reqType: 'Second Class Rank Requirements' },
  { key: 'first class', label: 'First Class', rank: 'First Class Rank', reqType: 'First Class Rank Requirements' },
  { key: 'star', label: 'Star', rank: 'Star Scout Rank', reqType: 'Star Scout Rank Requirements' },
  { key: 'life', label: 'Life', rank: 'Life Scout Rank', reqType: 'Life Scout Rank Requirements' },
  { key: 'eagle', label: 'Eagle', rank: 'Eagle Scout Rank', reqType: 'Eagle Scout Rank Requirements' },
];

const REQUIRED_COLUMNS = ['BSA Member ID', 'First Name', 'Last Name', 'Advancement Type', 'Advancement', 'Version', 'Date Completed', 'Approved'];

/** "5a." / " 5A " -> "5a"; "" stays "". */
export const normReq = (s) => String(s ?? '').trim().toLowerCase().replace(/\.$/, '');
const normName = (s) => String(s ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
/** "First Aid MB" -> "first aid" */
export const mbKey = (s) => normName(s).replace(/\s+mb$/, '').replace(/\s+merit badge$/, '');

export class ExportFormatError extends Error {}

/**
 * @returns {{ scouts: Scout[], meritBadges: Map<string,string>, reqVersions: Map<string,string> }}
 * Scout = { id, first, last, name, items: Item[], rankIndex: number }  (rankIndex = highest SB_RANKS index held, -1 none)
 * Item  = { type, adv, req, version, date, approved }
 */
export function buildModel(csvText) {
  const rows = parseCsv(csvText);
  if (!rows.length) throw new ExportFormatError('empty');
  const header = rows[0].map((h) => h.trim());
  const col = Object.fromEntries(REQUIRED_COLUMNS.map((c) => [c, header.indexOf(c)]));
  const missing = REQUIRED_COLUMNS.filter((c) => col[c] < 0);
  if (missing.length) throw new ExportFormatError(`missing columns: ${missing.join(', ')}`);
  const awardedCol = header.indexOf('Awarded'); // optional: only needed for "needs awarding"

  const byId = new Map();
  const meritBadges = new Map(); // key -> display name ("First Aid")
  const reqVersions = new Map(); // reqType -> newest version seen
  for (const r of rows.slice(1)) {
    if (r.length < header.length) continue; // blank trailing line
    const id = r[col['BSA Member ID']].trim();
    if (!id) continue;
    let s = byId.get(id);
    if (!s) {
      const first = r[col['First Name']].trim();
      const last = r[col['Last Name']].trim();
      s = { id, first, last, name: `${first} ${last}`.trim(), items: [], rankIndex: -1 };
      byId.set(id, s);
    }
    const item = {
      type: r[col['Advancement Type']].trim(),
      adv: r[col['Advancement']].trim(),
      version: r[col['Version']].trim(),
      date: r[col['Date Completed']].trim(),
      approved: /^true$/i.test(r[col['Approved']].trim()),
      awarded: awardedCol >= 0 && /^true$/i.test(String(r[awardedCol] ?? '').trim()),
    };
    item.req = normReq(item.adv);
    s.items.push(item);
    if (item.type === 'Rank') {
      const i = SB_RANKS.findIndex((k) => k.rank === item.adv);
      if (i > s.rankIndex) s.rankIndex = i;
    }
    if (item.type === 'Merit Badges') meritBadges.set(mbKey(item.adv), item.adv.replace(/\s+MB$/, ''));
    if (/Requirements$/.test(item.type) && item.version) {
      const v = reqVersions.get(item.type);
      if (!v || item.version > v) reqVersions.set(item.type, item.version);
    }
  }
  const scouts = [...byId.values()].sort((a, b) => a.last.localeCompare(b.last) || a.first.localeCompare(b.first));
  return { scouts, meritBadges, reqVersions };
}

export const rankLabel = (s) => (s.rankIndex >= 0 ? SB_RANKS[s.rankIndex].label : 'no Scouts BSA rank yet');

const find = (s, pred) => s.items.find(pred);

/** Requirement of a rank: who has it recorded, who has it but unapproved, who still needs it. */
export function rankRequirementStatus(model, rankIdx, req) {
  const R = SB_RANKS[rankIdx];
  const want = normReq(req);
  const done = [], unapproved = [], need = [];
  for (const s of model.scouts) {
    if (s.rankIndex >= rankIdx) { done.push({ s, via: 'rank' }); continue; }
    const it = find(s, (i) => i.type === R.reqType && i.req === want);
    if (!it) need.push({ s });
    else if (!it.approved) unapproved.push({ s, item: it });
    else done.push({ s, item: it });
  }
  const known = model.scouts.some((s) => s.items.some((i) => i.type === R.reqType && i.req === want));
  return { done, unapproved, need, known };
}

/** Rank itself: who holds it (or higher) and who does not. */
export function rankStatus(model, rankIdx) {
  const has = [], need = [];
  for (const s of model.scouts) (s.rankIndex >= rankIdx ? has : need).push({ s });
  return { has, need };
}

/** Merit badge earned or not. */
export function meritBadgeStatus(model, key) {
  const has = [], unapproved = [], need = [];
  for (const s of model.scouts) {
    const it = find(s, (i) => i.type === 'Merit Badges' && mbKey(i.adv) === key);
    if (!it) need.push({ s });
    else if (!it.approved) unapproved.push({ s, item: it });
    else has.push({ s, item: it });
  }
  return { has, unapproved, need };
}

/** One requirement of a merit badge; Scouts who already earned the badge count as done. */
export function meritBadgeRequirementStatus(model, key, req) {
  const display = model.meritBadges.get(key);
  const reqType = `${display} Merit Badge Requirements`;
  const want = normReq(req);
  const done = [], unapproved = [], need = [];
  for (const s of model.scouts) {
    if (find(s, (i) => i.type === 'Merit Badges' && mbKey(i.adv) === key)) { done.push({ s, via: 'badge' }); continue; }
    const it = find(s, (i) => i.type === reqType && i.req === want);
    if (!it) need.push({ s });
    else if (!it.approved) unapproved.push({ s, item: it });
    else done.push({ s, item: it });
  }
  const known = model.scouts.some((s) => s.items.some((i) => i.type === reqType && i.req === want));
  return { done, unapproved, need, known };
}

// ---------------------------------------------------------------------------------------------------------------
// Court of Honor list, one Scout's remaining requirements, and who is ready for review.
import { RANK_REQS } from './rank-reqs.js';

export const FINAL_STEP = /scoutmaster conference|board of review/i;
const AWARDABLE = { Rank: 'Ranks', 'Merit Badges': 'Merit badges', Awards: 'Awards' };

/** Approved but not yet awarded ranks, merit badges and awards, grouped by item. */
export function needsAwarding(model) {
  const groups = new Map(); // "type|adv" -> {type, adv, scouts}
  for (const s of model.scouts) {
    for (const i of s.items) {
      if (!AWARDABLE[i.type] || !i.approved || i.awarded) continue;
      const k = `${i.type}|${i.adv}`;
      if (!groups.has(k)) groups.set(k, { type: i.type, label: AWARDABLE[i.type], adv: i.adv, scouts: [] });
      groups.get(k).scouts.push(s);
    }
  }
  const order = Object.keys(AWARDABLE);
  return [...groups.values()].sort((a, b) => order.indexOf(a.type) - order.indexOf(b.type) || a.adv.localeCompare(b.adv));
}

/**
 * Requirements a Scout has not recorded for a rank (newest requirement version).
 * @returns {{rank, version, missing:{n,short}[], unapproved:{n,short}[], held:boolean, otherVersion:string|null}}
 */
export function scoutRemaining(model, scout, rankIdx) {
  const R = SB_RANKS[rankIdx];
  const def = RANK_REQS[R.reqType];
  const held = scout.rankIndex >= rankIdx;
  if (!def) return { rank: R, version: null, missing: [], unapproved: [], held, otherVersion: null };
  const rows = scout.items.filter((i) => i.type === R.reqType);
  const done = new Map(rows.map((i) => [i.req, i]));
  const missing = [], unapproved = [];
  for (const q of def.reqs) {
    const it = done.get(q.n);
    if (!it) missing.push(q);
    else if (!it.approved) unapproved.push(q);
  }
  const versions = [...new Set(rows.map((i) => i.version).filter(Boolean))];
  const otherVersion = versions.length && !versions.includes(def.version) ? versions.join(', ') : null;
  return { rank: R, version: def.version, missing: held ? [] : missing, unapproved: held ? [] : unapproved, held, otherVersion };
}

/** Next rank for each Scout; "ready" = only the Scoutmaster conference / board of review left; "close" = 1-2 others left. */
export function reviewReadiness(model, { closeWithin = 2 } = {}) {
  const ready = [], close = [];
  for (const s of model.scouts) {
    const next = s.rankIndex + 1;
    if (next >= SB_RANKS.length) continue;
    const r = scoutRemaining(model, s, next);
    if (!r.version) continue;
    const other = r.missing.filter((q) => !FINAL_STEP.test(q.short));
    const finals = r.missing.filter((q) => FINAL_STEP.test(q.short));
    if (!other.length && finals.length) ready.push({ s, rank: r.rank, finals, otherVersion: r.otherVersion });
    else if (other.length && other.length <= closeWithin) close.push({ s, rank: r.rank, other, otherVersion: r.otherVersion });
  }
  return { ready, close };
}

/** Find a Scout named in free text: full name, then a unique first or last name. Returns {scout} | {ambiguous} | null. */
export function findScout(model, text) {
  const t = ` ${String(text).toLowerCase().replace(/[^a-z0-9' -]+/g, ' ').replace(/\s+/g, ' ')} `;
  const has = (w) => w && t.includes(` ${w.toLowerCase()} `);
  const full = model.scouts.filter((s) => s.first && s.last && has(`${s.first} ${s.last}`));
  if (full.length === 1) return { scout: full[0] };
  if (full.length > 1) return { ambiguous: full };
  for (const key of ['first', 'last']) {
    const m = model.scouts.filter((s) => has(s[key]));
    if (m.length === 1) return { scout: m[0] };
    if (m.length > 1) return { ambiguous: m };
  }
  return null;
}

/** Scouts who have some requirements of a merit badge recorded but have not earned it (partials). */
export function meritBadgeInProgress(model, key) {
  const display = model.meritBadges.get(key) || key;
  const reqType = `${display} Merit Badge Requirements`;
  const started = [];
  let notStarted = 0;
  for (const s of model.scouts) {
    if (s.items.some((i) => i.type === 'Merit Badges' && mbKey(i.adv) === key)) continue; // earned (or marked complete)
    const rows = s.items.filter((i) => i.type === reqType && i.req);
    if (!rows.length) { notStarted++; continue; }
    const reqs = [...new Set(rows.map((i) => i.req))].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
    const last = rows.map((i) => i.date).sort((a, b) => Date.parse(b) - Date.parse(a))[0];
    started.push({ s, reqs, last, unapproved: rows.filter((i) => !i.approved).length });
  }
  return { started, notStarted };
}

/**
 * Where every Scout who has touched a merit badge stands:
 *  awarded            - badge approved and awarded
 *  approvedNotAwarded - approved by the leader, not yet presented
 *  awaitingApproval   - badge marked complete, not yet leader-approved
 *  unfinished         - some requirements recorded, badge not complete
 */
export function meritBadgeBreakdown(model, key) {
  const out = { awarded: [], approvedNotAwarded: [], awaitingApproval: [], unfinished: [] };
  const partial = meritBadgeInProgress(model, key);
  out.unfinished = partial.started;
  for (const s of model.scouts) {
    const it = s.items.find((i) => i.type === 'Merit Badges' && mbKey(i.adv) === key);
    if (!it) continue;
    const e = { s, item: it };
    if (!it.approved) out.awaitingApproval.push(e);
    else if (it.awarded) out.awarded.push(e);
    else out.approvedNotAwarded.push(e);
  }
  return out;
}

/** Troop-wide merit badge counts. Completed = a "Merit Badges" row (approved or waiting for approval). */
export function meritBadgeSummary(model) {
  const byBadge = new Map(); // key -> {name, scouts: Set}
  const byScout = new Map(); // scout -> count
  for (const s of model.scouts) {
    const seen = new Set();
    for (const i of s.items) {
      if (i.type !== 'Merit Badges') continue;
      const k = mbKey(i.adv);
      if (seen.has(k)) continue;
      seen.add(k);
      if (!byBadge.has(k)) byBadge.set(k, { name: model.meritBadges.get(k) || i.adv, scouts: [] });
      byBadge.get(k).scouts.push(s);
    }
    byScout.set(s, seen.size);
  }
  const badges = [...byBadge.values()].map((b) => ({ name: b.name, count: b.scouts.length, scouts: b.scouts }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
  const scouts = [...byScout].map(([s, count]) => ({ s, count })).sort((a, b) => b.count - a.count || a.s.last.localeCompare(b.s.last));
  const total = badges.reduce((a, b) => a + b.count, 0);
  return { badges, scouts, total };
}

/**
 * Everything started but not finished: requirement rows recorded, the item itself not completed.
 * Merit badges ("X Merit Badge Requirements"), awards ("X Award Requirements") and Scouts BSA ranks above the Scout's
 * current rank. Retired items and Cub Scout ranks are skipped (old Cub records would otherwise clutter the list).
 * @returns [{ s, kind: 'merit_badge'|'award'|'rank', name, reqs: string[], last: 'MM/DD/YYYY', unapproved: number }]
 */
export function inProgressItems(model, { of = null, scout = null } = {}) {
  const norm = (x) => String(x).toLowerCase().replace(/[’']/g, '').replace(/\baward\b/g, '').replace(/\s+/g, ' ').trim();
  const out = [];
  for (const s of model.scouts) {
    if (scout && s !== scout) continue;
    const doneMb = new Set(s.items.filter((i) => i.type === 'Merit Badges').map((i) => mbKey(i.adv)));
    const doneAward = s.items.filter((i) => i.type === 'Awards').map((i) => norm(i.adv));
    const groups = new Map(); // "kind|name" -> rows
    for (const i of s.items) {
      let kind = null, name = null;
      let m;
      if ((m = /^(.*) Merit Badge Requirements$/.exec(i.type))) {
        kind = 'merit_badge'; name = m[1];
        if (doneMb.has(mbKey(name))) continue;
      } else if ((m = /^(.*) Award Requirements$/.exec(i.type))) {
        kind = 'award'; name = m[1];
        const n = norm(name);
        if (doneAward.some((a) => a === n || a.startsWith(n) || n.startsWith(a))) continue;
      } else if ((m = /^(.*) Requirements$/.exec(i.type))) {
        const idx = SB_RANKS.findIndex((r) => r.reqType === i.type);
        if (idx < 0 || s.rankIndex >= idx) continue; // Cub ranks and ranks already held
        kind = 'rank'; name = SB_RANKS[idx].label;
      } else continue;
      if (/retired/i.test(name) || (of && of !== kind)) continue;
      const k = `${kind}|${name}`;
      if (!groups.has(k)) groups.set(k, { s, kind, name, rows: [] });
      groups.get(k).rows.push(i);
    }
    for (const g of groups.values()) {
      const reqs = [...new Set(g.rows.map((i) => i.req).filter(Boolean))];
      const last = g.rows.map((i) => i.date).sort((a, b) => Date.parse(b) - Date.parse(a))[0];
      out.push({ s: g.s, kind: g.kind, name: g.name.replace(/\s+Award$/, ' Award'), reqs, last, unapproved: g.rows.filter((i) => !i.approved).length });
    }
  }
  return out;
}
