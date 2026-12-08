// Hides people's names before a question goes to /api/interpret, and puts them back in the plan that comes back.
// 1. If the troop roster is already loaded, every Scout's full / first / last name is replaced exactly (any case).
// 2. Anything else that looks like a name (the same detector used for chat) is replaced too, except months, days,
//    seasons, rank names and merit badge names, which the interpreter needs to understand the question.
// The interpreter only ever sees "Person 1", "Person 2"...
import { findCandidates } from '../privacy/heuristics.js';
import { ITEM_WORDS } from './item-words.js';

const KEEP = new Set(`january february march april may june july august september october november december jan feb mar apr jun jul aug sep sept oct nov dec
monday tuesday wednesday thursday friday saturday sunday spring summer fall autumn winter today yesterday tomorrow
scout scouts tenderfoot second class first star life eagle palm bobcat lion tiger wolf bear webelos arrow light
merit badge badges award awards rank ranks troop pack crew ship patrol den scoutbook scoutmaster court honor board review
american national bsa
scoutmasters scoutmasters' cubmaster cubmasters advisor advisors skipper assistant assistants senior junior leader leaders
committee chair chairs chairman chairperson member members counselor counselors coordinator coordinators chaplain
quartermaster scribe historian librarian bugler instructor instructors guide guides aide aides denner chief
conference conferences council councils district districts roundtable commissioner commissioners chartered organization
campout campouts camporee jamboree summer camp
plus cyber chip internet online safety personal awareness protection youth adult adults parent parents guardian guardians
service hours hour nights night camping hiking attendance dues position positions responsibility requirement requirements
order arrow ordeal brotherhood vigil lodge chapter unit units roster export report reports advancement advancements
religious emblem emblems eagle palm bronze gold silver nova supernova outdoor ethics leave trace`.split(/\s+/));
// (2026-12-07: "Scoutmasters Conference" and "Senior Patrol Leader" were masked as "Person 1" before the AI saw them.)
// (2026-12-08 held-out run: "Cyber Chip", "Scoutbook Plus" and a patrol name were masked the same way.)

// A name right before one of these words names a group or an item, not a person: "Flaming Arrows patrol",
// "American Heritage merit badge", "Totin' Chip award".
const GROUP_OR_ITEM_AFTER = String.raw`(?:merit\s+badges?|mbs?\b|awards?\b|patrols?\b|dens?\b|troops?\b|packs?\b|crews?\b|ships?\b|lodges?\b|chapters?\b|districts?\b|councils?\b|camps?\b|requirements?\b|rank\b)`;

const reEscape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * @param text the leader's question
 * @param opts { scouts: [{first,last,name}], badgeNames: string[] }
 * @returns {{ masked: string, restore: (s: string) => string, count: number }}
 */
export function maskForInterpret(text, { scouts = [], badgeNames = [] } = {}) {
  let masked = String(text ?? '');
  const originals = []; // index -> original text
  const keyOf = new Map(); // lowercased original -> placeholder number
  const place = (orig) => {
    const k = orig.toLowerCase();
    if (!keyOf.has(k)) { originals.push(orig); keyOf.set(k, originals.length); }
    return `Person ${keyOf.get(k)}`;
  };
  const replaceWord = (word) => {
    if (!word || word.length < 2) return;
    masked = masked.replace(new RegExp(`(?<![\\p{L}\\p{N}])${reEscape(word)}(?![\\p{L}\\p{N}])`, 'giu'), (m) => place(m));
  };
  // 1) roster names, longest first so "Alex Avery" wins over "Alex"
  const roster = [];
  for (const s of scouts) { if (s.name) roster.push(s.name); if (s.first && s.first.length >= 3) roster.push(s.first); if (s.last && s.last.length >= 3) roster.push(s.last); }
  for (const n of [...new Set(roster)].sort((a, b) => b.length - a.length)) replaceWord(n);
  // 2) anything else that looks like a name
  const badgeWords = new Set(badgeNames.flatMap((b) => String(b).toLowerCase().replace(/[’']/g, '').split(/[^\p{L}\p{N}]+/u).filter(Boolean)));
  // Capitalised name-like words only: lowercase names are caught by the roster step above (the lowercase detector also
  // flags ordinary words like "partway", which the interpreter needs).
  for (const cand of findCandidates(masked, { lowercase: false })) {
    if (/^Person \d+$/.test(cand)) continue;
    if (/^I(?:['’](?:m|ll|d|ve))?$/i.test(cand)) continue; // "I'm", "I'll", "I'd", "I've" are the leader, not a name
    const words = cand.toLowerCase().replace(/[’']/g, '').split(/\s+/);
    if (words.every((w) => KEEP.has(w) || badgeWords.has(w) || ITEM_WORDS.has(w) || w === 'person' || /^\d+$/.test(w))) continue;
    // "American Heritage merit badge", "Flaming Arrows patrol": words right before these name an item or a group.
    if (new RegExp(`${reEscape(cand)}\\s+${GROUP_OR_ITEM_AFTER}`, 'i').test(masked)) continue;
    replaceWord(cand);
  }
  const restore = (s) => String(s).replace(/\bPerson (\d{1,2})\b/g, (m, n) => originals[Number(n) - 1] ?? m);
  // hidden: what was replaced, so the leader can see it (it stays on screen; it is never sent).
  return { masked, restore, count: originals.length, hidden: originals.map((o, i) => ({ placeholder: `Person ${i + 1}`, original: o })) };
}

/** Swap placeholders back in every string of a plan. */
export function restorePlan(plan, restore) {
  const walk = (v) => (typeof v === 'string' ? restore(v) : Array.isArray(v) ? v.map(walk) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)])) : v);
  return walk(plan);
}
