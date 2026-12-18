// Free test bench (2026-12-18, the leader's plan): a Claude helper in Claude Code answers the unit questions with
// ScouterBot's own instructions, tools and the real Scoutbook files on this computer. No Worker, no neurons. When the
// helper passes, one Cloudflare run with the free model confirms it.
// The helper only uses: brief, question, tool, answer. Grading is run by the developer, never shown to the helper.
//   node eval/bench.mjs brief                      ScouterBot's instructions and unit tools, as the model sees them
//   node eval/bench.mjs question <id>              the question (names already replaced by codes)
//   node eval/bench.mjs tool <id> <tool> '<json>'  run one lookup; results are numbered per question (RESULT n)
//   node eval/bench.mjs answer <id> <file>         hand in the reply (with [[result n]] where tables go)
//   node eval/bench.mjs grade [<id>...]            developer only: PASS/FAIL against the truth queries
//   node eval/bench.mjs reset                      start a new bench round
// Files: the newest Troop*_Advancement_*.csv in Downloads, plus the other reports there (--reports is not needed).
import { readFileSync, writeFileSync, existsSync, mkdirSync, readdirSync, statSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { grade, selfTest } from './unit-grade.mjs';

const here = (p) => new URL(p, import.meta.url);
const [cmd, id, ...rest] = process.argv.slice(2);
const state = here('./bench/');
mkdirSync(state, { recursive: true });
const downloads = join(homedir(), 'Downloads');
const newest = (re) => readdirSync(downloads).filter((f) => re.test(f)).map((f) => join(downloads, f)).sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)[0];

async function library() {
  const mod = { exports: {} };
  const v = (n) => here(`../extension/vendor/sqljs/${n}`);
  new Function('module', 'exports', 'require', '__dirname', readFileSync(v('sql-wasm.js'), 'utf8'))(mod, mod.exports, createRequire(import.meta.url), '.');
  const SQL = await mod.exports({ wasmBinary: readFileSync(v('sql-wasm.wasm')) });
  const { createLibrary } = await import('../extension/src/library/db.js');
  const { reportKind } = await import('../extension/src/library/reports.js');
  const lib = createLibrary(SQL);
  const t = lib.loadAdvancements(readFileSync(newest(/^Troop.*_Advancement_\d+\.csv$/i), 'utf8'));
  for (const f of readdirSync(downloads).filter((x) => /\.csv$/i.test(x)).map((x) => join(downloads, x)).sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)) {
    const text = readFileSync(f, 'utf8'), kind = reportKind(text);
    if (kind && kind !== 'advancements' && !lib.loaded.has(kind)) lib.loadReport(kind, text); // newest file of each kind
  }
  return { lib, t };
}
const questions = () => [...['unit-questions.json', 'unit-questions-reports.json'].flatMap((f) => { const j = JSON.parse(readFileSync(here(`./${f}`), 'utf8')); return Array.isArray(j) ? j : j.questions; })];
const find = (qid) => questions().find((q) => q.id === qid) || (console.error(`No question "${qid}".`), process.exit(2));
const callsFile = (qid) => new URL(`${qid}.calls.json`, state);

if (cmd === 'reset') { rmSync(state, { recursive: true, force: true }); console.log('Bench cleared.'); process.exit(0); }

if (cmd === 'brief') {
  const { AGENT3_SYSTEM, TOOLS3 } = await import('../worker/src/agent-v3.js');
  const unit = TOOLS3.filter((x) => !['search_official_guides', 'get_official_requirements', 'read_current_page'].includes(x.function.name));
  console.log(`${AGENT3_SYSTEM}\n\nTOOLS (call them with: node eval/bench.mjs tool <question id> <tool name> '<json arguments>'):`);
  for (const x of unit) console.log(`\n## ${x.function.name}\n${x.function.description}\nArguments: ${JSON.stringify(x.function.parameters.properties)}`);
  console.log('\n(search_official_guides, get_official_requirements and read_current_page are not available on this bench.)');
  process.exit(0);
}

const { lib, t } = await library();
if (cmd === 'question') {
  const { maskForTroop } = await import('../extension/src/advancement/digest.js');
  console.log(maskForTroop(find(id).q, t.model, t.codeOf).masked);
  process.exit(0);
}

// Results are numbered per question, as in ScouterBot: replay this question's earlier calls to rebuild them.
const { unitTools3 } = await import('../extension/src/agent-loop.js');
const replay = (qid) => { const tools = unitTools3(lib); const calls = existsSync(callsFile(qid)) ? JSON.parse(readFileSync(callsFile(qid), 'utf8')) : []; for (const c of calls) tools.run(c.name, c.args); return { tools, calls }; };

if (cmd === 'tool') {
  find(id);
  const [name, json = '{}'] = rest;
  let args;
  try { args = JSON.parse(json); } catch { console.log('The arguments are not valid JSON.'); process.exit(0); }
  const { tools, calls } = replay(id);
  const out = tools.run(name, args);
  calls.push({ name, args });
  writeFileSync(callsFile(id), JSON.stringify(calls, null, 1));
  console.log(out ?? `Unknown tool "${name}".`);
  process.exit(0);
}

if (cmd === 'answer') {
  find(id);
  const reply = readFileSync(rest[0], 'utf8');
  writeFileSync(new URL(`${id}.reply.txt`, state), reply);
  console.log('Answer handed in.');
  process.exit(0);
}

if (cmd === 'grade') {
  const rows = (sql) => { const out = lib.query(sql, { maxRows: 100000, maxChars: 10_000_000 }); const l = out.split('\n').filter((x) => x && !/^\(/.test(x)); return /row\(s\)$/.test(l[0] || '') ? l.slice(2).map((x) => x.split('\t')) : []; };
  const all = questions(), ids = id ? [id, ...rest] : all.map((q) => q.id);
  const st = selfTest(all.filter((q) => ids.includes(q.id)), rows, rows('SELECT scout FROM scouts').map((r) => r[0]));
  if (st.problems.length) console.log(`GRADER PROBLEMS: ${st.problems.join('; ')}`);
  let pass = 0, n = 0;
  for (const qid of ids) {
    const f = new URL(`${qid}.reply.txt`, state);
    if (!existsSync(f)) { console.log(`-      ${qid.padEnd(24)} not answered`); continue; }
    const { tools, calls } = replay(qid);
    const g = grade(find(qid), tools.place(readFileSync(f, 'utf8')), rows);
    n++; if (g.result === 'PASS') pass++;
    console.log(`${g.result.padEnd(6)} ${qid.padEnd(24)} ${String(calls.length).padStart(2)} lookup(s)  ${g.why || ''}`);
  }
  console.log(`${pass}/${n} right`);
  process.exit(0);
}
console.error('usage: node eval/bench.mjs brief | question <id> | tool <id> <tool> <json> | answer <id> <file> | grade [<id>...] | reset');
process.exit(2);
