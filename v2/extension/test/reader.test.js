import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';

const code = readFileSync(new URL('../src/content.js', import.meta.url), 'utf8');
function load(html, url = 'https://advancements.scouting.org/roster?x=1') {
  const dom = new JSDOM(html, { url, runScripts: 'outside-only', pretendToBeVisual: true });
  dom.window.eval(code);
  return { dom, read: () => JSON.parse(JSON.stringify(dom.window.__scouterbotReader.readPage(dom.window.document))) };
}

test('content script does nothing on load; answers only SB_READ_PAGE', () => {
  const calls = [];
  const dom = new JSDOM('<body><p>hi</p></body>', { url: 'https://scoutbook.scouting.org/', runScripts: 'outside-only' });
  let listener;
  dom.window.chrome = { runtime: { onMessage: { addListener: (f) => { listener = f; } } } };
  dom.window.eval(code);
  assert.equal(typeof listener, 'function');
  assert.equal(listener({ type: 'OTHER' }, {}, (r) => calls.push(r)), false);
  assert.equal(calls.length, 0);
  listener({ type: 'SB_READ_PAGE' }, {}, (r) => calls.push(r));
  assert.equal(calls[0].ok, true);
  assert.match(calls[0].raw.text, /hi/);
  for (const k of ['url', 'title', 'text', 'tables', 'headings']) assert.ok(k in calls[0].raw);
});

test('html table with thead, caption, hidden rows', () => {
  const { read } = load(`<title>Roster</title><h1>Troop 1</h1><p>Intro text</p>
   <table><caption>Scouts</caption><thead><tr><th>Name</th><th>Rank</th></tr></thead>
   <tbody><tr><td>Smith, John</td><td>Star</td></tr><tr hidden><td>Hidden, Row</td><td>x</td></tr>
   <tr><td>Lee, Ann</td><td><span>Li</span>fe</td></tr><tr><td>  </td><td></td></tr></tbody></table><p>After</p>`);
  const r = read();
  assert.equal(r.title, 'Roster');
  assert.equal(r.url, 'https://advancements.scouting.org/roster?x=1');
  assert.deepEqual(r.headings, ['Troop 1']);
  assert.equal(r.tables.length, 1);
  assert.equal(r.tables[0].caption, 'Scouts');
  assert.deepEqual(r.tables[0].headers, ['Name', 'Rank']);
  assert.deepEqual(r.tables[0].rows, [['Smith, John', 'Star'], ['Lee, Ann', 'Life']]);
  assert.match(r.text, /Intro text/); assert.match(r.text, /\[Table 1: Scouts\]/); assert.match(r.text, /After/);
  assert.ok(!/Smith/.test(r.text), 'table content is returned in tables, not duplicated in text');
});

test('table without th uses first row as headers', () => {
  const { read } = load('<table><tr><td>A</td><td>B</td></tr><tr><td>1</td><td>2</td></tr></table>');
  assert.deepEqual(read().tables[0], { headers: ['A', 'B'], rows: [['1', '2']] });
});

test('ARIA grid / role=table', () => {
  const { read } = load(`<div role="grid" aria-label="Advancement"><div role="row"><div role="columnheader">Scout</div><div role="columnheader">Rank</div></div>
   <div role="row"><div role="gridcell">Pat</div><div role="gridcell">Star</div></div><div role="row"><div role="gridcell">Kim</div><div role="gridcell">Life</div></div></div>
   <div role="table"><div role="row"><span role="cell">x</span><span role="cell">y</span></div><div role="row"><span role="cell">1</span><span role="cell">2</span></div></div>`);
  const r = read();
  assert.equal(r.tables.length, 2);
  assert.deepEqual(r.tables[0].headers, ['Scout', 'Rank']); assert.equal(r.tables[0].caption, 'Advancement');
  assert.deepEqual(r.tables[0].rows, [['Pat', 'Star'], ['Kim', 'Life']]);
  assert.deepEqual(r.tables[1].rows, [['1', '2']]);
});

test('div-based grid, best effort', () => {
  const { read } = load(`<div class="roster-grid"><div class="grid-row header"><div>Name</div><div>Patrol</div></div>
    <div class="grid-row"><div>Pat</div><div>Owl</div></div><div class="grid-row"><div>Kim</div><div>Fox</div></div></div>`);
  const t = read().tables[0];
  assert.deepEqual(t.headers, ['Name', 'Patrol']); assert.deepEqual(t.rows, [['Pat', 'Owl'], ['Kim', 'Fox']]);
});

