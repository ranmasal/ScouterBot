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
