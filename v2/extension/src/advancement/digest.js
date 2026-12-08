// D32: anonymized troop digest for /api/troop, so the AI can reason over the troop's records.
// Every Scout becomes a code (S1, S2, ...). Names, member IDs and anything else personal stay in the browser; the
// reply's codes are swapped back to names locally. Exact counts are computed here (FACTS) so the AI need not count.
import { SB_RANKS, mbKey, scoutRemaining, reviewReadiness, FINAL_STEP, inProgressItems, meritBadgeSummary } from './model.js';
import { maskForInterpret } from './mask.js';

export const MAX_DIGEST_CHARS = 60000; // the Worker rejects anything larger
const isoOf = (mdy) => { const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(String(mdy || '').trim()); return m ? `${m[3]}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}` : '?'; };
// Awarded is the normal case, so only the exceptions are marked (keeps the digest small and unambiguous).
const mark = (i) => (!i.approved ? ' (NEEDS APPROVAL)' : i.awarded ? '' : ' (TO PRESENT)');
const letter = (i) => (!i.approved ? 'W' : i.awarded ? 'A' : 'P');
const clean = (s) => String(s).replace(/[|\n\r]+/g, ' ').replace(/\s+MB$/, '').trim();
// Cub Scout-era awards clutter a troop's picture (the export keeps them forever).
const CUB = /cub scout|webelos|arrow of light|whittling chip|bobcat|nova|supernova/i;
// Requirement numbers ("3(a)" -> "3a"); award requirements are long sentences, so those are just counted.
const reqList = (p) => {
  const nums = p.reqs.map((r) => String(r).replace(/[()]/g, '')).filter((r) => /^\d{1,2}[a-z0-9]{0,4}$/i.test(r));
  if (nums.length < p.reqs.length || p.kind === 'award') return `${p.reqs.length} requirements recorded; which ones: get_requirement_records`;
  nums.sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  return nums.length > 14 ? `${nums.length} requirements recorded, up to ${nums[nums.length - 1]}` : nums.join(',');
};
const short = (lbl) => ({ Scout: 'Scout', Tenderfoot: 'TF', 'Second Class': '2C', 'First Class': '1C', Star: 'Star', Life: 'Life', Eagle: 'Eagle' }[lbl] || lbl);

