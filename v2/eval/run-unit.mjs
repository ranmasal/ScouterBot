// The unit-data eval: the leader's real questions (eval/unit-questions.json), expected answers computed from the
// export by truth SQL, answered by the live agent exactly as the side panel does (same loop, extension/src/agent-loop.js;
// session library and checked lookups on this computer; names never sent).
//
// Free (no AI):
//   node eval/run-unit.mjs <export.csv> --truth        expected answer of every question
//   node eval/run-unit.mjs <export.csv> --selftest     grader check: ideal answers must pass, wrong answers must not
//   node eval/run-unit.mjs <export.csv> --estimate     expected neurons for a run (from past runs)
//   node eval/run-unit.mjs --history                   past runs
// Costs neurons (needs AI_BUDGET_OK=<neurons> in the environment; the run stops before going over it):
//   node eval/run-unit.mjs <export.csv> [--reps 3] [--only id1,id2] [--questions file.json] [--worker https://...]
//
// Each run writes eval/runs/<run id>/ (one trajectory file per question and rep, errors.jsonl) and appends a summary
// line to eval/runs.jsonl. Plumbing failures (allowance used up, network, server errors) are ERRORS, kept out of the
// pass rate. ASKED = the agent stopped and showed its readings instead of guessing.
import { readFileSync, writeFileSync, appendFileSync, mkdirSync, existsSync, unlinkSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { basename, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { bankOf, parseHoldout } from './holdout.mjs';
import { grade, selfTest, summarize } from './unit-grade.mjs';
import { LIVE_KINDS, approvalProblems, readApprovals, reservedUnder, spentUnder } from '../.claude/hooks/rules-lib.mjs';

const args = process.argv.slice(2);
const opt = (k) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : null; };
const flagValues = new Set(['--only', '--worker', '--origin', '--reps', '--questions', '--resume', '--regrade', '--agent', '--holdout', '--reports', '--bank', '--extension'].map((k) => opt(k)).filter(Boolean));
const csvPath = args.find((a) => !a.startsWith('--') && !flagValues.has(a));
const here = (p) => new URL(p, import.meta.url);
const HISTORY = here('./runs.jsonl');
const DEFAULT_NEURONS_PER_Q = 150; // used only until a measured run exists

// A resumed run appends a new line for the whole run; the earlier, partial line of that run is then superseded.
function history() {
  if (!existsSync(HISTORY)) return [];
  const all = readFileSync(HISTORY, 'utf8').split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
  return all.filter((r, i) => !all.slice(i + 1).some((later) => later.runId === r.runId));
}
function printHistory(n = 8) {
  const h = history().slice(-n);
  if (!h.length) { console.log('No runs yet.'); return; }
  console.log('\nRUN HISTORY (most recent last)');
  console.log('run id               split   export          answers  pass rate         pass@k  pass^k  asked errors skipped neurons');
  for (const r of h) console.log(`${r.runId.padEnd(20)} ${String(r.split).padEnd(7)} ${String(r.export && r.export.file || '').replace(/^.*?(\d{8})?\.csv$/i, (m, d) => d || m).slice(-15).padEnd(15)} ${String(r.graded).padStart(7)}  ${(r.passRate === null ? '-' : (r.passRate * 100).toFixed(0) + '%').padStart(4)} ${r.spread ? `(${r.spread})`.padEnd(12) : ''.padEnd(12)} ${String(r.passAtK).padStart(6)}  ${String(r.passHatK).padStart(6)}  ${String(r.asked).padStart(5)} ${String(r.errors).padStart(6)} ${String(r.skipped).padStart(7)} ${String(r.neurons ?? '?').padStart(7)}`);
}
if (args.includes('--history')) { printHistory(50); process.exit(0); }
if (!csvPath) { console.error('usage: node eval/run-unit.mjs <export.csv> [--truth | --selftest | --estimate | --reps n --only ids --questions file]'); process.exit(2); }

// The vendored sql.js browser build, loaded as a script (no install).
const vendor = (n) => here(`../extension/vendor/sqljs/${n}`);
const mod = { exports: {} };
new Function('module', 'exports', 'require', '__dirname', readFileSync(vendor('sql-wasm.js'), 'utf8'))(mod, mod.exports, createRequire(import.meta.url), '.');
const SQL = await mod.exports({ wasmBinary: readFileSync(vendor('sql-wasm.wasm')) });
// --extension <folder>: another version's extension code (its tools run on this computer), to compare an earlier version
// with its own Worker (--worker <its address>), without putting it live.
const ext = opt('--extension') ? pathToFileURL(`${resolve(opt('--extension'))}/`) : here('../extension/');
const { createLibrary } = await import(new URL('src/library/db.js', ext));
const { maskForTroop } = await import(new URL('src/advancement/digest.js', ext));
const { runAgentLoop, unitLibraryTool, unitTools3 } = await import(new URL('src/agent-loop.js', ext));
// --agent v2 (default, /api/agent) or v3 (/api/agent3, purpose-built tools; docs/AGENT-V3-DESIGN.md).
const agentVersion = opt('--agent') === 'v3' ? 'v3' : 'v2';

const csv = readFileSync(csvPath, 'utf8');
const lib = createLibrary(SQL);
const t = lib.loadAdvancements(csv);
// --reports a.csv,b.csv: the other Scoutbook reports, as the leader adds them in Settings (no names printed).
if (opt('--reports')) {
  const { reportKind } = await import(new URL('src/library/reports.js', ext));
  for (const f of opt('--reports').split(',')) { const text = readFileSync(f, 'utf8'), kind = reportKind(text); console.log(basename(f), '->', kind ? JSON.stringify(lib.loadReport(kind, text)) : 'not a report ScouterBot reads'); }
}
const rows = (sql) => { const out = lib.query(sql, { maxRows: 100000, maxChars: 10_000_000 }); const lines = out.split('\n').filter((l) => l && !/^\(/.test(l)); return /row\(s\)$/.test(lines[0] || '') ? lines.slice(2).map((l) => l.split('\t')) : []; };
const allScouts = rows('SELECT scout FROM scouts ORDER BY scout').map((r) => r[0]);
const exportInfo = { file: basename(csvPath), sha: createHash('sha256').update(csv).digest('hex').slice(0, 12) };

const qFile = opt('--questions') ? new URL(opt('--questions'), `file:///${process.cwd().replace(/\\/g, '/')}/`) : here('./unit-questions.json');
let qset = JSON.parse(readFileSync(qFile, 'utf8'));

// --holdout <file>: the leader's held-out questions in plain words, kept out of Claude's sight. Format:
//   Q: Who still needs their Firem'n Chit?
//   A: Alex Avery, Blake Brown          (names, a number, or "nobody"; anything else is saved for the leader to judge)
// Names become Scout codes here; the runner prints ids and results only, never the questions or answers.
if (opt('--holdout')) {
  // --bank new|old: the file keeps used questions beside unseen ones; a score counts only on questions never used to fix anything.
  let items;
  try { items = bankOf(parseHoldout(readFileSync(opt('--holdout'), 'utf8')), opt('--bank')); }
  catch (e) { console.error(`Held-out file: ${e.message}.`); process.exit(2); }
  const people = [...t.codeOf].map(([s, code]) => ({ code, full: String(s.name || '').toLowerCase().replace(/\s+/g, ' ').trim() }));
  const byName = (tok) => {
    const x = tok.toLowerCase().replace(/[.\s]+$/, '').replace(/\s+/g, ' ').trim();
    const exact = people.filter((p) => p.full === x);
    if (exact.length === 1) return exact[0].code;
    const part = people.filter((p) => p.full.split(' ').includes(x) || p.full.startsWith(x + ' ') || p.full.endsWith(' ' + x));
    return part.length === 1 ? part[0].code : null;
  };
  let kinds = { names: 0, number: 0, nobody: 0, review: 0 }, unmatched = 0;
  const questions = items.map((x) => {
    const id = x.id, category = x.section ? `section ${x.section}` : 'holdout'; // the heading itself stays in the file
    // An answer left blank, or still the example line from the instructions, means "the leader judges this by hand".
    const a = /names separated by commas|a number, or ["“]?nobody/i.test(x.a) ? '' : x.a.trim();
    if (/^(nobody|none|no one|no scouts?|zero|0)\.?$/i.test(a)) { kinds.nobody++; return { id, category, q: x.q, check: 'scouts', truth: 'SELECT scout FROM scouts WHERE 0' }; }
    if (/^\d+\.?$/.test(a)) { kinds.number++; return { id, category, q: x.q, check: 'number', truth: `SELECT ${parseInt(a, 10)}` }; }
    const toks = a.split(/,|;|\band\b|\n/i).map((s) => s.trim()).filter(Boolean);
    const codes = toks.map(byName);
    if (toks.length && codes.every(Boolean)) { kinds.names++; return { id, category, q: x.q, check: 'scouts', truth: codes.map((c) => `SELECT '${c}'`).join(' UNION ALL ') }; }
    unmatched += codes.filter((c) => !c).length;
    kinds.review++;
    return { id, category, q: x.q, check: 'review', answer: a };
  });
  qset = { split: 'holdout', questions };
  console.log(`Held-out file: ${questions.length} question(s): ${kinds.names} answered with names, ${kinds.number} with a number, ${kinds.nobody} with "nobody", ${kinds.review} for you to judge by hand${unmatched ? ` (in those, ${unmatched} part(s) did not match a Scout's name; if one was meant to be a name, check its spelling)` : ''}.`);
  if (args.includes('--check')) process.exit(0);
}
// --resume <run id>: finish a run that stopped early (budget, allowance, refusal). Answers already graded are kept and
// not paid for again; only skipped and errored (question, rep) pairs run. Needs the same export as the original run.
const resumeId = opt('--resume');
const prior = resumeId ? JSON.parse(readFileSync(here(`./runs/${resumeId}/summary.json`), 'utf8')) : null;
if (prior && (prior.agent || 'v2') !== (opt('--agent') === 'v3' ? 'v3' : 'v2')) { console.error(`Not resumed: run ${resumeId} used agent ${prior.agent || 'v2'}; pass --agent ${prior.agent || 'v2'}.`); process.exit(2); }
if (prior && prior.export.sha !== exportInfo.sha) { console.error(`Not resumed: run ${resumeId} used export ${prior.export.file} (${prior.export.sha}); this is ${exportInfo.file} (${exportInfo.sha}). Answers from different data cannot be mixed.`); process.exit(2); }
const priorIds = prior ? new Set(prior.results.map((r) => r.id)) : null;
const only = opt('--only') ? new Set(opt('--only').split(',')) : priorIds;
const set = qset.questions.filter((q) => !only || only.has(q.id));
const split = qset.split || basename(String(qFile.pathname || qFile)).replace(/\.json$/, '');
const reps = Math.max(1, Math.min(10, Number(opt('--reps')) || (prior ? prior.reps : 1)));
const kept = new Map((prior ? prior.results : []).filter((r) => ['PASS', 'FAIL', 'ASKED'].includes(r.result)).map((r) => [`${r.id}|${r.rep}`, r]));

if (args.includes('--truth')) {
  for (const q of set) {
    if (q.readings) {
      for (const [name, sql] of Object.entries(q.readings)) {
        const r = rows(sql).map((x) => [x[0], Number(x[1])]).sort((a, b) => b[1] - a[1]);
        console.log(`${q.id.padEnd(22)} ${name}: ${r.slice(0, 8).map(([c, s]) => `${c} ${s}`).join(', ')}${r.length > 8 ? ' …' : ''}`);
      }
      continue;
    }
    if (q.check === 'review') { console.log(`${q.id.padEnd(22)} (for the leader to judge)`); continue; }
    if (!q.truth) { console.log(`${q.id.padEnd(22)} (policy: ${q.patterns.join(' | ')})`); continue; }
    const r = rows(q.truth).map((x) => x.join(' '));
    // Held-out answers stay out of sight: counts only.
    if (split === 'holdout') { console.log(`${q.id.padEnd(22)} ${r.length} row(s)`); continue; }
    console.log(`${q.id.padEnd(22)} ${r.length} row(s): ${r.slice(0, 30).join(', ')}${r.length > 30 ? ' …' : ''}`);
  }
  process.exit(0);
}

// --tools-check (no AI): agent v3's tools, called the way a correct agent would (eval/v3-tool-oracle.json), must
// answer every unit question exactly. The result table becomes the reply and is graded like a real answer.
if (args.includes('--tools-check')) {
  const { runUnitTool, placeResults } = await import('../extension/src/agent/tools.js');
  const oracle = JSON.parse(readFileSync(here('./v3-tool-oracle.json'), 'utf8')).calls;
  let bad = 0;
  for (const q of set) {
    const c = oracle[q.id];
    if (!c) { console.log(`skip  ${q.id.padEnd(22)} (not a unit-data question)`); continue; }
    const out = runUnitTool(lib, c.tool, c.args, 1);
    const reply = (c.reply ? c.reply.replace('{rows}', out.result.rows.length) + '\n' : '') + placeResults('[[result 1]]', new Map([[1, out.result]]));
    const g = grade(q, reply, rows);
    if (g.result !== 'PASS') bad++;
    console.log(`${g.result.padEnd(5)} ${q.id.padEnd(22)} ${c.tool} -> ${out.result.rows.length} row(s)  ${g.why}`);
    if (g.result !== 'PASS' || args.includes('--show')) console.log(out.text.split('\n').slice(0, 8).map((l) => '      ' + l.slice(0, 160)).join('\n'));
  }
  console.log(bad ? `\n${bad} question(s) the tools do not answer exactly.` : '\nEvery unit question is answered exactly by one tool call.');
  process.exit(bad ? 1 : 0);
}

// Questions the leader judges by hand ('review') have no automatic grader to test.
const st = selfTest(set.filter((q) => q.check !== 'review'), rows, allScouts);
if (args.includes('--selftest')) {
  console.log(st.lines.join('\n'));
  console.log(st.problems.length ? `\nGRADER PROBLEMS (${st.problems.length}):\n- ${st.problems.join('\n- ')}` : `\nGraders sound: every ideal answer passes and no wrong answer passes (${set.filter((q) => q.check !== 'review').length} questions${set.some((q) => q.check === 'review') ? `; ${set.filter((q) => q.check === 'review').length} judged by hand` : ''}).`);
  process.exit(st.problems.length ? 1 : 0);
}

// Neurons per answered question (errors are refused before any AI call, so they cost nothing and are not counted).
const measured = history().filter((r) => r.neurons && r.graded > 0);
const perQ = measured.length ? Math.round(measured.reduce((a, r) => a + r.neurons, 0) / measured.reduce((a, r) => a + r.graded, 0)) : DEFAULT_NEURONS_PER_Q;
const toRun = set.length * reps - [...kept.keys()].filter((k) => set.some((q) => k.startsWith(q.id + '|'))).length;
const estimate = perQ * toRun;
const estimateLine = `${prior ? `Resuming ${resumeId}: ${toRun} of ${set.length * reps} answers still to get, ` : ''}${set.length} question(s) x ${reps} rep(s) at about ${perQ} neurons each (${measured.length ? `average of ${measured.length} past run(s)` : 'a guess: no measured run yet'}) = about ${estimate} neurons. Free allowance: 10,000 a day.`;
if (args.includes('--estimate')) { console.log(estimateLine); process.exit(0); }

// --regrade <run id> (no AI): score a run's saved answers again with the current graders and expected answers, after
// the leader corrects one. Prints old -> new; the run's own record is not changed.
if (opt('--regrade')) {
  const id = opt('--regrade');
  const old = JSON.parse(readFileSync(here(`./runs/${id}/summary.json`), 'utf8'));
  if (old.export.sha !== exportInfo.sha) { console.error(`Not regraded: run ${id} used ${old.export.file} (${old.export.sha}); this is ${exportInfo.file}. Use the same export.`); process.exit(2); }
  const byId = Object.fromEntries(qset.questions.map((q) => [q.id, q]));
  let pass = 0, graded = 0;
  for (const r of old.results) {
    if (!['PASS', 'FAIL', 'ASKED'].includes(r.result) || !byId[r.id]) continue;
    const t = JSON.parse(readFileSync(here(`./runs/${id}/trajectories/${r.id}-r${r.rep}.json`), 'utf8'));
    const g = grade(byId[r.id], t.reply, rows);
    graded++; if (g.result === 'PASS') pass++;
    if (g.result !== r.result) console.log(`${r.result.padEnd(5)} -> ${g.result.padEnd(5)} r${r.rep} ${r.id.padEnd(22)} ${g.why}`);
  }
  console.log(`\nRun ${id} regraded: ${pass}/${graded} = ${Math.round((pass / graded) * 100)}% (was ${old.pass}/${old.graded} = ${Math.round(old.passRate * 100)}%). Answers whose result did not change are not listed.`);
  process.exit(0);
}

// ---- live run ----
const budget = Number(process.env.AI_BUDGET_OK);
if (!Number.isFinite(budget) || budget <= 0) {
  console.error(`Not run: a live run spends Workers AI neurons. ${estimateLine}\nAsk the leader, then set AI_BUDGET_OK=<approved neurons>. The run stops before going over it.`);
  process.exit(2);
}
if (st.problems.length) { console.error(`Not run: the graders are unsound (run --selftest):\n- ${st.problems.join('\n- ')}`); process.exit(1); }

// The leader's yes covers the whole test, not each run of it (2026-12-24): a test of several runs stays inside one total,
// and the questions it may ask depend on what the yes was for.
const approvalId = process.env.APPROVAL || '';
const refuseRun = (m) => { console.error(`Not run: ${m}`); process.exit(2); };
const why = approvalProblems(approvalId);
if (why.length) refuseRun(`approval "${approvalId}" does not count:\n- ${why.join('\n- ')}`);
const approval = readApprovals().find((a) => a.id === approvalId);
if (!LIVE_KINDS.includes(approval.kind)) refuseRun(`a "${approval.kind}" approval does not cover a live run.`);
if (approval.kind === 'held-out' && split !== 'holdout') refuseRun('this yes was for held-out questions (--holdout <file>).');
if (approval.kind === 'breakage-check' && (opt('--only') || split === 'holdout')) refuseRun('this yes was for the whole known set (no --only).');
if (approval.kind === 'real-miss' && split === 'holdout') refuseRun('this yes was for a miss the leader reported, not for held-out questions.');
if (prior && prior.approval !== approvalId) refuseRun(`run ${resumeId} belongs to another approval (${prior.approval || 'none'}).`);
const left = approval.neurons - spentUnder(approvalId) - reservedUnder(approvalId);
if (budget > left) refuseRun(`AI_BUDGET_OK=${budget} is more than what is left of approval "${approvalId}": ${Math.round(left)} of ${approval.neurons} neurons.`);

const worker = opt('--worker') || 'https://scouterbot.scouterbot.workers.dev';
const origin = opt('--origin') || 'chrome-extension://ghicmmeoggijcobelkfdelehkdjgmogj';
const runId = resumeId || new Date().toISOString().replace(/[-:]/g, '').replace(/\..*/, '').replace('T', '-');
const dir = here(`./runs/${runId}/`);
mkdirSync(here(`./runs/${runId}/trajectories/`), { recursive: true });
// Set aside until this run has reported. If it dies first, the file stays and the whole amount counts as spent.
const active = here(`./runs/active-${runId}.json`);
writeFileSync(active, JSON.stringify({ approval: approvalId, budget }));
// Between two requests of one question: one answer can cost ten times the average (1,305 and 562 neurons were seen).
const HEADROOM = 150; // about the most one request to the Worker has cost
let questionSpent = 0;

class PlumbingError extends Error { constructor(kind, status, message) { super(message); this.kind = kind; this.status = status; } }
async function ask(question) {
  const installId = 'eval-' + Math.random().toString(36).slice(2, 10);
  const masked = maskForTroop(question, t.model, t.codeOf).masked;
  const post = async (body) => {
    let r;
    try { r = await fetch(`${worker}/api/${agentVersion === 'v3' ? 'agent3' : 'agent'}`, { method: 'POST', headers: { 'content-type': 'application/json', origin }, body: JSON.stringify({ installId, pickRows: true, ...body }) }); }
    catch (e) { throw new PlumbingError('network', 0, String(e.message || e)); }
    const j = await r.json().catch(() => ({}));
    if (!r.ok) {
      const kind = r.status === 429 ? (j.error && j.error.scope === 'global' ? 'allowance' : 'rate_limited') : r.status >= 500 ? 'upstream' : 'bad_request';
      throw new PlumbingError(kind, r.status, (j.error && j.error.message) || `HTTP ${r.status}`);
    }
    return j;
  };
  const v3 = agentVersion === 'v3' ? unitTools3(lib) : null;
  const runTool = async (call, a) => (v3 ? v3.run(call.name, a) : unitLibraryTool(lib, call.name, a)) ?? (call.name === 'read_current_page' ? 'No page is open.' : 'Unknown tool.');
  questionSpent = 0;
  const out = await runAgentLoop({ post, messages: [{ role: 'user', content: masked }], runTool,
    onRound: (res) => { questionSpent += Number(res.neurons) || 0; },
    beforeRound: (messages, round) => (round && spent + questionSpent + HEADROOM > budget ? { stop: 'budget' } : null) });
  if (out.stopped) throw new PlumbingError('budget', 0, `stopped inside the question after ${Math.round(questionSpent)} neurons`);
  // v3 replies place result tables with [[result n]]; the eval grades what the leader would see.
  const reply = out.exhausted ? 'could not finish working that out (rounds ran out)' : v3 ? v3.place(out.reply) : out.reply;
  return { masked, ...out, reply, rawReply: out.reply };
}

console.log(`Run ${runId}: ${estimateLine}\nBudget AI_BUDGET_OK=${budget}. Export ${exportInfo.file} (${exportInfo.sha}). Worker ${worker}.\n`);
const results = []; // { id, category, rep, result, why, neurons, seconds }
let spent = 0, stopWhy = null, unmetered = false;
for (let rep = 1; rep <= reps; rep++) {
  for (const q of set) {
    const done = kept.get(`${q.id}|${rep}`);
    if (done) { results.push(done); console.log(`${done.result.padEnd(5)} r${rep} ${q.id.padEnd(22)}   (kept from the earlier part of this run)`); continue; }
    const nextCost = Math.max(perQ, ...results.filter((r) => r.neurons).map((r) => r.neurons));
    if (!stopWhy && spent + nextCost > budget) stopWhy = `budget: ${Math.round(spent)} of ${budget} neurons used; the next question could cost about ${Math.round(nextCost)}. Finish later with --resume ${runId}`;
    if (stopWhy) { results.push({ id: q.id, category: q.category, rep, result: 'SKIP', why: stopWhy }); continue; }
    const t0 = Date.now();
    let rec;
    try {
      const a = await ask(q.q);
      const g = grade(q, a.reply, rows);
      if (a.neurons === null) unmetered = true;
      spent += a.neurons || 0;
      rec = { id: q.id, category: q.category, rep, ...g, neurons: a.neurons, rounds: a.rounds, seconds: Math.round((Date.now() - t0) / 1000) };
      writeFileSync(new URL(`trajectories/${q.id}-r${rep}.json`, dir), JSON.stringify({ ...rec, question: a.masked, reply: a.reply, trace: a.trace }, null, 1));
    } catch (e) {
      if (!(e instanceof PlumbingError)) throw e;
      rec = { id: q.id, category: q.category, rep, result: 'ERROR', why: `${e.kind} (${e.status}): ${e.message}`, seconds: Math.round((Date.now() - t0) / 1000) };
      appendFileSync(new URL('errors.jsonl', dir), JSON.stringify({ ...rec, kind: e.kind, status: e.status }) + '\n');
      // Any refusal stops the run: every later question would be refused too (and still count toward the daily limits).
      spent += questionSpent; // what the unfinished question had already cost
      if (e.kind === 'budget') stopWhy = `budget: ${Math.round(spent)} of ${budget} neurons used, the last question unfinished`;
      if (e.kind === 'allowance') stopWhy = `Cloudflare free allowance used up; finish later with --resume ${runId}`;
      else if (e.kind === 'rate_limited') stopWhy = `the Worker refused (${e.message}); finish later with --resume ${runId}`;
    }
    results.push(rec);
    // Held-out reasons can quote the leader's expected items; keep them out of the console (they stay in the run files).
    console.log(`${rec.result.padEnd(6)} r${rep} ${q.id.padEnd(22)} ${String(rec.seconds).padStart(3)} s ${String(rec.neurons ?? '-').padStart(6)} n  ${split === 'holdout' ? '' : rec.why}`);
    if (unmetered && !stopWhy) stopWhy = 'the Worker did not report neurons, so the budget cannot be enforced (deploy the Worker)';
  }
}

// ---- report ----
const graded = results.filter((r) => ['PASS', 'FAIL', 'ASKED'].includes(r.result));
const passN = graded.filter((r) => r.result === 'PASS').length;
const passRate = graded.length ? passN / graded.length : null;
const perRep = [...new Set(results.map((r) => r.rep))].map((k) => { const g = graded.filter((r) => r.rep === k); return g.length ? g.filter((r) => r.result === 'PASS').length / g.length : null; }).filter((x) => x !== null);
const spread = perRep.length > 1 ? `${Math.round(Math.min(...perRep) * 100)}-${Math.round(Math.max(...perRep) * 100)}%` : null;
const noise = graded.length ? Math.round(196 * Math.sqrt((passRate * (1 - passRate) || 0.25) / graded.length)) : null;
const perQuestion = Object.fromEntries(set.map((q) => [q.id, summarize(results.filter((r) => r.id === q.id))]));
const cats = [...new Set(set.map((q) => q.category || 'other'))];
const perCategory = Object.fromEntries(cats.map((c) => { const g = graded.filter((r) => (r.category || 'other') === c); return [c, { graded: g.length, pass: g.filter((r) => r.result === 'PASS').length }]; }));

console.log(`\n${split}: ${passN}/${graded.length} graded answers passed${passRate === null ? '' : ` = ${Math.round(passRate * 100)}% (+/- about ${noise} points from noise alone${spread ? `; reps ranged ${spread}` : ''})`}`);
console.log(`pass@${reps} (right at least once): ${Object.values(perQuestion).filter((p) => p.passAtK).length}/${set.length}   pass^${reps} (right every time): ${Object.values(perQuestion).filter((p) => p.passHatK).length}/${set.length}`);
console.log(`asked ${graded.filter((r) => r.result === 'ASKED').length}, errors ${results.filter((r) => r.result === 'ERROR').length} (not in the rate), skipped ${results.filter((r) => r.result === 'SKIP').length}, neurons ${Math.round(spent)}${prior ? ` this part (${Math.round(spent + (prior.neurons || 0))} for the whole run)` : ''}${unmetered ? ' (some not reported)' : ''}`);
if (stopWhy) console.log(`Stopped early: ${stopWhy}`);
console.log('\nBy category:');
for (const [c, v] of Object.entries(perCategory)) console.log(`  ${c.padEnd(14)} ${v.pass}/${v.graded}`);

const summary = { runId, approval: approvalId, budget, at: new Date().toISOString(), agent: agentVersion, split, worker, export: exportInfo, reps, questions: set.length, graded: graded.length, pass: passN,
  passRate, spread, passAtK: Object.values(perQuestion).filter((p) => p.passAtK).length, passHatK: Object.values(perQuestion).filter((p) => p.passHatK).length,
  asked: graded.filter((r) => r.result === 'ASKED').length, errors: results.filter((r) => r.result === 'ERROR').length, skipped: results.filter((r) => r.result === 'SKIP').length,
  // A resumed run's cost is the earlier part plus this part, so the history shows what the whole run cost.
  neurons: unmetered || (prior && prior.neurons === null) ? null : Math.round(spent + (prior ? prior.neurons : 0)), stopped: stopWhy,
  resumed: prior ? (prior.resumed || 0) + 1 : 0, perCategory, perQuestion };
writeFileSync(new URL('summary.json', dir), JSON.stringify({ ...summary, results }, null, 1));
appendFileSync(HISTORY, JSON.stringify(summary) + '\n');
unlinkSync(active);
printHistory();
console.log(`\nTrajectories: eval/runs/${runId}/`);
