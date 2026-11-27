// Runs an interpreter plan (from /api/interpret) against the troop model, LOCALLY. The LLM decided WHAT is being asked;
// this code does the counting, so numbers are exact and the roster never leaves the browser.
import { SB_RANKS, mbKey, rankLabel, inProgressItems } from './model.js';
import { RANK_REQS } from './rank-reqs.js';
import { answerAdvancement, resolveBadge, topNumbers as topNumbersOf } from './query.js';

const TYPE = { merit_badge: 'Merit Badges', award: 'Awards', rank: 'Rank' };
const LABEL = { merit_badge: ['merit badge', 'merit badges'], award: ['award', 'awards'], rank: ['rank', 'ranks'] };
const esc = (s) => String(s).replace(/[`*_[\]]/g, '');
const plural = (n, one, many = one + 's') => `${n} ${n === 1 ? one : many}`;
const display = (i) => i.adv.replace(/\s+MB$/, '').replace(/\s+Scout Rank$/, '').replace(/\s+Rank$/, '');

/** "Tenderfoot" / "first class" / "Star Scout" -> SB_RANKS index, or null. */
export function rankIndexFromName(name) {
  const n = String(name || '').toLowerCase().replace(/\s+(scout|rank)$/g, '').replace(/\s+/g, ' ').trim();
  const alias = { '1st class': 'first class', '2nd class': 'second class' };
  const want = alias[n] || n;
  const i = SB_RANKS.findIndex((r) => r.label.toLowerCase() === want);
  return i >= 0 ? i : null;
}

/** Requirement number for a topic ("buddy system") by word overlap with the official short names. */
export function requirementFromTopic(rankIdx, topic) {
  const def = RANK_REQS[SB_RANKS[rankIdx].reqType];
  if (!def) return null;
  const words = String(topic).toLowerCase().match(/[a-z]{3,}/g) || [];
  let best = null, score = 0;
  for (const q of def.reqs) {
    const s = q.short.toLowerCase();
    const sc = words.filter((w) => s.includes(w)).length;
    if (sc > score) { best = q; score = sc; }
  }
  return score ? best : null;
}

const isoOf = (mdy) => { const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(String(mdy).trim()); return m ? `${m[3]}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}` : null; };
const inRange = (item, from, to) => { const d = isoOf(item.date); if (!d) return !from && !to; return (!from || d >= from) && (!to || d <= to); };
const fmt = (iso) => { const [y, m, d] = iso.split('-').map(Number); return new Date(y, m - 1, d).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }); };
const period = (from, to) => (from && to ? ` from ${fmt(from)} to ${fmt(to)}` : from ? ` since ${fmt(from)}` : to ? ` through ${fmt(to)}` : '');
const typesFor = (of) => (of ? [TYPE[of]] : Object.values(TYPE));
const ofLabel = (of, n = 2) => (of ? LABEL[of][n === 1 ? 0 : 1] : n === 1 ? 'item' : 'ranks, merit badges and awards');

/** Every completed item row of the given kinds, with the Scout. Cub Scout ranks count as ranks too. */
function completedRows(model, of, from, to, scout = null, status = 'completed') {
  const types = typesFor(of);
  const ok = (i) => (status === 'awarded' ? i.approved && i.awarded : status === 'approved' ? i.approved : true);
  const out = [];
  for (const s of model.scouts) {
    if (scout && s !== scout) continue;
    for (const i of s.items) if (types.includes(i.type) && inRange(i, from, to) && ok(i)) out.push({ s, i });
  }
  return out;
}
// What a status filter means, in words for the answer.
const VERB = { completed: 'earned', approved: 'approved', awarded: 'awarded' };
const STATUS_NOTE = {
  completed: 'Counts include items that are completed but still waiting for leader approval.',
  approved: 'Counts only leader-approved items (awarded or not).',
  awarded: 'Counts only items that have been awarded (presented).',
};

function findScoutByText(model, text) {
  const t = String(text || '').trim().toLowerCase();
  if (!t) return { none: true };
  const full = model.scouts.filter((s) => s.name.toLowerCase() === t);
  if (full.length === 1) return { scout: full[0] };
  const part = model.scouts.filter((s) => s.first.toLowerCase() === t || s.last.toLowerCase() === t || s.name.toLowerCase().includes(t));
  if (part.length === 1) return { scout: part[0] };
  return part.length ? { ambiguous: part } : { none: true };
}

/**
 * @param plan  validated plan from /api/interpret (placeholders already swapped back to the leader's own words)
 * @returns markdown string, or {notFound}
 */
export function runPlan(plan, model, meta = {}) {
  const total = model ? model.scouts.length : 0; // "unsupported" runs without troop data
  const footer = () => `_From the Scoutbook Plus Advancements Export${meta.unit ? ` for ${esc(meta.unit)}` : ''}${meta.pulledAt ? `, pulled at ${meta.pulledAt.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}` : ''}. Counted on this computer: nothing was sent to the ScouterBot server. Scouts with nothing recorded in Scoutbook yet are not in the export._`;
  const viaQuery = (intent) => answerAdvancement(intent, model, meta);

  switch (plan.op) {
    case 'item_status': {
      const it = plan.item;
      const want = plan.focus === 'completed' || plan.focus === 'all' ? 'has' : plan.focus === 'in_progress' ? 'partial' : 'need';
      if (it.kind === 'rank' || it.kind === 'rank_requirement') {
        const rankIdx = rankIndexFromName(it.name);
        if (rankIdx === null) return { notFound: `I don't recognise "${esc(it.name)}" as a Scouts BSA rank (Scout, Tenderfoot, Second Class, First Class, Star, Life, Eagle).` };
        if (it.kind === 'rank') return viaQuery({ kind: 'rank', want: want === 'has' ? 'has' : 'need', rankIdx });
        let req = it.requirement;
        if (!req && it.topic) {
          const q = requirementFromTopic(rankIdx, it.topic);
          if (!q) return { notFound: `I couldn't match "${esc(it.topic)}" to a ${SB_RANKS[rankIdx].label} requirement. Ask with the requirement number (for example "${SB_RANKS[rankIdx].label} 5a").` };
          req = q.n;
          const a = viaQuery({ kind: 'rankReq', want: want === 'has' ? 'has' : 'need', rankIdx, req });
          return typeof a === 'string' ? `${SB_RANKS[rankIdx].label} ${q.n} is "${esc(q.short)}".\n\n${a}` : a;
        }
        return viaQuery({ kind: 'rankReq', want: want === 'has' ? 'has' : 'need', rankIdx, req });
      }
      if (it.kind === 'merit_badge') return viaQuery({ kind: 'mb', want, mbName: it.name });
      if (it.kind === 'merit_badge_requirement') {
        if (!it.requirement) return { notFound: `Which requirement number of the ${esc(it.name)} merit badge do you mean?` };
        return viaQuery({ kind: 'mbReq', want: want === 'has' ? 'has' : 'need', mbName: it.name, req: it.requirement });
      }
      if (it.kind === 'award') return awardStatus(model, it.name, total, footer);
      break;
    }
    case 'scout_progress': {
      const rankIdx = plan.rank ? rankIndexFromName(plan.rank) : null;
      return viaQuery({ kind: 'scout', nameText: plan.scout, rankIdx });
    }
    case 'ready_for_review': return viaQuery({ kind: 'ready' });
    case 'needs_awarding': {
      if (!plan.of && !plan.from && !plan.to) return viaQuery({ kind: 'awarding' });
      const rows = completedRows(model, plan.of, plan.from, plan.to).filter(({ i }) => i.approved && !i.awarded);
      return [groupedList(rows, rows.length
        ? `**${plural(rows.length, `${ofLabel(plan.of, 1)} is`, `${ofLabel(plan.of)} are`)} approved but not yet awarded${period(plan.from, plan.to)}:**`
        : `**Nothing is waiting to be awarded${plan.of ? ` (${ofLabel(plan.of)})` : ''}${period(plan.from, plan.to)}.** ✅`), footer()].join('\n\n');
    }
    case 'ranking': {
      const status = plan.status || 'completed';
      const verb = VERB[status];
      const rows = completedRows(model, plan.of, null, null, null, status);
      const least = plan.order === 'least';
      if (!rows.length) return `**No ${ofLabel(plan.of)} ${verb} are recorded for this unit yet.**\n\n${footer()}`;
      if (plan.by === 'scout') {
        const by = new Map();
        for (const { s, i } of rows) { if (!by.has(s)) by.set(s, new Set()); by.get(s).add(i.adv); }
        const list = [...by].map(([s, set]) => ({ s, n: set.size })).sort((a, b) => (least ? a.n - b.n : b.n - a.n) || a.s.last.localeCompare(b.s.last)).slice(0, plan.limit);
        return [`**${esc(list[0].s.name)} has the ${least ? 'fewest' : 'most'} ${ofLabel(plan.of)} ${verb}: ${list[0].n}.**`,
          `**${least ? 'Fewest' : 'Most'} ${ofLabel(plan.of)} ${verb} (top ${list.length}):**\n${list.map((x, k) => `${k + 1}. ${esc(x.s.name)} (${rankLabel(x.s)}): ${x.n}`).join('\n')}`, STATUS_NOTE[status], footer()].join('\n\n');
      }
      const by = new Map();
      for (const { s, i } of rows) { const k = display(i); if (!by.has(k)) by.set(k, new Set()); by.get(k).add(s); }
      const all = [...by].map(([name, set]) => ({ name, n: set.size })).sort((a, b) => (least ? a.n - b.n : b.n - a.n) || a.name.localeCompare(b.name));
      const lead = all[0];
      const ties = all.filter((x) => x.n === lead.n);
      const parts = [];
      if (ties.length > 1) {
        parts.push(`**${ties.length} ${ofLabel(plan.of)} are tied as the ${least ? 'least' : 'most'} ${verb}, with ${plural(lead.n, 'Scout')} each:**\n${ties.slice(0, 25).map((x) => `- ${esc(x.name)}`).join('\n')}${ties.length > 25 ? `\n- …and ${ties.length - 25} more` : ''}`);
        const rest = all.filter((x) => x.n !== lead.n).slice(0, Math.max(0, plan.limit - Math.min(ties.length, plan.limit)));
        if (rest.length) parts.push(`**Next:**\n${rest.map((x) => `- ${esc(x.name)}: ${plural(x.n, 'Scout')}`).join('\n')}`);
      } else {
        parts.push(`**${least ? 'Least' : 'Most'} popular ${ofLabel(plan.of, 1)} (${verb}): ${esc(lead.name)}**, ${plural(lead.n, 'Scout')} (out of ${total}).`);
        parts.push(`**${least ? 'Bottom' : 'Top'} ${Math.min(plan.limit, all.length)}:**\n${all.slice(0, plan.limit).map((x, k) => `${k + 1}. ${esc(x.name)}: ${plural(x.n, 'Scout')}`).join('\n')}`);
      }
      parts.push(`${plural(all.length, `different ${ofLabel(plan.of, 1)}`, `different ${ofLabel(plan.of)}`)} ${verb} in all, ${rows.length} total. ${STATUS_NOTE[status]}`);
      return [...parts, footer()].join('\n\n');
    }
    case 'totals': {
      const status = plan.status || 'completed';
      const rows = completedRows(model, plan.of, plan.from, plan.to, null, status);
      const scouts = new Set(rows.map((r) => r.s));
      const distinct = new Set(rows.map((r) => display(r.i)));
      const pending = status === 'completed' ? rows.filter((r) => !r.i.approved).length : 0;
      return [`**${plural(rows.length, ofLabel(plan.of, 1), ofLabel(plan.of))} ${VERB[status]}${period(plan.from, plan.to)}**, by ${plural(scouts.size, 'Scout')} (out of ${total}), ${plural(distinct.size, `different ${ofLabel(plan.of, 1)}`, `different ${ofLabel(plan.of)}`)}.`,
        pending ? `${pending} of these are marked complete but still waiting for leader approval.` : status !== 'completed' ? STATUS_NOTE[status] : '', footer()].filter(Boolean).join('\n\n');
    }
    case 'in_progress_list': {
      let scout = null;
      if (plan.scout) {
        const f = findScoutByText(model, plan.scout);
        if (f.none) return { notFound: `I couldn't find a Scout called "${esc(plan.scout)}" in this unit's advancement records.` };
        if (f.ambiguous) return { notFound: `More than one Scout matches "${esc(plan.scout)}": ${f.ambiguous.map((s) => esc(s.name)).join(', ')}. Ask again with the full name.` };
        scout = f.scout;
      }
      const items = inProgressItems(model, { of: plan.of, scout });
      const what = plan.of ? ofLabel(plan.of) : 'ranks, merit badges and awards';
      if (!items.length) return `**${scout ? `${esc(scout.name)} has` : 'No Scout has'} no ${what} in progress.**\n\n${footer()}`;
      const staleCut = Date.now() - 365 * 86400000;
      const tag = (e) => `${esc(e.name)}${plan.of ? '' : ` (${e.kind === 'merit_badge' ? 'merit badge' : e.kind})`}: ${topNumbersOf(e.reqs) ? `req ${topNumbersOf(e.reqs)}` : plural(e.reqs.length || 1, 'requirement') + ' recorded'}, last ${e.last}${Date.parse(e.last) < staleCut ? ', no activity in over a year' : ''}${e.unapproved ? `, ${e.unapproved} waiting for approval` : ''}`;
      const byDate = (a, b) => Date.parse(b.last) - Date.parse(a.last);
      const scouts = [...new Set(items.map((e) => e.s))].sort((a, b) => a.last.localeCompare(b.last) || a.first.localeCompare(b.first));
      if (plan.by === 'item' && !scout) {
        const by = new Map();
        for (const e of items) { if (!by.has(e.name)) by.set(e.name, []); by.get(e.name).push(e); }
        const lines = [...by].sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]))
          .map(([name, es]) => `- **${esc(name)}** × ${es.length}: ${es.sort(byDate).map((e) => esc(e.s.name)).join(', ')}`);
        return [`**${plural(items.length, 'item is', 'items are')} in progress (${what}), across ${plural(scouts.length, 'Scout')}:**`, lines.join('\n'), footer()].join('\n\n');
      }
      const blocks = scouts.map((s) => `**${esc(s.name)}** (${rankLabel(s)}):\n${items.filter((e) => e.s === s).sort(byDate).map((e) => `- ${tag(e)}`).join('\n')}`);
      return [`**${scout ? `${esc(scout.name)} has ${plural(items.length, 'item')} in progress` : `${plural(scouts.length, 'Scout has', 'Scouts have')} ${what} in progress (${items.length} in all)`}:**`, ...blocks, footer()].join('\n\n');
    }
    case 'unsupported':
      return `I understood that you're asking about your troop's records${/could not map/.test(plan.need) ? '' : ` (${esc(plan.need)})`}, but I can't answer that kind of question yet. I've noted it so it can be added.\n\nWhat I can do now: who has, needs or started a rank, requirement, merit badge or award; what a Scout still needs or is working on; who's ready for a board of review; what needs awarding; most and least popular; totals and what was earned in a period.`;
    case 'earned_list': {
      let scout = null;
      if (plan.scout) {
        const f = findScoutByText(model, plan.scout);
        if (f.none) return { notFound: `I couldn't find a Scout called "${esc(plan.scout)}" in this unit's advancement records.` };
        if (f.ambiguous) return { notFound: `More than one Scout matches "${esc(plan.scout)}": ${f.ambiguous.map((s) => esc(s.name)).join(', ')}. Ask again with the full name.` };
        scout = f.scout;
      }
      const rows = completedRows(model, plan.of, plan.from, plan.to, scout);
      const who = scout ? esc(scout.name) : 'Your Scouts';
      if (!rows.length) return `**${scout ? `${who} has` : 'No Scout has'} no ${ofLabel(plan.of)} recorded${period(plan.from, plan.to)}.**\n\n${footer()}`;
      if (scout) {
        const sorted = [...rows].sort((a, b) => (isoOf(a.i.date) || '').localeCompare(isoOf(b.i.date) || ''));
        return [`**${who} completed ${plural(rows.length, ofLabel(plan.of, 1), ofLabel(plan.of))}${period(plan.from, plan.to)}:**`,
          sorted.map(({ i }) => `- ${esc(display(i))}${plan.of ? '' : ` (${i.type === 'Merit Badges' ? 'merit badge' : i.type === 'Awards' ? 'award' : 'rank'})`}: ${i.date}${!i.approved ? ', waiting for approval' : i.awarded ? ', awarded' : ', approved, not yet awarded'}`).join('\n'), footer()].join('\n\n');
      }
      return [groupedList(rows, `**${who} completed ${plural(rows.length, ofLabel(plan.of, 1), ofLabel(plan.of))}${period(plan.from, plan.to)}:**`), footer()].join('\n\n');
    }
  }
  return { notFound: 'I understood the question but could not run it. Please rephrase.' };
}

