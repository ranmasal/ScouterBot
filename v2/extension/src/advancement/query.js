// Recognises "who / how many Scouts still need X" questions and answers them from the troop model, locally.
// Deliberately conservative: only questions about PEOPLE in the troop are routed here; "what are the requirements
// for Tenderfoot?" stays a policy question for the server.
import { SB_RANKS, mbKey, normReq, rankLabel, rankRequirementStatus, rankStatus, meritBadgeStatus, meritBadgeRequirementStatus } from './model.js';

const PEOPLE = /\b(who|whom|which\s+(?:of\s+(?:my|our|the)\s+)?(?:scouts?|youth|kids|boys|girls|members)|how\s+many\s+(?:of\s+(?:my|our|the)\s+)?(?:scouts?|youth|kids|boys|girls|members|of\s+(?:them|us))|list\s+(?:the\s+|all\s+|my\s+|our\s+)?(?:scouts?|youth|kids|members)|(?:scouts?|youth|kids)\s+(?:who|that)\s+(?:still\s+)?(?:need|have|has|are\s+missing|haven'?t|hasn'?t))\b/i;
// "Who can sign off…", "who may approve…", "who needs to be present…" are policy questions about roles, not about Scouts.
const POLICY_WHO = /\bwho\s+(?:can|may|could|should|must|shall|is\s+(?:allowed|able|responsible|required|qualified|authorized)|are\s+(?:allowed|able|responsible|required|qualified|authorized)|signs?|approves?|has\s+to|have\s+to|needs?\s+to|gets?\s+to|is\s+supposed|counts?\s+as|qualifies)\b/i;
const NEED = /\b(need|needs|needed|missing|still|hasn'?t|haven'?t|has\s+not|have\s+not|not\s+yet|without|lack|lacking|left|remaining|outstanding)\b/i;
const HAS = /\b(has|have|earned|completed|complete|done|finished|signed\s+off|approved)\b/i;
const REQ_NUM = /\b(?:requirement|req\.?|#)\s*#?\s*(\d{1,2}[a-z]?)\b|\b(\d{1,2}[a-z])\b/i;

// Longer names first so "second class" wins over "class", and "scout" only counts as the rank when clearly meant.
const RANK_PATTERNS = [
  [3, /\bfirst[\s-]*class\b|\b1st[\s-]*class\b/i],
  [2, /\bsecond[\s-]*class\b|\b2nd[\s-]*class\b/i],
  [1, /\btenderfoot\b/i],
  [4, /\bstar(?:\s+scout)?\b/i],
  [5, /\blife(?:\s+scout)?\b/i],
  [6, /\beagle(?:\s+scout)?\b/i],
  [0, /\bscout\s+(?:rank\b|req(?:uirement)?\b|\d{1,2}[a-z]?\b)/i],
];
const MB = /\b([a-z][a-z'&.\- ]{1,40}?)\s+(?:merit\s+badge|mb)\b/i;

/**
 * @returns {null | {kind:'rankReq'|'rank'|'mb'|'mbReq', want:'need'|'has', rankIdx?, req?, mbName?}}
 * Returns null when the question is not about which troop members have/need something.
 */
export function parseAdvancementQuestion(text, { force = false } = {}) {
  const q = String(text || '').replace(/\s+/g, ' ').trim();
  if (!q) return null;
  if (!force && (!PEOPLE.test(q) || POLICY_WHO.test(q))) return null;
  const want = NEED.test(q) ? 'need' : HAS.test(q) ? 'has' : 'need';
  const m = REQ_NUM.exec(q);
  const req = m ? normReq(m[1] || m[2]) : null;

  const mb = MB.exec(q);
  if (mb) {
    // strip leading question words that the lazy match may have swallowed ("who needs first aid merit badge")
    const name = mb[1].replace(/^.*\b(?:need|needs|has|have|earned|completed|for|the|of|on|missing|done|finished|with|without)\s+/i, '').trim();
    if (name) return req ? { kind: 'mbReq', want, mbName: name, req } : { kind: 'mb', want, mbName: name };
  }
  for (const [idx, re] of RANK_PATTERNS) {
    if (re.test(q)) return req ? { kind: 'rankReq', want, rankIdx: idx, req } : { kind: 'rank', want, rankIdx: idx };
  }
  return null;
}

// The side panel's markdown renderer has no escapes (it only ever sets textContent), so drop formatting symbols.
const esc = (s) => String(s).replace(/[`*_[\]]/g, '');
const plural = (n, one, many = one + 's') => `${n} ${n === 1 ? one : many}`;
const line = (e, extra = '') => `- ${esc(e.s.name)} (${rankLabel(e.s)}${extra})`;

function listBlock(title, entries, extra) {
  if (!entries.length) return '';
  return `**${title}**\n${entries.map((e) => line(e, extra ? extra(e) : '')).join('\n')}`;
}

/**
 * Answer an intent from the model. Returns markdown, or {notFound: string} when the thing asked about is unknown.
 * meta = { unit, pulledAt: Date }
 */
export function answerAdvancement(intent, model, meta = {}) {
  const parts = [];
  const total = model.scouts.length;
  const older = (e) => {
    if (!e.item) return '';
    const newest = model.reqVersions.get(e.item.type);
    return newest && e.item.version && e.item.version !== newest ? `, recorded under ${e.item.version} requirements` : '';
  };
  const unapprovedNote = (e) => `, marked complete ${e.item.date}, not yet leader-approved`;

  if (intent.kind === 'rankReq') {
    const R = SB_RANKS[intent.rankIdx];
    const label = `${R.label} ${intent.req}`;
    const r = rankRequirementStatus(model, intent.rankIdx, intent.req);
    if (!r.known) return { notFound: `No Scout in this unit has ${label} recorded, so I can't confirm it is a real requirement number (or nobody has started it yet). Check the number and try again.` };
    if (intent.want === 'need') {
      parts.push(r.need.length ? `**${plural(r.need.length, 'Scout')} still need ${label}** (out of ${total}):` : `**Every Scout has ${label} done.** ✅`);
      if (r.need.length) parts.push(r.need.map((e) => line(e)).join('\n'));
      if (r.unapproved.length) parts.push(listBlock(`${plural(r.unapproved.length, 'more Scout has', 'more Scouts have')} it marked complete but not yet leader-approved:`, r.unapproved, unapprovedNote));
    } else {
      const done = r.done.filter((e) => e.item);
      const viaRank = r.done.filter((e) => e.via === 'rank');
      parts.push(`**${plural(r.done.length, 'Scout has', 'Scouts have')} ${label} done** (out of ${total}).`);
      if (done.length) parts.push(listBlock('Recorded requirement:', done, older));
      if (viaRank.length) parts.push(`${plural(viaRank.length, 'other Scout already holds', 'other Scouts already hold')} ${R.label} or higher.`);
      if (r.unapproved.length) parts.push(listBlock('Marked complete, not yet leader-approved:', r.unapproved, unapprovedNote));
    }
  } else if (intent.kind === 'rank') {
    const R = SB_RANKS[intent.rankIdx];
    const r = rankStatus(model, intent.rankIdx);
    if (intent.want === 'need') {
      parts.push(r.need.length ? `**${plural(r.need.length, 'Scout has', 'Scouts have')} not earned ${R.label} yet** (out of ${total}):` : `**Every Scout has earned ${R.label} or higher.** ✅`);
      if (r.need.length) parts.push(r.need.map((e) => line(e)).join('\n'));
    } else {
      parts.push(`**${plural(r.has.length, 'Scout has', 'Scouts have')} earned ${R.label} or higher** (out of ${total}):`);
      if (r.has.length) parts.push(r.has.map((e) => line(e)).join('\n'));
    }
  } else if (intent.kind === 'mb' || intent.kind === 'mbReq') {
    const key = resolveBadge(model, intent.mbName);
    if (!key) return { notFound: `No one in this unit has a "${intent.mbName}" merit badge recorded, so I can't tell whether that name is right. Check the badge name (for example "First Aid merit badge").` };
    const name = model.meritBadges.get(key);
    if (intent.kind === 'mb') {
      const r = meritBadgeStatus(model, key);
      if (intent.want === 'need') {
        parts.push(r.need.length ? `**${plural(r.need.length, 'Scout has', 'Scouts have')} not earned the ${esc(name)} merit badge** (out of ${total}):` : `**Every Scout has the ${esc(name)} merit badge.** ✅`);
        if (r.need.length) parts.push(r.need.map((e) => line(e)).join('\n'));
        if (r.unapproved.length) parts.push(listBlock('Marked complete, not yet approved:', r.unapproved, unapprovedNote));
      } else {
        parts.push(`**${plural(r.has.length, 'Scout has', 'Scouts have')} earned the ${esc(name)} merit badge** (out of ${total}):`);
        if (r.has.length) parts.push(r.has.map((e) => line(e)).join('\n'));
        if (r.unapproved.length) parts.push(listBlock('Marked complete, not yet approved:', r.unapproved, unapprovedNote));
      }
    } else {
      const r = meritBadgeRequirementStatus(model, key, intent.req);
      const label = `${esc(name)} merit badge requirement ${intent.req}`;
      if (!r.known) return { notFound: `No Scout has ${label} recorded, so I can't confirm the requirement number (or nobody has started it yet). Check the number and try again.` };
      if (intent.want === 'need') {
        parts.push(r.need.length ? `**${plural(r.need.length, 'Scout still needs', 'Scouts still need')} ${label}** (out of ${total}; Scouts who earned the badge count as done):` : `**Every Scout has ${label} done.** ✅`);
        if (r.need.length) parts.push(r.need.map((e) => line(e)).join('\n'));
      } else {
        parts.push(`**${plural(r.done.length, 'Scout has', 'Scouts have')} ${label} done** (out of ${total}).`);
        const rec = r.done.filter((e) => e.item);
        if (rec.length) parts.push(listBlock('Recorded requirement:', rec));
      }
      if (r.unapproved.length) parts.push(listBlock('Marked complete, not yet approved:', r.unapproved, unapprovedNote));
    }
  } else return { notFound: 'I could not tell what advancement item you meant.' };

  const when = meta.pulledAt ? meta.pulledAt.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : '';
  parts.push(`_From the Scoutbook Plus Advancements Export${meta.unit ? ` for ${esc(meta.unit)}` : ''}${when ? `, pulled at ${when}` : ''}. Counted on this computer: nothing was sent to the ScouterBot server. Scouts with nothing recorded in Scoutbook yet are not in the export._`);
  return parts.filter(Boolean).join('\n\n');
}

/** Match a typed badge name to one in the export: exact, then unique prefix/contains. */
export function resolveBadge(model, typed) {
  const k = mbKey(typed);
  if (model.meritBadges.has(k)) return k;
  const keys = [...model.meritBadges.keys()];
  const pre = keys.filter((x) => x.startsWith(k));
  if (pre.length === 1) return pre[0];
  const inc = keys.filter((x) => x.includes(k) || k.includes(x));
  return inc.length === 1 ? inc[0] : null;
}
