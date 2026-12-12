// Writes a page for the leader to judge a held-out run by hand: each question and ScouterBot's reply, with Scout
// codes turned back into names from the export, and Right / Wrong buttons that keep a tally.
// The page holds Scout names, so it is written OUTSIDE the project (default: next to the export) and never committed.
// Nothing is printed except the page's path, so Claude does not see the questions or answers.
//   node eval/review-holdout.mjs <export.csv> <run id> [out.html]
import { readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';

const [csvPath, runId, outArg] = process.argv.slice(2);
if (!csvPath || !runId) { console.error('usage: node eval/review-holdout.mjs <export.csv> <run id> [out.html]'); process.exit(2); }
const here = (p) => new URL(p, import.meta.url);
const vendor = (n) => here(`../extension/vendor/sqljs/${n}`);
const mod = { exports: {} };
new Function('module', 'exports', 'require', '__dirname', readFileSync(vendor('sql-wasm.js'), 'utf8'))(mod, mod.exports, createRequire(import.meta.url), '.');
const SQL = await mod.exports({ wasmBinary: readFileSync(vendor('sql-wasm.wasm')) });
const { createLibrary } = await import('../extension/src/library/db.js');
const t = createLibrary(SQL).loadAdvancements(readFileSync(csvPath, 'utf8'));
const nameOf = new Map([...t.codeOf].map(([s, code]) => [code, String(s.name || code).trim()]));
const unmask = (text) => String(text || '').replace(/\bS\d{1,3}\b/g, (c) => (nameOf.has(c) ? `${nameOf.get(c)} (${c})` : c));
const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

// Several runs (comma-separated ids) make one page, e.g. a run and the question it finished later.
const items = runId.split(',').flatMap((id) => {
  const dir = new URL(`./runs/${id.trim()}/trajectories/`, import.meta.url);
  return readdirSync(dir).filter((f) => f.endsWith('.json')).map((f) => JSON.parse(readFileSync(new URL(f, dir), 'utf8')));
})
  .sort((a, b) => Number(String(a.id).slice(1)) - Number(String(b.id).slice(1)) || a.rep - b.rep);

const cards = items.map((j, i) => `<section data-i="${i}">
<h2>${esc(String(j.id))}${j.rep > 1 ? ` (try ${j.rep})` : ''}</h2>
<p class="q">${esc(unmask(j.question))}</p>
<div class="reply">${esc(unmask(j.reply || `(no answer: ${j.why || j.result})`))}</div>
<p class="meta">${Math.round(j.neurons || 0)} neurons, ${Math.round(j.seconds || 0)} s</p>
<div class="judge"><button data-v="right">Right</button><button data-v="partly">Partly</button><button data-v="wrong">Wrong</button></div>
</section>`).join('\n');

const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>Held-out run ${runId}</title>
<style>body{font:15px/1.5 system-ui,sans-serif;max-width:900px;margin:2em auto;padding:0 1em;color:#222}
section{border:1px solid #ccc;border-radius:8px;padding:1em;margin:1em 0}h2{margin:0 0 .3em;font-size:1em;color:#555}
.q{font-weight:600}.reply{white-space:pre-wrap;background:#f6f6f6;padding:.8em;border-radius:6px;font-size:14px}
.meta{color:#777;font-size:12px}.judge button{margin-right:.5em;padding:.3em 1em;border:1px solid #999;border-radius:5px;background:#fff;cursor:pointer}
.judge button.on[data-v=right]{background:#cfe9cf}.judge button.on[data-v=wrong]{background:#f3c9c9}.judge button.on[data-v=partly]{background:#f3e6b8}
#tally{position:sticky;top:0;background:#fff;padding:.5em 0;border-bottom:1px solid #ddd;font-weight:600}</style></head><body>
<h1>Held-out questions: run ${runId}</h1>
<p>Names are restored on this PC only. Judge each answer; your choices are kept in this browser. Tell Claude only the tally (or which ids were wrong and why), not the questions.</p>
<div id="tally"></div>
${cards}
<script>
const key = 'holdout-${runId}';
const marks = JSON.parse(localStorage.getItem(key) || '{}');
function draw() {
  const v = Object.values(marks);
  const n = (x) => v.filter((y) => y === x).length;
  document.getElementById('tally').textContent = 'Right ' + n('right') + ' · Partly ' + n('partly') + ' · Wrong ' + n('wrong') + ' · not judged ' + (${items.length} - v.length) + '   |   wrong: ' + Object.entries(marks).filter(([, y]) => y === 'wrong').map(([i]) => document.querySelector('section[data-i="' + i + '"] h2').textContent).join(', ');
  document.querySelectorAll('section').forEach((s) => s.querySelectorAll('button').forEach((b) => b.classList.toggle('on', marks[s.dataset.i] === b.dataset.v)));
}
document.addEventListener('click', (e) => { const b = e.target.closest('.judge button'); if (!b) return; marks[b.closest('section').dataset.i] = b.dataset.v; localStorage.setItem(key, JSON.stringify(marks)); draw(); });
draw();
</script></body></html>`;

const out = resolve(outArg || join(dirname(resolve(csvPath)), `ScouterBot-holdout-review-${runId.replace(/,/g, "+")}.html`));
if (/[\\/]OneDrive[\\/].*[\\/]ScouterBot[\\/]/i.test(out)) { console.error('Refusing to write Scout names inside the project folder; give a path outside it.'); process.exit(2); }
writeFileSync(out, html);
console.log(`Review page (${items.length} answers): ${out}`);
