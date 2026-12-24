// A page for the leader to judge two versions of ScouterBot on the same held-out questions. For each question: their own
// expected answer, then the two replies as "Answer 1" and "Answer 2" in random order. Which version is which stays hidden
// until every answer is judged, so nobody leans toward the newer one. At the end the page gives a tally to paste to Claude:
// ids, sections and marks only, no questions.
// The page holds Scout names, so it is written OUTSIDE the project and never committed. Nothing is printed but its path.
//   node eval/compare-holdout.mjs <export.csv> <holdout.txt> <new|old bank> <label A>=<run ids> <label B>=<run ids> [out.html]
import { readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { randomInt } from 'node:crypto';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { bankOf, parseHoldout } from './holdout.mjs';

const [csvPath, file, bank, a, b, outArg] = process.argv.slice(2);
if (!b || !/=/.test(a) || !/=/.test(b)) { console.error('usage: node eval/compare-holdout.mjs <export.csv> <holdout.txt> <new|old> <label A>=<run ids> <label B>=<run ids> [out.html]'); process.exit(2); }
const here = (p) => new URL(p, import.meta.url);
const vendor = (n) => here(`../extension/vendor/sqljs/${n}`);
const mod = { exports: {} };
new Function('module', 'exports', 'require', '__dirname', readFileSync(vendor('sql-wasm.js'), 'utf8'))(mod, mod.exports, createRequire(import.meta.url), '.');
const SQL = await mod.exports({ wasmBinary: readFileSync(vendor('sql-wasm.wasm')) });
const { createLibrary } = await import('../extension/src/library/db.js');
const t = createLibrary(SQL).loadAdvancements(readFileSync(csvPath, 'utf8'));
const nameOf = new Map([...t.codeOf].map(([s, code]) => [code, String(s.name || code).trim()]));
const unmask = (text) => String(text || '').replace(/\bS\d{1,3}\b/g, (c) => nameOf.get(c) || c);
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** Just enough Markdown to read an answer the way the side panel shows it: tables, bold, headings, lists. */
export function show(text) {
  const out = [];
  const inline = (s) => esc(s).replace(/\*\*(.+?)\*\*/g, '<b>$1</b>').replace(/(^|\W)[*_]([^*_]+)[*_](?=\W|$)/g, '$1<i>$2</i>');
  const lines = unmask(text).split('\n');
  for (let i = 0; i < lines.length;) {
    if (/^\s*\|.*\|\s*$/.test(lines[i])) {
      const rows = [];
      while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i])) rows.push(lines[i++].trim().slice(1, -1).split('|').map((c) => c.trim()));
      const head = rows.length > 1 && rows[1].every((c) => /^:?-+:?\+?$/.test(c)) ? rows.shift() : null;
      if (head) rows.shift();
      out.push(`<table>${head ? `<tr>${head.map((c) => `<th>${inline(c)}</th>`).join('')}</tr>` : ''}${rows.map((r) => `<tr>${r.map((c) => `<td>${inline(c)}</td>`).join('')}</tr>`).join('')}</table>`);
      continue;
    }
    const l = lines[i++], h = l.match(/^\s*#{1,6}\s+(.*)$/);
    if (h) out.push(`<p><b>${inline(h[1])}</b></p>`);
    else if (/^\s*[-*]\s+/.test(l)) out.push(`<div class="li">&bull; ${inline(l.replace(/^\s*[-*]\s+/, ''))}</div>`);
    else if (l.trim()) out.push(`<p>${inline(l)}</p>`);
  }
  return out.join('\n');
}

const load = (spec) => {
  const [label, ids] = [spec.slice(0, spec.indexOf('=')), spec.slice(spec.indexOf('=') + 1)];
  const by = new Map();
  for (const id of ids.split(',')) {
    const dir = here(`./runs/${id.trim()}/trajectories/`);
    for (const f of readdirSync(dir).filter((x) => x.endsWith('.json'))) { const j = JSON.parse(readFileSync(new URL(f, dir), 'utf8')); by.set(j.id, j); }
  }
  return { label, by };
};
const A = load(a), B = load(b);
const questions = bankOf(parseHoldout(readFileSync(file, 'utf8')), bank);
const cards = questions.map((q) => {
  const pair = [A, B].map((v) => ({ label: v.label, j: v.by.get(q.id) }));
  if (randomInt(2)) pair.reverse();
  return { q, pair };
});
const NONE = '(This version gave no answer to this question.)';
const body = cards.map(({ q, pair }, i) => `${q.heading && (!i || cards[i - 1].q.heading !== q.heading) ? `<h2>${esc(q.heading)}</h2>` : ''}
<section><p class="q">${i + 1}. ${esc(q.q)}</p>
<div class="want"><b>Your answer:</b> ${esc(q.a || '(none written)')}</div>
<div class="two">${pair.map((p, k) => `<div class="one"><h3>Answer ${k + 1}</h3><div class="reply">${show((p.j && p.j.reply) || NONE)}</div>
<div class="judge" data-q="${i}" data-k="${k}"><button data-v="right">Right</button><button data-v="partly">Partly</button><button data-v="wrong">Wrong</button></div></div>`).join('')}</div></section>`).join('\n');
const key = cards.map(({ q, pair }) => ({ id: q.id, section: q.section, labels: pair.map((p) => p.label) }));

