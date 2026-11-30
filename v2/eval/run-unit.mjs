// Runs the leader's real questions (eval/unit-questions.json) through the live agent exactly as the extension does
// (session library + checked lookups on this computer, names never sent), then grades each answer against the truth
// computed from the export. Costs AI neurons: run deliberately.
//   node eval/run-unit.mjs <advancement-export.csv> [--only id1,id2] [--worker https://...]
// Prints PASS / FAIL / ASKED per question, the reason, and the neurons used (from the Worker's own meter is not
// available here, so compare /admin/stats or Cloudflare analytics before and after).
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const args = process.argv.slice(2);
const csvPath = args.find((a) => !a.startsWith('--'));
const opt = (k) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : null; };
const only = opt('--only') ? new Set(opt('--only').split(',')) : null;
const worker = opt('--worker') || 'https://scouterbot.scouterbot.workers.dev';
const origin = opt('--origin') || 'chrome-extension://ghicmmeoggijcobelkfdelehkdjgmogj';
if (!csvPath) { console.error('usage: node eval/run-unit.mjs <export.csv> [--only ids]'); process.exit(2); }

// The vendored sql.js browser build, loaded as a script (no install).
const vendor = (n) => new URL(`../extension/vendor/sqljs/${n}`, import.meta.url);
const mod = { exports: {} };
new Function('module', 'exports', 'require', '__dirname', readFileSync(vendor('sql-wasm.js'), 'utf8'))(mod, mod.exports, createRequire(import.meta.url), '.');
const SQL = await mod.exports({ wasmBinary: readFileSync(vendor('sql-wasm.wasm')) });
const { createLibrary, checkedLookup } = await import('../extension/src/library/db.js');
const { maskForTroop } = await import('../extension/src/advancement/digest.js');

const lib = createLibrary(SQL);
const t = lib.loadAdvancements(readFileSync(csvPath, 'utf8'));
const rows = (sql) => { const out = lib.query(sql, { maxRows: 100000, maxChars: 10_000_000 }); const lines = out.split('\n').filter((l) => l && !/^\(/.test(l)); return /row\(s\)$/.test(lines[0] || '') ? lines.slice(2).map((l) => l.split('\t')) : []; };
const codesIn = (text) => new Set((String(text).match(/\bS\d{1,3}\b/g) || []));
const numbersIn = (text) => new Set((String(text).match(/\b\d+\b/g) || []));

function grade(q, reply) {
  if (/could not confirm an exact answer|could not finish working that out/i.test(reply)) return { result: 'ASKED', why: 'stopped and asked / showed both readings' };
  if (q.check === 'scouts') {
    const want = new Set(rows(q.truth).map((r) => r[0]));
    const ok = new Set([...want, ...(q.optional ? rows(q.optional).map((r) => r[0]) : [])]);
    const got = codesIn(reply);
    const missing = [...want].filter((c) => !got.has(c)), extra = [...got].filter((c) => !ok.has(c));
    return !missing.length && !extra.length ? { result: 'PASS', why: `all ${want.size} Scouts, no extras` } : { result: 'FAIL', why: `missing ${missing.join(',') || '-'}; extra ${extra.join(',') || '-'}` };
  }
  if (q.check === 'number') {
    const want = [rows(q.truth)[0]?.[0], q.also_ok ? rows(q.also_ok)[0]?.[0] : null].filter(Boolean);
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
    const norm = (s) => s.toLowerCase().replace(/[’']/g, '').replace(/\s+/g, ' ');
    const missing = want.filter((i) => !norm(reply).includes(norm(i).replace(/\s*\(.*$/, '')));
    return !missing.length ? { result: 'PASS', why: `all ${want.length} items` } : { result: 'FAIL', why: `missing ${missing.slice(0, 6).join('; ')}${missing.length > 6 ? '…' : ''}` };
  }
  if (q.check === 'contains') {
    const miss = q.patterns.filter((p) => !new RegExp(p, 'i').test(reply));
    return !miss.length ? { result: 'PASS', why: 'all patterns' } : { result: 'FAIL', why: `no match for ${miss.join(' / ')}` };
  }
  return { result: 'FAIL', why: 'unknown check' };
}

async function ask(question) {
  const id = 'eval-' + Math.random().toString(36).slice(2, 10);
  const masked = maskForTroop(question, t.model, t.codeOf).masked;
  let messages = [{ role: 'user', content: masked }], sources = [], steps = 0;
  for (let round = 0; round < 8; round++) {
    const r = await fetch(`${worker}/api/agent`, { method: 'POST', headers: { 'content-type': 'application/json', origin }, body: JSON.stringify({ installId: id, messages, sources }) });
    const j = await r.json();
    if (!r.ok) return { reply: `ERROR ${r.status} ${j.error && j.error.message}`, steps };
    messages = [...messages, ...(j.added || [])]; sources = j.sources || sources;
    steps += (j.added || []).filter((m) => m.tool_calls).length;
    if (!j.toolCalls) return { reply: String(j.reply || ''), steps };
    for (const c of j.toolCalls) {
      let a = {}; try { a = JSON.parse(c.arguments || '{}'); } catch { /* ignore */ }
      messages.push({ role: 'tool', tool_call_id: c.id, name: c.name, content: c.name === 'query_unit_data_checked' ? checkedLookup(lib, a) : c.name === 'query_unit_data' ? lib.query(String(a.sql || '')) : 'No page is open.' });
    }
  }
  return { reply: 'could not finish working that out (8 rounds)', steps };
}

const set = JSON.parse(readFileSync(new URL('./unit-questions.json', import.meta.url), 'utf8')).questions.filter((q) => !only || only.has(q.id));
// --truth: print the expected answer of every question (no AI used).
if (args.includes('--truth')) {
  for (const q of set) {
    if (!q.truth) { console.log(`${q.id.padEnd(22)} (policy: ${q.patterns.join(' | ')})`); continue; }
    const r = rows(q.truth).map((x) => x.join(' '));
    console.log(`${q.id.padEnd(22)} ${r.length} row(s): ${r.slice(0, 30).join(', ')}${r.length > 30 ? ' …' : ''}`);
  }
  process.exit(0);
}
const tally = { PASS: 0, FAIL: 0, ASKED: 0 };
for (const q of set) {
  const t0 = Date.now();
  const { reply, steps } = await ask(q.q);
  const g = reply.startsWith('ERROR') ? { result: 'FAIL', why: reply } : grade(q, reply);
  tally[g.result]++;
  console.log(`${g.result.padEnd(5)} ${q.id.padEnd(22)} ${String(Math.round((Date.now() - t0) / 1000)).padStart(3)} s  ${steps} lookups  ${g.why}`);
  if (g.result !== 'PASS') console.log(`      reply: ${reply.replace(/\s+/g, ' ').slice(0, 300)}`);
}
console.log(`\n${tally.PASS}/${set.length} passed, ${tally.ASKED} asked, ${tally.FAIL} failed`);
