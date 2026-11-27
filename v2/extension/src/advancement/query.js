// Recognises "who / how many Scouts still need X" questions and answers them from the troop model, locally.
// Deliberately conservative: only questions about PEOPLE in the troop are routed here; "what are the requirements
// for Tenderfoot?" stays a policy question for the server.
import { SB_RANKS, mbKey, normReq, rankLabel, rankRequirementStatus, rankStatus, meritBadgeStatus, meritBadgeRequirementStatus,
  needsAwarding, reviewReadiness, scoutRemaining, findScout, meritBadgeInProgress, meritBadgeBreakdown, meritBadgeSummary } from './model.js';

// Troop-wide summaries: "most popular merit badge", "which Scout has the most merit badges", "how many merit badges has
// the troop earned". These need no specific badge or Scout, so they are checked before the "who / how many Scouts" gate.
const MB_WORD = /\bmerit\s+badges?\b|\bMBs?\b/i;
const MB_TOP = /\b(?:most|least)\s+(?:popular|common|frequent(?:ly)?|earned|often)\b|\btop\s+(?:\d+\s+|ten\s+|five\s+)?(?:merit\s+badges?|mbs?)\b|\bfavou?rite\s+(?:merit\s+badges?|mbs?)\b|\brank(?:ing)?\s+(?:of\s+)?(?:the\s+)?merit\s+badges\b/i;
const MB_SCOUT_TOP = /\b(?:which|what)\s+scouts?\s+(?:has|have)\s+(?:earned\s+)?the\s+most\b|\bwho\s+has\s+(?:earned\s+)?the\s+most\b|\bmost\s+merit\s+badges\b/i;
// National / council-wide statistics are not in the unit's export: leave those for the server to decline.
const NATIONAL = /\b(?:nation(?:ally|wide)|in\s+the\s+(?:country|nation|us|u\.s\.?|usa|united\s+states|world|council|district)|across\s+(?:the\s+)?(?:country|nation|us|council|district)|all\s+of\s+(?:scouting|scouting\s+america|bsa)|(?:scouting\s+america|bsa)[-\s]wide|ever\s+earned)\b/i;
const MB_TOTAL = /\bhow\s+many\s+(?:total\s+)?(?:merit\s+badges|mbs)\s+(?:has|have|did)\b|\btotal\s+(?:number\s+of\s+)?(?:merit\s+badges|mbs)\b/i;