const html = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>ScouterBot: judge the answers</title>
<style>body{font:15px/1.5 system-ui,sans-serif;max-width:1200px;margin:1.5em auto;padding:0 1em;color:#222}
section{border:1px solid #ccc;border-radius:8px;padding:1em;margin:1em 0}h2{margin:2em 0 .3em}h3{margin:0 0 .4em;font-size:.95em;color:#555}
.q{font-weight:600;font-size:1.1em;margin:0 0 .5em}.want{background:#eef4ff;padding:.6em .8em;border-radius:6px;margin-bottom:.8em}
.two{display:grid;grid-template-columns:1fr 1fr;gap:1em}.one{border:1px solid #e2e2e2;border-radius:6px;padding:.8em;min-width:0}
@media(max-width:800px){.two{grid-template-columns:1fr}}.reply{overflow-x:auto;font-size:14px}.reply p{margin:.4em 0}.li{margin-left:1em}
table{border-collapse:collapse;margin:.5em 0;font-size:13px}td,th{border:1px solid #ccc;padding:.2em .5em;text-align:left}
.judge{margin-top:.8em}.judge button{margin-right:.4em;padding:.4em 1em;border:1px solid #888;border-radius:5px;background:#fff;cursor:pointer;font:inherit}
.on[data-v=right]{background:#bfe3bf!important}.on[data-v=wrong]{background:#f0bcbc!important}.on[data-v=partly]{background:#f3e0a0!important}
#bar{position:sticky;top:0;background:#fff;padding:.6em 0;border-bottom:1px solid #ddd;font-weight:600}textarea{width:100%;height:9em;font:13px monospace}</style></head><body>
<h1>Judge the answers</h1>
<p>Two versions of ScouterBot answered each question. Which is which stays hidden until you have judged them all. Your marks are kept in this browser, so you can stop and come back. Names are shown on this computer only.</p>
<div id="bar"></div>
${body}
<div id="end" hidden><h2>Result</h2><p>Copy this for Claude. It holds marks only, no questions.</p><textarea id="tally" readonly></textarea></div>
<script>
const KEY = ${JSON.stringify(key)}, STORE = 'compare-${[a, b].join('|').replace(/[^\w|=,-]/g, '')}';
// The order is drawn once per page, so marks are kept with the version, not with the position.
const marks = JSON.parse(localStorage.getItem(STORE) || '{}');
const at = (q, k) => KEY[q].id + '|' + KEY[q].labels[k];
function draw() {
  let done = 0;
  document.querySelectorAll('.judge').forEach((d) => { const m = marks[at(d.dataset.q, d.dataset.k)]; if (m) done++; d.querySelectorAll('button').forEach((x) => x.classList.toggle('on', x.dataset.v === m)); });
  const total = KEY.length * 2;
  document.getElementById('bar').textContent = done + ' of ' + total + ' answers judged' + (done === total ? ': the result is at the bottom' : '');
  document.getElementById('end').hidden = done !== total;
  if (done !== total) return;
  const lines = [];
  for (const label of [...KEY[0].labels].sort()) {
    const c = { right: 0, partly: 0, wrong: 0 };
    KEY.forEach((x) => c[marks[x.id + '|' + label]]++);
    lines.push(label + ': right ' + c.right + ', partly ' + c.partly + ', wrong ' + c.wrong);
    lines.push('  ' + KEY.map((x) => x.id + ' s' + x.section + ' ' + marks[x.id + '|' + label]).join('; '));
  }
  document.getElementById('tally').value = lines.join('\\n');
}
document.addEventListener('click', (e) => { const x = e.target.closest('.judge button'); if (!x) return; const d = x.parentElement; marks[at(d.dataset.q, d.dataset.k)] = x.dataset.v; localStorage.setItem(STORE, JSON.stringify(marks)); draw(); });
draw();
</script></body></html>`;

const out = resolve(outArg || join(dirname(resolve(csvPath)), 'ScouterBot-judge-the-answers.html'));
if (/[\\/]OneDrive[\\/].*[\\/]ScouterBot[\\/]/i.test(out)) { console.error('Refusing to write Scout names inside the project folder; give a path outside it.'); process.exit(2); }
writeFileSync(out, html);
console.log(`Page (${cards.length} questions, 2 answers each): ${out}`);