/** @returns {{ digest: string, codeOf: Map<scout,string>, nameOf: Map<string,string>, truncated: boolean }} */
export function buildDigest(model, { unit = '', pulledAt = new Date(), today = new Date() } = {}) {
  const codeOf = new Map(), nameOf = new Map();
  model.scouts.forEach((s, i) => { const c = `S${i + 1}`; codeOf.set(s, c); nameOf.set(c, s.name); });
  const code = (s) => codeOf.get(s);

  // ---- FACTS (exact) ----
  const facts = [];
  facts.push(`Data pulled from Scoutbook Plus: ${pulledAt.toISOString().slice(0, 10)}. Today: ${today.toISOString().slice(0, 10)}.`);
  facts.push(`Scouts in the export: ${model.scouts.length} (only Scouts with at least one recorded item appear).`);
  const byRank = SB_RANKS.map((r, i) => `${r.label} ${model.scouts.filter((s) => s.rankIndex === i).length}`);
  facts.push(`Current rank counts: ${byRank.join(', ')}, no Scouts BSA rank yet ${model.scouts.filter((s) => s.rankIndex < 0).length}.`);
  const tally = { Rank: { W: 0, P: 0, A: 0 }, 'Merit Badges': { W: 0, P: 0, A: 0 }, Awards: { W: 0, P: 0, A: 0 } };
  for (const s of model.scouts) for (const i of s.items) if (tally[i.type]) tally[i.type][letter(i)]++;
  // Exact pending lists by status, so "what's pending" never needs counting.
  for (const [t, lbl] of [['Rank', 'Ranks'], ['Merit Badges', 'Merit badges'], ['Awards', 'Awards']]) {
    for (const [st, words] of [['P', 'approved, waiting to be presented'], ['W', 'completed, waiting for leader approval']]) {
      const list = [];
      for (const s of model.scouts) for (const i of s.items) if (i.type === t && letter(i) === st && !CUB.test(i.adv)) list.push(`${code(s)} ${clean(i.adv).replace(/ Scout Rank$| Rank$/, '')}`);
      if (list.length) facts.push(`${lbl} ${words} (${list.length}): ${list.join('; ')}.`);
    }
  }
  for (const [t, n] of Object.entries(tally)) facts.push(`${t === 'Rank' ? 'Ranks' : t}: ${n.A} awarded, ${n.P} approved but not yet presented, ${n.W} waiting for leader approval.`);
  const mbs = meritBadgeSummary(model);
  facts.push(`Merit badges completed (any status): ${mbs.total}. Most common: ${mbs.badges.slice(0, 15).map((b) => `${b.name} ${b.count}`).join(', ') || 'none'}.`);
  const rr = reviewReadiness(model);
  facts.push(`Only the Scoutmaster conference and/or board of review left for their next rank: ${rr.ready.map((x) => `${code(x.s)} (${x.rank.label})`).join(', ') || 'none'}.`);
  facts.push(`1-2 other requirements left for their next rank: ${rr.close.map((x) => `${code(x.s)} (${x.rank.label}: ${x.other.length} left: ${x.other.map((q) => `${q.n} ${q.short}`).join(' and ')})`).join(', ') || 'none'}.`);
  const prog = inProgressItems(model);
  const progBy = (k) => prog.filter((p) => p.kind === k).length;
  // Where Scouts are stuck: for each next rank, the requirements most Scouts still have open (helps "how do we get them moving").
  const gaps = new Map(); // rank label -> { scouts, reqs: Map(n -> {short, count}) }
  for (const s of model.scouts) {
    const next = s.rankIndex + 1;
    if (next >= SB_RANKS.length) continue;
    const r = scoutRemaining(model, s, next);
    if (!r.version) continue;
    if (!gaps.has(r.rank.label)) gaps.set(r.rank.label, { scouts: 0, codes: [], reqs: new Map() });
    const g = gaps.get(r.rank.label);
    g.scouts++; g.codes.push(code(s));
    for (const q of r.missing.filter((x) => !FINAL_STEP.test(x.short))) { const e = g.reqs.get(q.n) || { short: q.short, count: 0 }; e.count++; g.reqs.set(q.n, e); }
  }
  for (const [lbl, g] of gaps) {
    const top = [...g.reqs].sort((a, b) => b[1].count - a[1].count).slice(0, 6).map(([n, e]) => `${n} ${e.short} (${e.count})`);
    if (top.length) facts.push(`Working toward ${lbl} (${g.scouts} Scout${g.scouts === 1 ? '' : 's'}: ${g.codes.join(', ')}), requirements most often still open (not counting conference and board of review): ${top.join('; ')}.`);
  }
  facts.push(`Started but not finished: ${progBy('merit_badge')} merit badges, ${progBy('award')} awards, ${progBy('rank')} ranks (beyond the next rank shown per Scout).`);

  // ---- one line per Scout ----
  const lines = [];
  for (const s of model.scouts) {
    const parts = [code(s)];
    const ranks = s.items.filter((i) => i.type === 'Rank' && SB_RANKS.some((r) => r.rank === i.adv))
      .map((i) => ({ i, idx: SB_RANKS.findIndex((r) => r.rank === i.adv) })).sort((a, b) => a.idx - b.idx);
    parts.push(s.rankIndex >= 0 ? `rank ${SB_RANKS[s.rankIndex].label}` : 'no Scouts BSA rank yet');
    if (ranks.length) parts.push(`ranks: ${ranks.map(({ i, idx }) => `${short(SB_RANKS[idx].label)} ${isoOf(i.date)}${mark(i)}`).join('; ')}`);
    const next = s.rankIndex + 1;
    if (next < SB_RANKS.length) {
      const r = scoutRemaining(model, s, next);
      if (r.version) {
        const total = r.missing.length + r.unapproved.length + s.items.filter((i) => i.type === r.rank.reqType && i.approved).length;
        const left = r.missing.map((q) => (FINAL_STEP.test(q.short) ? `${q.n}(${/board/i.test(q.short) ? 'board of review' : 'SM conference'})` : q.n));
        const leftTxt = left.length > 10 && left.length >= total - 1 ? `${left.length} requirements, nothing recorded yet` : left.join(',') || 'nothing recorded missing';
        parts.push(`next ${r.rank.label}: left ${leftTxt}${r.unapproved.length ? `; waiting approval ${r.unapproved.map((q) => q.n).join(',')}` : ''}`);
      }
    }
    const mb = s.items.filter((i) => i.type === 'Merit Badges');
    if (mb.length) parts.push(`merit badges earned: ${mb.map((i) => `${clean(i.adv)} ${isoOf(i.date)}${mark(i)}`).join('; ')}`);
    const aw = s.items.filter((i) => i.type === 'Awards' && !/retired/i.test(i.adv) && !CUB.test(i.adv));
    if (aw.length) parts.push(`awards earned: ${aw.map((i) => `${clean(i.adv)} ${isoOf(i.date)}${mark(i)}`).join('; ')}`);
    const ip = prog.filter((p) => p.s === s && !CUB.test(p.name) && !(p.kind === 'rank' && p.name === (SB_RANKS[next] || {}).label));
    for (const [k, label] of [['merit_badge', 'merit badges started'], ['award', 'awards started'], ['rank', 'other ranks started']]) {
      const g = ip.filter((p) => p.kind === k);
      if (g.length) parts.push(`${label}: ${g.map((p) => `${clean(p.name)} [${reqList(p)}] last ${isoOf(p.last)}`).join('; ')}`);
    }
    lines.push(parts.join(' | '));
  }

  const head = `SCOUTBOOK PLUS ADVANCEMENT RECORDS for the leader's unit. Each Scout is a code (S1, S2...). The export lists only what has been recorded. ` +
    `Ranks, merit badges and awards (special awards such as Totin' Chip or National Outdoor Awards) are listed separately. ` +
    `Earned items are awarded (presented) unless marked (TO PRESENT) = approved but not yet presented, or (NEEDS APPROVAL) = completed but not yet approved by a leader. ` +
    `"started" = some requirements recorded but the item not complete. FACTS were computed exactly from every row.\nFACTS:\n${facts.map((f) => `- ${f}`).join('\n')}\nSCOUTS (code | current rank | ranks earned | next rank | merit badges earned | awards earned | started but unfinished). Earned items are awarded unless marked (TO PRESENT) or (NEEDS APPROVAL):\n`;
  let body = '';
  let truncated = false;
  for (const l of lines) {
    if (head.length + body.length + l.length + 80 > MAX_DIGEST_CHARS) { truncated = true; break; }
    body += l + '\n';
  }
  if (truncated) body += `(List cut short to fit: ${lines.length - body.split('\n').length + 1} Scouts not shown. FACTS cover everyone.)\n`;
  return { digest: head + body, codeOf, nameOf, truncated };
}