const PEOPLE = /\b(who|whom|which\s+(?:of\s+(?:my|our|the)\s+)?(?:scouts?|youth|kids|boys|girls|members)|how\s+many\s+(?:of\s+(?:my|our|the)\s+)?(?:scouts?|youth|kids|boys|girls|members|of\s+(?:them|us))|list\s+(?:the\s+|all\s+|my\s+|our\s+)?(?:scouts?|youth|kids|members)|(?:scouts?|youth|kids)\s+(?:who|that)\s+(?:still\s+)?(?:need|have|has|are\s+missing|haven'?t|hasn'?t))\b/i;
// "Who can sign off…", "who may approve…", "who needs to be present…" are policy questions about roles, not about Scouts.
const POLICY_WHO = /\bwho\s+(?:can|may|could|should|must|shall|is\s+(?:allowed|able|responsible|required|qualified|authorized)|are\s+(?:allowed|able|responsible|required|qualified|authorized)|signs?|approves?|has\s+to|have\s+to|needs?\s+to|gets?\s+to|is\s+supposed|counts?\s+as|qualifies)\b/i;
// "outstanding requirements", "in progress", "partials", "started but not finished"
const PARTIAL = /\b(?:outstanding|in[\s-]?progress|partials?|partially|started|working\s+on|begun|unfinished|incomplete|part[\s-]?way)\b/i;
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
// "What needs to be awarded?", "approved but not awarded", "what do we need to buy for the court of honor?"
const AWARDING = /\b(?:needs?\s+(?:to\s+be\s+)?award(?:ed|ing)?|awaiting\s+award|(?:not|n't)\s+(?:yet\s+|been\s+)*awarded|approved\s+but\s+not\s+awarded|to\s+be\s+awarded|(?:buy|purchase|order|pick\s+up)\b[^?]*\b(?:court\s+of\s+honor|coh|awards?|badges?|patches|cards?)|court\s+of\s+honor\s+(?:list|awards|shopping))\b/i;
// "Who is ready for a board of review?", "Who is close to their next rank?"
const READY = /\b(?:ready\s+for\s+(?:a\s+|an\s+|their\s+|the\s+)?(?:board\s+of\s+review|bor|scoutmaster\s+conference|smc|next\s+rank|rank\s+advancement)|close\s+to\s+(?:their\s+|the\s+)?(?:next\s+)?rank|almost\s+(?:done|finished)\s+with\s+(?:their\s+)?(?:next\s+)?rank)\b/i;
// "What does Alex still need for First Class?", "What is Jordan Lee missing?"
const SCOUT_VIEW = /\bwhat\s+(?:does|do|is|has)\s+([A-Za-z][A-Za-z'\-]*(?:\s+[A-Za-z][A-Za-z'\-]*)?)\s+(?:still\s+)?(?:need|needs|have\s+left|got\s+left|missing|left)\b/i;
// …but "what does a Scout need" / "what does my troop need" / "what does the counselor need" are not names.
const NOT_A_NAME = /^(?:a|an|the|my|our|your|his|her|their|each|every|any|this|that|it|he|she|they|we|you|i|scouts?|youth|leaders?|counselors?|troops?|patrols?|packs?|parents?|adults?|tenderfoot|eagle|star|life)\b/i;

/**
 * @returns {null | {kind:'rankReq'|'rank'|'mb'|'mbReq', want:'need'|'has', rankIdx?, req?, mbName?}}
 * Returns null when the question is not about which troop members have/need something.
 */
export function parseAdvancementQuestion(text, { force = false } = {}) {
  const q = String(text || '').replace(/\s+/g, ' ').trim();
  if (!q) return null;
  // These three are about the troop by their wording, so they skip the "who / how many Scouts" check.
  if (AWARDING.test(q)) return { kind: 'awarding' };
  if (MB_WORD.test(q) && !NATIONAL.test(q)) {
    if (MB_SCOUT_TOP.test(q)) return { kind: 'mbSummary', view: 'scouts' };
    if (MB_TOP.test(q)) return { kind: 'mbSummary', view: /\bleast\b/i.test(q) ? 'least' : 'badges' };
    if (MB_TOTAL.test(q)) return { kind: 'mbSummary', view: 'total' };
  }
  if (READY.test(q)) return { kind: 'ready' };
  const sv = SCOUT_VIEW.exec(q);
  if (sv && !NOT_A_NAME.test(sv[1].trim())) {
    const rank = RANK_PATTERNS.find(([, re]) => re.test(q));
    return { kind: 'scout', nameText: sv[1].trim(), rankIdx: rank ? rank[0] : null };
  }
  if (!force && (!PEOPLE.test(q) || POLICY_WHO.test(q))) return null;
  const want = NEED.test(q) ? 'need' : HAS.test(q) ? 'has' : 'need';
  const m = REQ_NUM.exec(q);
  const req = m ? normReq(m[1] || m[2]) : null;

  const mb = MB.exec(q);
  if (mb) {
    // strip leading question words that the lazy match may have swallowed ("who needs first aid merit badge")
    const name = mb[1].replace(/^.*\b(?:need|needs|has|have|earned|completed|for|the|of|on|missing|done|finished|with|without)\s+/i, '').trim();
    if (name) return req ? { kind: 'mbReq', want, mbName: name, req } : { kind: 'mb', want: PARTIAL.test(q) ? 'partial' : want, mbName: name };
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
    if (intent.kind === 'mb' && (intent.want === 'partial' || intent.want === 'has')) {
      const b = meritBadgeBreakdown(model, key);
      const completed = b.awarded.length + b.approvedNotAwarded.length + b.awaitingApproval.length;
      const names = (list) => list.map((e) => esc(e.s.name)).join(', ');
      const unfinished = () => b.unfinished.map((e) => `- ${esc(e.s.name)}: work recorded on requirement${topNumbers(e.reqs).includes('–') || topNumbers(e.reqs).includes(',') ? 's' : ''} ${topNumbers(e.reqs)} (last ${e.last}${e.unapproved ? `; ${e.unapproved} of ${e.reqs.length} parts waiting for leader approval` : ''})`).join('\n');
      const statusBlock = () => {
        const rows = [];
        if (b.awarded.length) rows.push(`- **Awarded** (${b.awarded.length}): ${names(b.awarded)}`);
        if (b.approvedNotAwarded.length) rows.push(`- **Approved, not yet awarded** (${b.approvedNotAwarded.length}): ${names(b.approvedNotAwarded)}`);
        if (b.awaitingApproval.length) rows.push(`- **Marked complete, waiting for leader approval** (${b.awaitingApproval.length}): ${b.awaitingApproval.map((e) => `${esc(e.s.name)} (marked ${e.item.date})`).join(', ')}`);
        return rows.join('\n');
      };
      if (intent.want === 'partial') {
        parts.push(b.unfinished.length
          ? `**${plural(b.unfinished.length, 'Scout has', 'Scouts have')} unfinished requirements for the ${esc(name)} merit badge:**\n${unfinished()}`
          : `**No Scout has unfinished requirements for the ${esc(name)} merit badge.**`);
        if (completed) parts.push(`**${plural(completed, 'Scout has', 'Scouts have')} completed it:**\n${statusBlock()}`);
        else parts.push(`No Scout has completed it yet.`);
      } else {
        parts.push(completed ? `**${plural(completed, 'Scout has', 'Scouts have')} completed the ${esc(name)} merit badge:**\n${statusBlock()}` : `**No Scout has completed the ${esc(name)} merit badge yet.**`);
        if (b.unfinished.length) parts.push(`**Still working on it (${b.unfinished.length}):**\n${unfinished()}`);
      }
    } else if (intent.kind === 'mb') {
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
  } else if (intent.kind === 'mbSummary') {
    const sum = meritBadgeSummary(model);
    if (!sum.total) parts.push('**No merit badges are recorded for this unit yet.**');
    else if (intent.view === 'badges' || intent.view === 'least') {
      const list = intent.view === 'least' ? [...sum.badges].reverse() : sum.badges;
      const lead = list[0];
      const ties = list.filter((b) => b.count === lead.count);
      const word = intent.view === 'least' ? 'least' : 'most';
      if (ties.length > 1) {
        parts.push(`**${ties.length} merit badges are tied as the ${word} earned, with ${plural(lead.count, 'Scout')} each:**\n${ties.map((b) => `- ${esc(b.name)}`).join('\n')}`);
        if (intent.view !== 'least') {
          const rest = list.filter((b) => b.count < lead.count).slice(0, 10 - ties.length);
          if (rest.length) parts.push(`**Next:**\n${rest.map((b) => `- ${esc(b.name)}: ${plural(b.count, 'Scout')}`).join('\n')}`);
        }
      } else {
        parts.push(intent.view === 'least'
          ? `**Least-earned merit badge: ${esc(lead.name)}** (${plural(lead.count, 'Scout')}).`
          : `**Most popular merit badge: ${esc(lead.name)}**, earned by ${plural(lead.count, 'Scout')} (out of ${total}).`);
        parts.push(`**${intent.view === 'least' ? 'Bottom' : 'Top'} ${Math.min(10, list.length)}:**\n${list.slice(0, 10).map((b, i) => `${i + 1}. ${esc(b.name)}: ${plural(b.count, 'Scout')}`).join('\n')}`);
      }
      parts.push(`${plural(sum.badges.length, 'different badge')} earned in all, ${sum.total} badges total.`);
    } else if (intent.view === 'scouts') {
      const top = sum.scouts.filter((x) => x.count > 0).slice(0, 10);
      parts.push(`**${esc(top[0].s.name)} has the most merit badges: ${top[0].count}.**`);
      parts.push(`**Top ${top.length}:**\n${top.map((x, i) => `${i + 1}. ${esc(x.s.name)} (${rankLabel(x.s)}): ${x.count}`).join('\n')}`);
    } else {
      const withAny = sum.scouts.filter((x) => x.count > 0).length;
      parts.push(`**The unit has ${sum.total} merit badges earned**, across ${plural(sum.badges.length, 'different badge')}, by ${plural(withAny, 'Scout')} (out of ${total}).`);
      parts.push(`Most popular: ${sum.badges.slice(0, 3).map((b) => `${esc(b.name)} (${b.count})`).join(', ')}.`);
    }
    parts.push('Counts include badges that are completed but still waiting for leader approval.');
  } else if (intent.kind === 'awarding') {
    const groups = needsAwarding(model);
    if (!groups.length) parts.push('**Nothing is waiting to be awarded.** Every approved rank, merit badge and award is marked awarded. ✅');
    else {
      const n = groups.reduce((a, g) => a + g.scouts.length, 0);
      parts.push(`**${plural(n, 'item is', 'items are')} approved but not yet awarded** (your Court of Honor list):`);
      for (const label of ['Ranks', 'Merit badges', 'Awards']) {
        const gs = groups.filter((g) => g.label === label);
        if (!gs.length) continue;
        parts.push(`**${label}**\n${gs.map((g) => `- ${esc(g.adv.replace(/\s+MB$/, ''))} × ${g.scouts.length}: ${g.scouts.map((s) => esc(s.name)).join(', ')}`).join('\n')}`);
      }
    }
  } else if (intent.kind === 'ready') {
    const { ready, close } = reviewReadiness(model);
    const ver = (e) => (e.otherVersion ? `; recorded under ${e.otherVersion} requirements` : '');
    parts.push(ready.length ? `**${plural(ready.length, 'Scout has', 'Scouts have')} only the Scoutmaster conference and/or board of review left** for their next rank:` : '**No Scout has only the Scoutmaster conference / board of review left.**');
    if (ready.length) parts.push(ready.map((e) => `- ${esc(e.s.name)}: ${e.rank.label} (needs ${e.finals.map((q) => q.short).join(' and ')}${ver(e)})`).join('\n'));
    if (close.length) parts.push(`**Close (1–2 other requirements left):**\n${close.map((e) => `- ${esc(e.s.name)}: ${e.rank.label}, needs ${e.other.map((q) => `${q.n} ${esc(q.short)}`).join('; ')}${ver(e)}`).join('\n')}`);
  } else if (intent.kind === 'scout') {
    const f = findScout(model, intent.nameText);
    if (!f) return { notFound: `I couldn't find a Scout called "${esc(intent.nameText)}" in this unit's advancement records.` };
    if (f.ambiguous) return { notFound: `More than one Scout matches "${esc(intent.nameText)}": ${f.ambiguous.map((s) => esc(s.name)).join(', ')}. Ask again with the full name.` };
    const s = f.scout;
    const idx = intent.rankIdx ?? Math.min(s.rankIndex + 1, SB_RANKS.length - 1);
    const r = scoutRemaining(model, s, idx);
    const head = `${esc(s.name)} (current rank: ${rankLabel(s)})`;
    if (r.held) parts.push(`**${head} has already earned ${r.rank.label}.** ✅`);
    else if (!r.version) return { notFound: `I don't have the requirement list for ${r.rank.label}.` };
    else {
      parts.push(r.missing.length
        ? `**${head} has ${plural(r.missing.length, 'requirement')} left for ${r.rank.label}** (${r.version} requirements):`
        : `**${head} has every ${r.rank.label} requirement recorded.**`);
      if (r.missing.length) parts.push(r.missing.map((q) => `- ${q.n}: ${esc(q.short)}`).join('\n'));
      if (r.unapproved.length) parts.push(`**Marked complete, not yet leader-approved:**\n${r.unapproved.map((q) => `- ${q.n}: ${esc(q.short)}`).join('\n')}`);
      if (r.otherVersion) parts.push(`Note: this Scout's ${r.rank.label} work is recorded under the ${r.otherVersion} requirements, and requirement numbers can differ between versions. Check Scoutbook Plus for that version.`);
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

/** ["1(a)","1(b)","2a","3","5(b)(1)","6"] -> "1–3, 5–6" style: top-level requirement numbers, consecutive runs joined. */
export function topNumbers(reqs) {
  const nums = [...new Set(reqs.map((r) => parseInt(String(r), 10)).filter((n) => Number.isFinite(n)))].sort((a, b) => a - b);
  const runs = [];
  for (const n of nums) {
    const last = runs[runs.length - 1];
    if (last && n === last[1] + 1) last[1] = n; else runs.push([n, n]);
  }
  return runs.map(([a, b]) => (a === b ? `${a}` : b === a + 1 ? `${a}, ${b}` : `${a}–${b}`)).join(', ');
}