test('ignores hidden elements, scripts, styles, input values', () => {
  const { read } = load(`<p>Visible</p><style>.x{}</style><script>var secret=1</script><noscript>nojs</noscript><p style="display:none">Gone1</p><p hidden>Gone2</p><div aria-hidden="true">Gone3</div><p style="visibility:hidden">Gone4</p>
   <input value="TYPEDSECRET"><textarea>TASECRET</textarea><template><p>Gone5</p></template>`);
  const t = read().text;
  assert.match(t, /Visible/);
  for (const bad of ['Gone', 'secret', 'nojs', 'TYPEDSECRET', 'TASECRET']) assert.ok(!t.includes(bad), bad);
});

test('select selected label and aria-selected filters are read', () => {
  const { read } = load(`<label for="r">Rank filter</label><select id="r"><option>All</option><option selected>Star</option></select>
   <div role="listbox" hidden><div role="option" aria-selected="true">Troop 42</div><div role="option" aria-selected="false">Troop 7</div></div>
   <div role="tablist"><button role="tab" aria-selected="true">Active</button><button role="tab" aria-selected="false">Archived</button></div>`);
  const t = read().text;
  assert.match(t, /\[Rank filter: Star\]/);
  assert.ok(!/All/.test(t));
  assert.match(t, /Selected filters: .*Troop 42/);
  assert.match(t, /Active/);
  assert.ok(!/Troop 7/.test(t));
});

test('open shadow roots, slots, nested', () => {
  const { dom, read } = load('<div id="h"><span>light-slotted</span></div><div id="h2"></div>');
  const d = dom.window.document;
  const root = d.getElementById('h').attachShadow({ mode: 'open' });
  root.innerHTML = '<h2>Shadow Heading</h2><p>In shadow</p><slot></slot><table><tr><th>A</th></tr><tr><td>1</td></tr></table>';
  const r2 = d.getElementById('h2').attachShadow({ mode: 'open' });
  const inner = d.createElement('div'); r2.appendChild(inner);
  inner.attachShadow({ mode: 'open' }).innerHTML = '<p>Deep</p>';
  const r = read();
  assert.match(r.text, /In shadow/); assert.match(r.text, /light-slotted/); assert.match(r.text, /Deep/);
  assert.ok(r.headings.includes('Shadow Heading'));
  assert.deepEqual(r.tables[0].rows, [['1']]);
});

test('closed shadow roots are not read; light children of shadow host without slot are not duplicated', () => {
  const { dom, read } = load('<div id="h">LIGHT</div>');
  dom.window.document.getElementById('h').attachShadow({ mode: 'open' }).innerHTML = '<p>only shadow</p>';
  const t = read().text;
  assert.match(t, /only shadow/); assert.ok(!/LIGHT/.test(t));
});

test('same-origin iframe content is read; cross-origin/blocked is ignored without throwing', () => {
  const { dom, read } = load('<p>outer</p><iframe id="f"></iframe>');
  const f = dom.window.document.getElementById('f');
  f.contentDocument.body.innerHTML = '<h1>Inner</h1><p>inside frame</p>';
  Object.defineProperty(dom.window.document.body.appendChild(dom.window.document.createElement('iframe')), 'contentDocument', { get() { throw new Error('x-origin'); } });
  const r = read();
  assert.match(r.text, /outer/); assert.match(r.text, /inside frame/);
});

test('size caps', () => {
  const rows = Array.from({ length: 500 }, (_, i) => `<tr><td>${'x'.repeat(500)}</td><td>${i}</td></tr>`).join('');
  const tables = Array.from({ length: 40 }, () => `<table><tr><th>A</th><th>B</th></tr>${rows}</table>`).join('');
  const { read } = load(`${tables}<p>${'word '.repeat(30000)}</p>`);
  const r = read();
  assert.equal(r.tables.length, 30);
  assert.equal(r.tables[0].rows.length, 300);
  assert.ok(r.tables[0].rows[0][0].length <= 200);
  assert.ok(r.text.length <= 60000);
});

test('empty page', () => {
  const r = load('<body></body>').read();
  assert.deepEqual([r.text, r.tables, r.headings], ['', [], []]);
});

test('content script has no network/eval and requests nothing', () => {
  assert.ok(!/fetch\(|XMLHttpRequest|eval\(|innerHTML|new Function|sendBeacon/.test(code));
});
