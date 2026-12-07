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
import { readFileSync, writeFileSync, appendFileSync, mkdirSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { basename } from 'node:path';
import { grade, selfTest, summarize } from './unit-grade.mjs';

const args = process.argv.slice(2);
const opt = (k) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : null; };
const flagValues = new Set(['--only', '--worker', '--origin', '--reps', '--questions'].map((k) => opt(k)).filter(Boolean));
const csvPath = args.find((a) => !a.startsWith('--') && !flagValues.has(a));
const here = (p) => new URL(p, import.meta.url);
const HISTORY = here('./runs.jsonl');
const DEFAULT_NEURONS_PER_Q = 150; // used only until a measured run exists

function history() {
  if (!existsSync(HISTORY)) return [];
  return readFileSync(HISTORY, 'utf8').split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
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
const { createLibrary } = await import('../extension/src/library/db.js');
const { maskForTroop } = await import('../extension/src/advancement/digest.js');
const { runAgentLoop, unitLibraryTool } = await import('../extension/src/agent-loop.js');

const csv = readFileSync(csvPath, 'utf8');
const lib = createLibrary(SQL);
const t = lib.loadAdvancements(csv);
const rows = (sql) => { const out = lib.query(sql, { maxRows: 100000, maxChars: 10_000_000 }); const lines = out.split('\n').filter((l) => l && !/^\(/.test(l)); return /row\(s\)$/.test(lines[0] || '') ? lines.slice(2).map((l) => l.split('\t')) : []; };
const allScouts = rows('SELECT scout FROM scouts ORDER BY scout').map((r) => r[0]);
const exportInfo = { file: basename(csvPath), sha: createHash('sha256').update(csv).digest('hex').slice(0, 12) };

const qFile = opt('--questions') ? new URL(opt('--questions'), `file:///${process.cwd().replace(/\\/g, '/')}/`) : here('./unit-questions.json');
const qset = JSON.parse(readFileSync(qFile, 'utf8'));
const only = opt('--only') ? new Set(opt('--only').split(',')) : null;
const set = qset.questions.filter((q) => !only || only.has(q.id));
const split = qset.split || basename(String(qFile.pathname || qFile)).replace(/\.json$/, '');
const reps = Math.max(1, Math.min(10, Number(opt('--reps')) || 1));

if (args.includes('--truth')) {
  for (const q of set) {
    if (!q.truth) { console.log(`${q.id.padEnd(22)} (policy: ${q.patterns.join(' | ')})`); continue; }
    const r = rows(q.truth).map((x) => x.join(' '));
    console.log(`${q.id.padEnd(22)} ${r.length} row(s): ${r.slice(0, 30).join(', ')}${r.length > 30 ? ' …' : ''}`);
  }
  process.exit(0);
}

const st = selfTest(set, rows, allScouts);
if (args.includes('--selftest')) {
  console.log(st.lines.join('\n'));
  console.log(st.problems.length ? `\nGRADER PROBLEMS (${st.problems.length}):\n- ${st.problems.join('\n- ')}` : `\nGraders sound: every ideal answer passes and no wrong answer passes (${set.length} questions).`);
  process.exit(st.problems.length ? 1 : 0);
}

const measured = history().filter((r) => r.neurons && r.graded + r.errors > 0);
const perQ = measured.length ? Math.round(measured.reduce((a, r) => a + r.neurons, 0) / measured.reduce((a, r) => a + r.graded + r.errors, 0)) : DEFAULT_NEURONS_PER_Q;
const estimate = perQ * set.length * reps;
const estimateLine = `${set.length} question(s) x ${reps} rep(s) at about ${perQ} neurons each (${measured.length ? `average of ${measured.length} past run(s)` : 'a guess: no measured run yet'}) = about ${estimate} neurons. Free allowance: 10,000 a day.`;
if (args.includes('--estimate')) { console.log(estimateLine); process.exit(0); }

// ---- live run ----
const budget = Number(process.env.AI_BUDGET_OK);
if (!Number.isFinite(budget) || budget <= 0) {
  console.error(`Not run: a live run spends Workers AI neurons. ${estimateLine}\nAsk the leader, then set AI_BUDGET_OK=<approved neurons>. The run stops before going over it.`);
  process.exit(2);
}
if (st.problems.length) { console.error(`Not run: the graders are unsound (run --selftest):\n- ${st.problems.join('\n- ')}`); process.exit(1); }

const worker = opt('--worker') || 'https://scouterbot.scouterbot.workers.dev';
const origin = opt('--origin') || 'chrome-extension://ghicmmeoggijcobelkfdelehkdjgmogj';
const runId = new Date().toISOString().replace(/[-:]/g, '').replace(/\..*/, '').replace('T', '-');
const dir = here(`./runs/${runId}/`);
mkdirSync(here(`./runs/${runId}/trajectories/`), { recursive: true });

class PlumbingError extends Error { constructor(kind, status, message) { super(message); this.kind = kind; this.status = status; } }
async function ask(question) {
  const installId = 'eval-' + Math.random().toString(36).slice(2, 10);
  const masked = maskForTroop(question, t.model, t.codeOf).masked;
  const post = async (body) => {
    let r;
    try { r = await fetch(`${worker}/api/agent`, { method: 'POST', headers: { 'content-type': 'application/json', origin }, body: JSON.stringify({ installId, ...body }) }); }
    catch (e) { throw new PlumbingError('network', 0, String(e.message || e)); }
    const j = await r.json().catch(() => ({}));
    if (!r.ok) {
      const kind = r.status === 429 ? (j.error && j.error.scope === 'global' ? 'allowance' : 'rate_limited') : r.status >= 500 ? 'upstream' : 'bad_request';
      throw new PlumbingError(kind, r.status, (j.error && j.error.message) || `HTTP ${r.status}`);
    }
    return j;
  };
  const runTool = async (call, a) => unitLibraryTool(lib, call.name, a) ?? (call.name === 'read_current_page' ? 'No page is open.' : 'Unknown tool.');
  const out = await runAgentLoop({ post, messages: [{ role: 'user', content: masked }], runTool });
  return { masked, ...out, reply: out.exhausted ? 'could not finish working that out (rounds ran out)' : out.reply };
}

console.log(`Run ${runId}: ${estimateLine}\nBudget AI_BUDGET_OK=${budget}. Export ${exportInfo.file} (${exportInfo.sha}). Worker ${worker}.\n`);
const results = []; // { id, category, rep, result, why, neurons, seconds }
let spent = 0, stopWhy = null, unmetered = false;
for (let rep = 1; rep <= reps; rep++) {
  for (const q of set) {
    const nextCost = Math.max(perQ, ...results.filter((r) => r.neurons).map((r) => r.neurons));
    if (!stopWhy && spent + nextCost > budget) stopWhy = `budget: ${Math.round(spent)} of ${budget} neurons used; the next question could cost about ${Math.round(nextCost)}`;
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
      if (e.kind === 'allowance') stopWhy = 'Cloudflare free allowance used up';
    }
    results.push(rec);
    console.log(`${rec.result.padEnd(5)} r${rep} ${q.id.padEnd(22)} ${String(rec.seconds).padStart(3)} s ${String(rec.neurons ?? '-').padStart(6)} n  ${rec.why}`);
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
console.log(`asked ${graded.filter((r) => r.result === 'ASKED').length}, errors ${results.filter((r) => r.result === 'ERROR').length} (not in the rate), skipped ${results.filter((r) => r.result === 'SKIP').length}, neurons ${Math.round(spent)}${unmetered ? ' (some not reported)' : ''}`);
if (stopWhy) console.log(`Stopped early: ${stopWhy}`);
console.log('\nBy category:');
for (const [c, v] of Object.entries(perCategory)) console.log(`  ${c.padEnd(14)} ${v.pass}/${v.graded}`);

const summary = { runId, at: new Date().toISOString(), split, worker, export: exportInfo, reps, questions: set.length, graded: graded.length, pass: passN,
  passRate, spread, passAtK: Object.values(perQuestion).filter((p) => p.passAtK).length, passHatK: Object.values(perQuestion).filter((p) => p.passHatK).length,
  asked: graded.filter((r) => r.result === 'ASKED').length, errors: results.filter((r) => r.result === 'ERROR').length, skipped: results.filter((r) => r.result === 'SKIP').length,
  neurons: unmetered ? null : Math.round(spent), stopped: stopWhy, perCategory, perQuestion };
writeFileSync(new URL('summary.json', dir), JSON.stringify({ ...summary, results }, null, 1));
appendFileSync(HISTORY, JSON.stringify(summary) + '\n');
printHistory();
console.log(`\nTrajectories: eval/runs/${runId}/`);
