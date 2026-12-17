// More Scoutbook Plus reports for the session library, next to the Advancements Export (docs/SCOUTBOOK-REPORTS.md).
// Pure parsers: CSV text in, rows keyed by BSA Member ID out; db.js turns the ID into the Scout's code.
// Left out on purpose: activity names, locations and notes, counselor names, nicknames (they can name people), and
// everything about adults. Nothing is dropped silently: each parser returns what it could not use.
import { parseCsv } from '../advancement/csv.js';
import { MERIT_BADGES } from './catalog.js';

const clean = (v) => String(v ?? '').replace(/^﻿/, '').trim();
const iso = (mdy) => { const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})/.exec(clean(mdy)); return m ? `${m[3]}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}` : null; };
const num = (v) => { const n = Number(clean(v).replace(/,/g, '')); return Number.isFinite(n) ? n : 0; };
const bool = (v) => (/^true$/i.test(clean(v)) ? 1 : 0);

/** Find the header row (some reports start with title rows) and read cells by column name. */
function table(csv, first, needs) {
  const rows = parseCsv(csv);
  const at = rows.findIndex((r) => clean(r[0]) === first && needs.every((n) => r.some((c) => clean(c) === n)));
  if (at < 0) return null;
  const head = rows[at].map(clean);
  const index = Object.fromEntries(head.map((n, i) => [n, i]).reverse()); // the first of two equal names wins
  return rows.slice(at + 1).map((r) => (n) => clean(r[index[n]]));
}

export const REPORTS = {
  members: { label: 'Scout/Members Export', first: 'UserID', needs: ['BSA Member ID', 'School Grade', 'Patrol Name', 'Date Joined'] },
  activities: { label: 'Activity Log Export', first: 'Log Type', needs: ['BSA Member ID', 'Start Date', 'Nights', 'Hours', 'Miles'] },
  in_progress: { label: 'Merit Badge In-Progress Report', first: 'Member ID', needs: ['Merit Badge', 'Requirements', 'MBC'] },
};

/** Which report a CSV is, by its header: 'members' | 'activities' | 'in_progress' | 'advancements' | null. */
export function reportKind(csv) {
  const head = clean(String(csv).slice(0, 4000));
  if (/^"?BSA Member ID/i.test(head) && /Advancement Type/i.test(head)) return 'advancements';
  return Object.keys(REPORTS).find((k) => table(csv, REPORTS[k].first, REPORTS[k].needs)) || null;
}

/** One row per Scout (the export repeats a Scout for each unit or subunit): the fullest value of each column. */
export function parseMembers(csv) {
  const { first, needs } = REPORTS.members;
  const by = new Map();
  for (const get of table(csv, first, needs) || []) {
    const id = get('BSA Member ID');
    if (!id) continue;
    const row = { patrol: get('Patrol Name'), grade: get('School Grade') === '0' ? '' : get('School Grade'), date_joined: iso(get('Date Joined')), swim: get('Swimming Classification'), swim_date: iso(get('Swimming Classification Date')),
      oa_member: bool(get('OA Member')), oa_active: bool(get('OA Active')), oa_election: iso(get('OA Election Date')), oa_ordeal: iso(get('OA Ordeal Date')), oa_brotherhood: iso(get('OA Brotherhood Date')), oa_vigil: iso(get('OA Vigil Date')) };
    if (!by.has(id)) { by.set(id, row); continue; }
    const had = by.get(id);
    for (const [k, v] of Object.entries(row)) {
      if (k === 'patrol' && v && had.patrol && !had.patrol.split(' / ').includes(v)) had.patrol += ` / ${v}`; // two patrols: show both
      else if (k === 'date_joined' && v && had[k]) had[k] = v < had[k] ? v : had[k]; // joined: the earliest
      else if (!had[k]) had[k] = v;
    }
  }
  return by;
}

const LOGS = { 'Camping Log': 'camping', 'Service Log': 'service', 'Conservation Service Log': 'conservation', 'Hiking Log': 'hiking' };
/** One row per person and activity. `repeat` = 1 for an exact repeat of an earlier row (Scoutbook counts those too). */
export function parseActivities(csv) {
  const { first, needs } = REPORTS.activities;
  const seen = new Set(), rows = [], otherLogs = new Set();
  for (const get of table(csv, first, needs) || []) {
    const id = get('BSA Member ID'), type = get('Log Type');
    if (!/^\d+$/.test(id)) continue; // footnotes
    if (!LOGS[type]) { otherLogs.add(type); continue; }
    const key = [type, id, get('Start Date'), get('End Date'), get('Hours'), get('Nights'), get('Days'), get('Frost Points'), get('Miles'), get('Unit'), get('Name')].join('|');
    rows.push({ id, log: LOGS[type], start: iso(get('Start Date')), end: iso(get('End Date')), hours: num(get('Hours')), nights: num(get('Nights')), days: num(get('Days')), frost: num(get('Frost Points')), miles: num(get('Miles')), repeat: seen.has(key) ? 1 : 0 });
    seen.add(key);
  }
  return { rows, otherLogs: [...otherLogs] };
}

const badgeWords = (s) => clean(s).replace(/\(\d{4}\)/g, '').toLowerCase().replace(/[^a-z ]+/g, ' ').split(/\s+/).filter((w) => w && !['and', 'the', 'of', 'in', 'ai'].includes(w));
const CATALOG = MERIT_BADGES.map((b) => ({ name: b.name, words: badgeWords(b.name) }));
const inOrder = (short, word) => { let i = 0; for (const ch of word) if (ch === short[i]) i++; return i === short.length; };
const shortFor = (a, w) => w.startsWith(a) || (a.length >= 3 && a[0] === w[0] && inOrder(a, w)); // "mgmt" for "management"
/** The official badge a shortened name means ("Personal Mgmt. (2019)"), or null when none or more than one fits. */
export function badgeFor(name) {
  const w = badgeWords(name);
  if (!w.length) return null;
  const exact = CATALOG.filter((b) => b.words.join(' ') === w.join(' '));
  if (exact.length) return exact[0].name;
  const fits = (b) => w.every((x, i) => b.words[i] && shortFor(x, b.words[i]));
  const same = CATALOG.filter((b) => b.words.length === w.length && fits(b));
  if (same.length) return same.length === 1 ? same[0].name : null;
  const longer = w.length > 1 ? CATALOG.filter((b) => b.words.length > w.length && fits(b)) : []; // "Reptile and Amph."
  return longer.length === 1 ? longer[0].name : null;
}

export function parseInProgress(csv) {
  const { first, needs } = REPORTS.in_progress;
  const rows = [], unknown = new Set();
  for (const get of table(csv, first, needs) || []) {
    const id = get('Member ID'), name = get('Merit Badge');
    if (!/^\d+$/.test(id) || !name) continue;
    const item = badgeFor(name);
    if (item) rows.push({ id, item, counselor: get('MBC') ? 1 : 0 }); else unknown.add(name);
  }
  return { rows, unknown: [...unknown] };
}
