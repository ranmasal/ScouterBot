#!/usr/bin/env node
// Measures how well /api/interpret understands oddly worded questions. Usage:
//   node run-interpret.mjs --base https://<worker> --extension-id <id>
import { readFile } from 'node:fs/promises';
const arg = (k) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : null; };
const base = arg('--base'), ext = arg('--extension-id') || process.env.EXTENSION_ID;
if (!base || !ext) { console.error('need --base and --extension-id'); process.exit(2); }
const qs = JSON.parse(await readFile(new URL('./interpret-questions.json', import.meta.url), 'utf8'));
const RUN_ID = 'eval-' + Math.random().toString(36).slice(2, 12); // fresh id per run: one id hits its own daily interpret cap
const norm = (s) => String(s ?? '').toLowerCase().replace(/ merit badge$/, '').trim();
let pass = 0;
for (const x of qs) {
  const r = await fetch(base.replace(/\/+$/, '') + '/api/interpret', { method: 'POST', headers: { 'content-type': 'application/json', origin: `chrome-extension://${ext}` }, body: JSON.stringify({ installId: RUN_ID, message: x.q }) });
  const p = await r.json();
  const got = { route: p.route, op: p.op, kind: p.item?.kind, name: p.item?.name, requirement: p.item?.requirement, topic: p.item?.topic, focus: p.focus, scout: p.scout, rank: p.rank, of: p.of, order: p.order, by: p.by, from: p.from, to: p.to };
  const fails = Object.entries(x).filter(([k]) => k !== 'q').filter(([k, v]) => (['name', 'rank'].includes(k) ? norm(got[k]) !== norm(v) : k === 'topic' ? !norm(got[k]).includes(norm(v)) : got[k] !== v)).map(([k, v]) => `${k}: want ${JSON.stringify(v)} got ${JSON.stringify(got[k])}`);
  if (!fails.length) pass++;
  console.log(`${fails.length ? 'FAIL' : 'PASS'}  ${x.q}${fails.length ? `\n      ${fails.join('; ')}` : ''}`);
}
console.log(`\n${pass}/${qs.length} interpreted as expected`);
