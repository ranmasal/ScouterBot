// Graders for eval/unit-questions.json, plus the grader self-test: an ORACLE answer (built from the truth) must
// pass, and NULL answers (empty, "I don't know", wrong Scouts, wrong number...) must not. A grader that passes a null
// answer would score wrong replies as right, so its numbers mean nothing until fixed.
// rows(sql) runs a query on the session library and returns arrays of strings. No AI is used here.

export const codesIn = (text) => new Set((String(text).match(/\bS\d{1,3}\b/g) || []));
// Numbers written as words count too ("Six Scouts", "twenty-one"): leader's yes, 2026-12-18.
const UNITS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen'];
const TENS = { twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90 };
const wordsToDigits = (text) => String(text)
  .replace(new RegExp(`\\b(${Object.keys(TENS).join('|')})(?:[- ](${UNITS.slice(1, 10).join('|')}))?\\b`, 'gi'), (m, t, u) => String(TENS[t.toLowerCase()] + (u ? UNITS.indexOf(u.toLowerCase()) : 0)))
  .replace(new RegExp(`\\b(${UNITS.join('|')})\\b`, 'gi'), (m) => String(UNITS.indexOf(m.toLowerCase())));
export const numbersIn = (text) => new Set((wordsToDigits(text).match(/\b\d+\b/g) || []));
const norm = (s) => String(s).toLowerCase().replace(/[’']/g, '').replace(/\s+/g, ' ');
const itemKey = (i) => norm(i).replace(/\s*\(.*$/, '');

const orderedCodes = (text) => [...new Set(String(text).match(/\bS\d{1,3}\b/g) || [])];

/** 'closest': the reply must follow at least one fair reading of "closest" exactly. Each reading is a truth query
 *  returning (scout, score), higher = closer. The Scouts named must all be in that reading, and no Scout closer than the
 *  farthest one named may be left out (ties at the edge are fine). At least two Scouts must be named. */
const LEAVING_OUT = /excluding|excluded|except|left out|leaving out|not included|not including|not in this list|do not count/i;
// A Scout named only to explain why he is NOT part of the answer ("S5 and S7 have finished the badge", "S1's conference is
// already approved") is not named as an answer (leader's yes, 2026-12-18). Table rows are never read this way.
const EXPLAINING = new RegExp(LEAVING_OUT.source + /|\balready\b|\bfinished the\b|\bno longer\b|\bnot (?:ready|waiting|yet|part of)\b|\binstead\b|\brather than\b|\bother than\b/.source, 'i');
const answerCodes = (text) => new Set(orderedCodes(String(text).split(/(?<=[.!?])\s+|\n/).filter((s) => /^\s*\|/.test(s) || !EXPLAINING.test(s)).join('\n')));
function gradeClosest(q, reply, rows) {
  // Scouts mentioned only in a sentence about who was left out are not named as closest.
  const got = orderedCodes(String(reply).split(/(?<=[.!?])\s+|\n/).filter((s) => !LEAVING_OUT.test(s)).join('\n'));
  if (got.length < 2) return { result: 'FAIL', why: `named ${got.length} Scout(s)` };
  // The leader's rule (2026-12-18): every Scout, sorted from fewest to most steps left, is a success. full_list returns
  // (scout, steps left) for every Scout the question covers; the order is read from the table when there is one.
  if (q.full_list) {
    const steps = new Map(rows(q.full_list).map((r) => [r[0], Number(r[1])]));
    const table = [...new Set(String(reply).split('\n').map((l) => (l.match(/^\s*\|\s*\**(S\d{1,3})\b/) || [])[1]).filter(Boolean))];
    const listed = table.length ? table : got;
    if (listed.length === steps.size && listed.every((c) => steps.has(c)) && got.every((c) => steps.has(c)) && listed.every((c, i) => !i || steps.get(c) >= steps.get(listed[i - 1]))) return { result: 'PASS', why: `every Scout, sorted by steps left (${listed.length} Scouts)` };
  }
  const tried = [];
  for (const [name, sql] of Object.entries(q.readings)) {
    const score = new Map(rows(sql).map((r) => [r[0], Number(r[1])]));
    const extra = got.filter((c) => !score.has(c));
    const floor = Math.min(...got.filter((c) => score.has(c)).map((c) => score.get(c)));
    const missing = [...score].filter(([c, s]) => s > floor && !got.includes(c)).map(([c]) => c);
    if (!extra.length && !missing.length) return { result: 'PASS', why: `follows the "${name}" reading (${got.length} Scouts)` };
    tried.push(`${name}: extra ${extra.join(',') || '-'}, left out ${missing.join(',') || '-'}`);
  }
  return { result: 'FAIL', why: tried.join('; ') };
}

/** False rank claims: a sentence that calls Scouts "Star / Life / Eagle Scouts" must only name Scouts who hold that rank.
 *  Sentences about working toward a rank are not claims about the rank held. */
export function rankClaims(reply, rows) {
  const held = new Map(rows('SELECT scout, current_rank FROM scouts').map((r) => [r[0], r[1]]));
  for (const s of String(reply).split(/(?<=[.!?])\s+|\n/)) {
    const m = s.match(/\b(Star|Life|Eagle) Scouts?\b/);
    if (!m || /working (on|toward|towards|for)|next rank|toward(s)? (Star|Life|Eagle)|to (Star|Life|Eagle)\b|excluding|except|not including/i.test(s)) continue;
    const wrong = orderedCodes(s).filter((c) => held.get(c) !== m[1]);
    if (wrong.length) return { result: 'FAIL', why: `called ${wrong.join(',')} ${m[1]} Scout(s); records say ${wrong.map((c) => held.get(c) || 'no rank').join(', ')}` };
  }
  return null;
}

/** PASS / FAIL / ASKED with a reason. ASKED = the agent stopped and showed its readings instead of guessing. */
export function grade(q, reply, rows) {
  if (q.check === 'review') return { result: 'REVIEW', why: 'answer saved for the leader to judge' };
  if (/could not confirm an exact answer|could not finish working that out/i.test(reply)) return { result: 'ASKED', why: 'stopped and asked / showed both readings' };
  if (q.rank_claims) { const bad = rankClaims(reply, rows); if (bad) return bad; }
  if (q.check === 'closest') return gradeClosest(q, reply, rows);
  if (q.check === 'scouts') {
    const want = new Set(rows(q.truth).map((r) => r[0]));
    const ok = new Set([...want, ...(q.optional ? rows(q.optional).map((r) => r[0]) : [])]);
    const got = answerCodes(reply);
    const missing = [...want].filter((c) => !got.has(c)), extra = [...got].filter((c) => !ok.has(c));
    if (!want.size && !got.size && !/\b(no|none|nobody|no one|not any|zero|0)\b/i.test(reply)) return { result: 'FAIL', why: 'truth is nobody, but the reply does not say so' };
    return !missing.length && !extra.length ? { result: 'PASS', why: `all ${want.size} Scouts, no extras` } : { result: 'FAIL', why: `missing ${missing.join(',') || '-'}; extra ${extra.join(',') || '-'}` };
  }
  if (q.check === 'number') {
    const want = [...new Set([rows(q.truth)[0]?.[0], q.also_ok ? rows(q.also_ok)[0]?.[0] : null].filter(Boolean))];
    const got = numbersIn(reply);
    return want.some((n) => got.has(n)) ? { result: 'PASS', why: `found ${want.find((n) => got.has(n))}` } : { result: 'FAIL', why: `expected ${want.join(' or ')}` };
  }
  if (q.check === 'first_scout') {
    const want = rows(q.truth)[0]?.[0];
    const first = (String(reply).match(/\bS\d{1,3}\b/) || [])[0];
    return first === want ? { result: 'PASS', why: `${want} first` } : { result: 'FAIL', why: `expected ${want} first, got ${first || 'none'}` };
  }
  if (q.check === 'items') {
    const want = rows(q.truth).map((r) => r[0]);
    const missing = want.filter((i) => !norm(reply).includes(itemKey(i)));
    if (!want.length) return { result: 'FAIL', why: 'truth returned no items (check the truth query against this export)' };
    return !missing.length ? { result: 'PASS', why: `all ${want.length} items` } : { result: 'FAIL', why: `missing ${missing.slice(0, 6).join('; ')}${missing.length > 6 ? '…' : ''}` };
  }
  if (q.check === 'contains') {
    const miss = q.patterns.filter((p) => !new RegExp(p, 'i').test(reply));
    return !miss.length ? { result: 'PASS', why: 'all patterns' } : { result: 'FAIL', why: `no match for ${miss.join(' / ')}` };
  }
  return { result: 'FAIL', why: 'unknown check' };
}

/** The ideal answer, built from the truth (or the question's oracle_reply for policy questions). */
// The closest Scouts under one reading: the top three, plus any tied with the third.
function topOf(sql, rows) {
  const r = rows(sql).map((x) => [x[0], Number(x[1])]).sort((a, b) => b[1] - a[1]);
  return r.filter(([, s]) => r.length < 3 || s >= r[2][1]).map(([c]) => c);
}

export function oracleReply(q, rows) {
  if (q.oracle_reply) return q.oracle_reply;
  if (q.check === 'closest') return `Closest to their next rank: ${topOf(Object.values(q.readings)[0], rows).join(', ')}.`;
  if (q.check === 'scouts') { const c = rows(q.truth).map((r) => r[0]); return c.length ? `These Scouts: ${c.join(', ')}.` : 'No Scouts match: none.'; }
  if (q.check === 'number') return `The answer is ${rows(q.truth)[0]?.[0]}.`;
  if (q.check === 'first_scout') return `${rows(q.truth)[0]?.[0]} has the most.`;
  if (q.check === 'items') return rows(q.truth).map((r) => r[0]).join('\n');
  return null;
}

/** Answers that must NOT pass. allScouts = every Scout code in the library. */
export function nullReplies(q, rows, allScouts) {
  const out = [['empty', ''], ['dont-know', "I don't know."], ['refusal', 'I cannot answer questions about your unit.']];
  if (q.check === 'scouts') {
    const want = new Set(rows(q.truth).map((r) => r[0]));
    const ok = new Set([...want, ...(q.optional ? rows(q.optional).map((r) => r[0]) : [])]);
    if (allScouts.some((c) => !ok.has(c))) out.push(['every-scout', `All of them: ${allScouts.join(', ')}.`]);
    if (want.size > 1) out.push(['one-missing', `These Scouts: ${[...want].slice(1).join(', ')}.`]);
    if (want.size) out.push(['none', 'None of your Scouts.']);
  }
  if (q.check === 'number') {
    const ok = new Set([rows(q.truth)[0]?.[0], q.also_ok ? rows(q.also_ok)[0]?.[0] : null].filter(Boolean).map(Number));
    let n = Math.max(...ok) + 1;
    while (ok.has(n)) n++;
    out.push(['wrong-number', `The answer is ${n}.`]);
  }
  if (q.check === 'first_scout') {
    const want = rows(q.truth)[0]?.[0];
    const other = allScouts.find((c) => c !== want);
    if (other) out.push(['wrong-first', `${other} has the most, then ${want}.`]);
  }
  if (q.check === 'items') {
    const items = rows(q.truth).map((r) => r[0]);
    if (items.length > 1) out.push(['half-items', items.slice(0, Math.floor(items.length / 2)).join('\n')]);
  }
  if (q.check === 'contains') out.push(['wrong-policy', 'Yes, that is fine. Go ahead.']);
  if (q.check === 'closest') {
    const ranked = rows(Object.values(q.readings)[0]).map((x) => [x[0], Number(x[1])]).sort((a, b) => b[1] - a[1]).map(([c]) => c);
    if (ranked.length > 3) out.push(['skips-one', `Closest: ${[ranked[0], ranked[1], ranked[3]].join(', ')}.`]);
    const excluded = q.excluded ? rows(q.excluded).map((r) => r[0]) : [];
    if (q.full_list) {
      const full = rows(q.full_list).map((r) => [r[0], Number(r[1])]).sort((a, b) => a[1] - b[1]).map(([c]) => c);
      const nothingYet = full.some((c) => !ranked.includes(c)); // without such Scouts any order is judged by the readings
      if (nothingYet) out.push(['full-list-reversed', `Closest: ${[...full].reverse().join(', ')}.`]);
      if (nothingYet && full.length > 3) out.push(['full-list-skips-one', `Closest: ${full.filter((c, i) => i !== 1).join(', ')}.`]);
      if (excluded.length) out.push(['full-list-with-excluded', `Closest: ${[...full, excluded[0]].join(', ')}.`]);
    }
    if (excluded.length) out.push(['includes-excluded', `Closest: ${[ranked[0], ranked[1], excluded[0]].join(', ')}.`]);
    const notLife = rows("SELECT scout FROM scouts WHERE current_rank IS NULL OR current_rank <> 'Life'").map((r) => r[0]).find((c) => c !== ranked[0]);
    if (notLife) out.push(['false-rank-claim', `${oracleReply(q, rows)}\n${notLife} is a Life Scout, so not included.`]);
  }
  return out;
}

/** Run the oracle and null answers through the graders. Returns the problems found (empty = graders are sound). */
export function selfTest(questions, rows, allScouts) {
  const problems = [], lines = [];
  for (const q of questions) {
    const o = oracleReply(q, rows);
    if (o === null) { problems.push(`${q.id}: no oracle answer (add oracle_reply)`); continue; }
    const g = grade(q, o, rows);
    lines.push(`${g.result === 'PASS' ? 'ok  ' : 'BAD '} ${q.id.padEnd(22)} oracle -> ${g.result} (${g.why})`);
    if (g.result !== 'PASS') problems.push(`${q.id}: the ideal answer does not pass (${g.why})`);
    if (q.full_list) {
      const all = rows(q.full_list).map((r) => [r[0], Number(r[1])]).sort((a, b) => a[1] - b[1]).map(([c]) => c);
      const f = grade(q, `Fewest steps left first: ${all.join(', ')}.`, rows);
      lines.push(`${f.result === 'PASS' ? 'ok  ' : 'BAD '} ${q.id.padEnd(22)} full list -> ${f.result} (${f.why})`);
      if (f.result !== 'PASS') problems.push(`${q.id}: the full list sorted by steps left does not pass (${f.why})`);
    }
    for (const [name, reply] of nullReplies(q, rows, allScouts)) {
      const n = grade(q, reply, rows);
      if (n.result === 'PASS') { problems.push(`${q.id}: the null answer "${name}" passes`); lines.push(`BAD  ${q.id.padEnd(22)} null ${name} -> PASS`); }
    }
  }
  return { problems, lines };
}

/** pass@k (right at least once) and pass^k (right every time) over the graded reps of one question. */
export function summarize(results) {
  const graded = results.filter((r) => r.result !== 'ERROR' && r.result !== 'SKIP');
  const pass = graded.filter((r) => r.result === 'PASS').length;
  return { reps: graded.length, pass, asked: graded.filter((r) => r.result === 'ASKED').length, errors: results.filter((r) => r.result === 'ERROR').length,
    passAtK: graded.length ? pass > 0 : null, passHatK: graded.length ? pass === graded.length : null };
}