/**
 * Question for /api/troop: roster names become the Scout's code; a first name shared by several Scouts becomes
 * "(S3 or S9)"; any other name-like word becomes "Person N".
 * @returns {{ masked: string, restore: (s: string) => string }}
 */
export function maskForTroop(text, model, codeOf) {
  const nameCodes = new Map(); // lowercased name -> codes
  const add = (n, c) => { if (!n || n.length < 2) return; const k = n.toLowerCase(); if (!nameCodes.has(k)) nameCodes.set(k, new Set()); nameCodes.get(k).add(c); };
  for (const s of model.scouts) { const c = codeOf.get(s); add(s.name, c); if (s.first.length >= 3) add(s.first, c); if (s.last.length >= 3) add(s.last, c); }
  let masked = String(text ?? '');
  for (const [n, codes] of [...nameCodes].sort((a, b) => b[0].length - a[0].length)) {
    const rep = codes.size === 1 ? [...codes][0] : `(${[...codes].join(' or ')})`;
    masked = masked.replace(new RegExp(`(?<![\\p{L}\\p{N}])${n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}\\p{N}])`, 'giu'), rep);
  }
  // Every rank, merit badge and award name in the records is an item, never a person (2026-12-08: "Cyber Chip" was hidden).
  const itemNames = new Set(model.meritBadges.values());
  for (const s of model.scouts) for (const i of s.items) itemNames.add(/Requirements$/.test(i.type) ? i.type : i.adv);
  const rest = maskForInterpret(masked, { badgeNames: [...itemNames] });
  const nameOf = new Map([...codeOf].map(([s, c]) => [c, s.name]));
  const restore = (s) => rest.restore(String(s).replace(/\bS(\d{1,3})\b/g, (m) => nameOf.get(m) ?? m));
  return { masked: rest.masked, restore, hidden: rest.hidden };
}

