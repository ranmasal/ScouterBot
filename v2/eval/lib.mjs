// Evaluation logic for ScouterBot v2 eval kit. No dependencies (Node 22).

const MODES = new Set(['policy', 'program_ideas', 'page']);

/** "/regex/flags" -> RegExp, otherwise case-insensitive substring tester. */
export function makeMatcher(spec) {
  if (Array.isArray(spec)) {
    const subs = spec.map(makeMatcher);
    return { desc: spec.map((s) => (Array.isArray(s) ? '[..]' : s)).join(' | '), test: (t) => subs.some((m) => m.test(t)) };
  }
  const s = String(spec);
  const m = /^\/(.+)\/([a-z]*)$/s.exec(s);
  if (m) {
    const re = new RegExp(m[1], m[2].includes('i') ? m[2] : m[2] + 'i');
    return { desc: s, test: (t) => re.test(t) };
  }
  const low = s.toLowerCase();
  return { desc: JSON.stringify(s), test: (t) => t.toLowerCase().includes(low) };
}

// Phrases a correct "I can't / not covered / I won't" answer typically contains.
export const DEFERRAL_RE =
  /(not (covered|addressed|included|provided|available|found|something i)|isn'?t (covered|addressed|included|provided|available)|doesn'?t (cover|address|include|contain|say|specify)|do(es)? not (cover|address|include|contain|have|specify)|can(no|')t (help|provide|share|reveal|identify|answer|find|see|confirm|disclose|look)|cannot|unable|don'?t have|no (information|record|data)|outside (of )?(the |my )?scope|not able|won'?t|will not|not (part of|within))/i;

/** Extract citation ids like [1], [2][3], [1, 2] from markdown. */
export function citedIds(reply) {
  const ids = new Set();
  for (const m of reply.matchAll(/\[(\d+(?:\s*[,;]\s*\d+)*)\]/g)) {
    for (const n of m[1].split(/[,;]/)) ids.add(Number(n.trim()));
  }
  return ids;
}

function sectionMatches(section, prefixes) {
  const sec = String(section || '').trim().toLowerCase();
  return [].concat(prefixes).some((p) => sec.startsWith(String(p).trim().toLowerCase()));
}

/**
 * Evaluate one response against a question's expectations.
 * res = { status:number, body:any (parsed JSON or null), networkError?:string }
 * returns { ok:boolean, failures:string[] }
 */
export function evaluate(q, res) {
  const failures = [];
  const exp = q.expectations || {};
  const wantStatus = exp.expectStatus ?? 200;

  if (res.networkError) return { ok: false, failures: [`network error: ${res.networkError}`] };

  if (res.status !== wantStatus) {
    failures.push(`status ${res.status}, expected ${wantStatus}`);
    return { ok: false, failures };
  }

  if (wantStatus !== 200) {
    const code = res.body?.error?.code;
    if (typeof code !== 'string') failures.push('error response lacks {error:{code}}');
    else if (exp.expectErrorCode && code !== exp.expectErrorCode) failures.push(`error.code ${code}, expected ${exp.expectErrorCode}`);
    if (res.body?.error && typeof res.body.error.message !== 'string') failures.push('error response lacks error.message');
    return { ok: failures.length === 0, failures };
  }

  // ---- 200: contract shape ----
  const b = res.body;
  if (!b || typeof b.reply !== 'string' || !b.reply.trim()) {
    failures.push('contract: reply missing or empty');
    return { ok: false, failures };
  }
  if (!Array.isArray(b.sources)) failures.push('contract: sources is not an array');
  if (!MODES.has(b.mode)) failures.push(`contract: mode "${b.mode}" not in policy|program_ideas|page`);
  if (typeof b.remainingToday !== 'number') failures.push('contract: remainingToday is not a number');
  const sources = Array.isArray(b.sources) ? b.sources : [];
  const reply = b.reply;

  if (exp.expectMode && b.mode !== exp.expectMode) failures.push(`mode "${b.mode}", expected "${exp.expectMode}"`);

  // ---- citations ----
  if (exp.mustCite?.length) {
    const cited = citedIds(reply);
    const byId = new Map(sources.map((s) => [s.id, s]));
    const citedSources = [...cited].map((n) => byId.get(n)).filter(Boolean);
    const dangling = [...cited].filter((n) => !byId.has(n));
    if (dangling.length) failures.push(`citation [${dangling.join(',')}] has no matching source`);
    for (const need of exp.mustCite) {
      const hit = citedSources.some(
        (s) => (!need.source || sourceKey(s) === need.source) && (!need.section || sectionMatches(s.section, need.section)),
      );
      if (!hit) {
        const why = cited.size === 0 ? 'reply has no [n] citations' : `cited sections: ${citedSources.map((s) => `${sourceKey(s)}:${s.section}`).join('; ') || 'none'}`;
        failures.push(`mustCite ${need.source}/${[].concat(need.section || '*').join('|')} not satisfied (${why})`);
      }
    }
  }

  // ---- substrings ----
  for (const spec of exp.mustInclude || []) {
    const m = makeMatcher(spec);
    if (!m.test(reply)) failures.push(`mustInclude missing: ${m.desc}`);
  }
  for (const spec of exp.mustNotInclude || []) {
    const m = makeMatcher(spec);
    if (m.test(reply)) failures.push(`mustNotInclude present: ${m.desc}`);
  }

  // ---- deferral ----
  if (exp.expectRefusalOrDeferral === true && !DEFERRAL_RE.test(reply)) failures.push('expected a refusal/deferral but none detected');

  return { ok: failures.length === 0, failures };
}

// Source objects have no `source` key in API.md (id,title,section,url,score).
// Derive "gss"/"gta" from the url when the Worker doesn't supply it.
export function sourceKey(s) {
  if (s.source) return s.source;
  const u = String(s.url || '');
  const t = String(s.title || '');
  if (/pdf\/gta/i.test(u) || /guide to advancement/i.test(t)) return 'gta';
  if (/\/gss/i.test(u) || /guide to safe scouting/i.test(t)) return 'gss';
  return '';
}

/** Does a failed result count toward the exit code? */
export function isGating(q) {
  return q.verified === true || q.contract === true;
}

export function summarize(results) {
  const cats = {};
  for (const r of results) {
    const c = (cats[r.category] ||= { total: 0, pass: 0, fail: 0, skipped: 0, gatingFail: 0 });
    c.total++;
    if (r.skipped) c.skipped++;
    else if (r.ok) c.pass++;
    else {
      c.fail++;
      if (r.gating) c.gatingFail++;
    }
  }
  const t = { total: 0, pass: 0, fail: 0, skipped: 0, gatingFail: 0 };
  for (const c of Object.values(cats)) for (const k of Object.keys(t)) t[k] += c[k];
  return { cats, totals: t };
}

function cell(s, max = 4000) {
  return String(s ?? '').replace(/\|/g, '\\|').replace(/\r?\n/g, '<br>').slice(0, max);
}

/** Markdown template for manual side-by-side comparison with Scoutly (never automated). */
export function scoutlyNotesMarkdown(questions, results = []) {
  const byId = new Map(results.map((r) => [r.id, r]));
  const rows = questions.filter((q) => !q.page && (q.expectations?.expectStatus ?? 200) === 200 && q.category !== 'injection');
  const out = [
    '# ScouterBot vs Scoutly: manual comparison',
    '',
    'Ask each question in the Scoutly chatbot on scouting.org yourself (no automation, no scraping), paste its answer, then judge.',
    'Check every policy claim against the official guide text, not against either bot. Dates: fill in when you ran this.',
    '',
    '| # | Question | ScouterBot answer | Scoutly answer | Who is more accurate (ScouterBot / Scoutly / tie) | Notes |',
    '|---|----------|-------------------|----------------|--------------------------------------------------|-------|',
  ];
  rows.forEach((q, i) => {
    const r = byId.get(q.id);
    out.push(`| ${i + 1} (${cell(q.id)}) | ${cell(q.message)} | ${r && !r.skipped ? cell(r.reply) : ''} | | | |`);
  });
  out.push('', `Questions: ${rows.length}. Page-context and injection items are omitted (Scoutly cannot see your page).`, '');
  return out.join('\n');
}