/** Rows grouped by item: "- First Aid × 3: Ann A, Ben B, Cal C" */
function groupedList(rows, title) {
  const by = new Map();
  for (const { s, i } of rows) { const k = display(i); if (!by.has(k)) by.set(k, []); by.get(k).push(s); }
  const lines = [...by].sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0])).map(([k, ss]) => `- ${esc(k)} × ${ss.length}: ${ss.map((s) => esc(s.name)).join(', ')}`);
  return lines.length ? `${title}\n${lines.join('\n')}` : title;
}

function awardStatus(model, name, total, footer) {
  const want = String(name).toLowerCase();
  const rows = [];
  for (const s of model.scouts) for (const i of s.items) if (i.type === 'Awards' && i.adv.toLowerCase().includes(want)) rows.push({ s, i });
  if (!rows.length) return { notFound: `No one in this unit has an award matching "${esc(name)}" recorded.` };
  const g = { awarded: [], approved: [], waiting: [] };
  for (const r of rows) (r.i.awarded ? g.awarded : r.i.approved ? g.approved : g.waiting).push(r);
  const names = (l) => l.map((r) => esc(r.s.name)).join(', ');
  const scouts = new Set(rows.map((r) => r.s));
  return [`**${plural(scouts.size, 'Scout has', 'Scouts have')} completed ${esc(display(rows[0].i))}** (out of ${total}):`,
    [g.awarded.length ? `- **Awarded** (${g.awarded.length}): ${names(g.awarded)}` : '', g.approved.length ? `- **Approved, not yet awarded** (${g.approved.length}): ${names(g.approved)}` : '',
      g.waiting.length ? `- **Waiting for leader approval** (${g.waiting.length}): ${names(g.waiting)}` : ''].filter(Boolean).join('\n'), footer()].join('\n\n');
}

export { resolveBadge, mbKey };