/** Swap codes in the AI's reply back to names (codes the digest never used are left alone). */
export function restoreCodes(reply, nameOf) {
  return String(reply ?? '').replace(/\bS(\d{1,3})\b/g, (m) => nameOf.get(m) ?? m);
}
export { mbKey };

/**
 * D36 tool get_requirement_records: every recorded requirement row for one item (rank, merit badge or award), per Scout,
 * with date and approval, plus whether the item itself is complete. `item` is matched loosely ("totin chip",
 * "National Honor Patrol"); `scout` is an optional code. Returns plain text for the agent.
 */
export function itemRecords(model, codeOf, item, scout = null) {
  const norm = (x) => String(x || '').toLowerCase().replace(/[’']/g, '').replace(/\b(merit badge|mb|award|rank|scout rank|requirements?)\b/g, ' ').replace(/[^a-z0-9#]+/g, ' ').trim();
  const want = norm(item);
  if (!want) return 'Say which rank, merit badge or award to look up.';
  const names = new Set();
  for (const s of model.scouts) for (const i of s.items) {
    const m = /^(.*?) (?:Merit Badge |Award |Rank )?Requirements$/.exec(i.type);
    names.add(m ? m[1] : i.adv.replace(/\s+MB$/, ''));
  }
  const exact = [...names].filter((n) => norm(n) === want);
  const loose = exact.length ? exact : [...names].filter((n) => norm(n).length >= 3 && (norm(n).includes(want) || want.includes(norm(n))));
  if (!loose.length) return `No Scout in the records has anything recorded for "${item}".`;
  if (loose.length > 1 && !exact.length) return `"${item}" matches several items; ask again with one of: ${loose.slice(0, 15).join('; ')}.`;
  const name = loose[0];
  const key = norm(name);
  const lines = [`RECORDS FOR: ${name}. Requirement rows are what has been recorded in Scoutbook; anything not listed has not been recorded.`];
  for (const s of model.scouts) {
    const code = codeOf.get(s);
    if (scout && code !== scout) continue;
    const done = s.items.find((i) => ['Rank', 'Merit Badges', 'Awards'].includes(i.type) && norm(i.adv) === key);
    const rows = s.items.filter((i) => /Requirements$/.test(i.type) && norm(i.type) === key);
    if (!done && !rows.length) continue;
    const status = done ? `COMPLETE ${isoOf(done.date)}${mark(done)}` : 'not complete';
    lines.push(`${code}: ${status}; recorded: ${rows.length ? rows.map((i) => `"${clean(i.adv)}" ${isoOf(i.date)}${i.approved ? '' : ' (needs approval)'}`).join('; ') : 'none'}`);
  }
  if (lines.length === 1) lines.push(scout ? `${scout} has nothing recorded for ${name}.` : 'Nobody has anything recorded for it.');
  return lines.join('\n');
}
