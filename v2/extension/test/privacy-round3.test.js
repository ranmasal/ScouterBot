// Regression tests for privacy review round 3 (Unicode names, ALL-CAPS / lowercase names, uncased scripts, preview prefix).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import {
  createSession, buildPagePayload, createChatContext, checkTypedMessage, finalizeMessage, addSessionNames, scanBody, buildRedactedBody, findCandidates,
} from '../src/privacy/index.js';
import { isNameToken } from '../src/privacy/heuristics.js';
import { renderPreview } from '../src/preview.js';

const page = (raw, q = 'hi', extra = [], session = createSession()) =>
  ({ session, ...buildPagePayload({ url: 'https://advancements.scouting.org/x', title: '', text: '', tables: [], headings: [], ...raw }, session, { question: q, extraNames: extra }) });
const J = (x) => JSON.stringify(x);
const has = (x, w) => new RegExp(`(?<![\\p{L}\\p{M}])${w}(?![\\p{L}\\p{M}])`, 'iu').test(J(x).normalize('NFC'));
const flagsOf = (r) => scanBody(buildRedactedBody({ installId: 'i', message: r.message, mode: 'page', page: r.page, session: r.session }));
const flagged = (flags, w) => flags.some((f) => f.toLowerCase().includes(w.toLowerCase()));

// 1 ---------------------------------------------------------------------------------------------
test('1: Vietnamese / precomposed Latin Extended Additional names are replaced (NFC and NFD input)', () => {
  for (const norm of ['NFC', 'NFD']) {
    const n = (s) => s.normalize(norm);
    const r = page({
      text: n('Nguyễn Văn An finished. Phạm Thị Hương is great. Hương said hi. Đặng Hữu Tín and İbrahim Özdemir came.'),
      tables: [{ headers: ['Name', 'Rank'], rows: [[n('Nguyễn Văn An'), 'Life'], [n('Phạm Thị Hương'), 'Star'], [n('Đặng Hữu Tín'), 'Star'], [n('İbrahim Özdemir'), 'Life']] }],
    });
    for (const w of ['Nguyễn', 'Văn', 'An', 'Phạm', 'Thị', 'Hương', 'Đặng', 'Hữu', 'Tín', 'İbrahim', 'Özdemir']) assert.ok(!has(r.page, w), `${norm} ${w} leaked: ${J(r.page)}`);
  }
});
test('1: a Vietnamese name written without diacritics elsewhere is still matched, and vice versa', () => {
  const r = page({ text: 'Nguyen Van An and Phạm Thị Hương', tables: [{ headers: ['Name'], rows: [['Nguyễn Văn An'], ['Pham Thi Huong']] }] });
  for (const w of ['Nguyen', 'Nguyễn', 'Phạm', 'Pham', 'Hương', 'Huong']) assert.ok(!has(r.page, w), w + J(r.page));
});
test('1: clicking a flagged accented name in the preview hides it', () => {
  const ctx = createChatContext();
  const raw = { url: 'https://advancements.scouting.org/x', title: '', text: 'Hương did well. ế is a letter. Phạm too.', tables: [], headings: [] };
  let p = buildPagePayload(raw, ctx.session, { question: 'q', extraNames: [] });
  assert.ok(has(p.page, 'Hương'));
  const body = () => buildRedactedBody({ installId: 'i', message: p.message, mode: 'page', page: p.page, session: ctx.session });
  assert.ok(flagged(scanBody(body()), 'Hương'));
  addSessionNames(ctx, ['Hương', 'Phạm']);
  p = buildPagePayload(raw, ctx.session, { question: 'q', extraNames: ctx.sessionNames });
  assert.ok(!has(p.page, 'Hương') && !has(p.page, 'Phạm'), J(p.page));
  // preview flag element carries the same text, so the click handler receives exactly the flagged string
  const dom = new JSDOM('<pre id=p></pre>');
  let clicked = null;
  renderPreview(dom.window.document, dom.window.document.getElementById('p'), { t: 'Hương ok' }, ['Hương'], (t) => { clicked = t; });
  dom.window.document.querySelector('mark').click();
  assert.equal(clicked, 'Hương');
});

// 2 ---------------------------------------------------------------------------------------------
test('2: typed lowercase and ALL-CAPS names are flagged', () => {
  for (const [t, w] of [['is tyler brooks ready for star?', 'tyler brooks'], ['ask jane', 'jane'], ['JOHN needs a rank', 'JOHN'], ['what about TYLER BROOKS?', 'TYLER BROOKS'], ['smith, john wants Eagle', 'smith, john']]) {
    const c = checkTypedMessage(createChatContext(), t, []);
    assert.ok(c.candidates.includes(w), `${t} -> ${J(c.candidates)}`);
  }
});
test('2: ordinary typed questions (incl. acronyms and rank words) are not flagged', () => {
  for (const t of ['How do I plan a camping trip for the troop?', 'What does the BSA require for YPT and CPR before the SPL runs a PLC?', 'Can a Scout earn STAR and LIFE rank at the same board of review?', 'what are the requirements for cooking merit badge', 'Does the OA election need a quorum?']) {
    assert.deepEqual(checkTypedMessage(createChatContext(), t, []).candidates, [], t);
  }
});
test('2: choosing alias replaces typed lowercase / ALL-CAPS names (and Last, First)', () => {
  for (const t of ['is tyler brooks ready for star?', 'JOHN needs a rank', 'ask jane', 'smith, john wants Eagle']) {
    const ctx = createChatContext();
    const out = finalizeMessage(ctx, t, 'alias', []);
    assert.ok(!/tyler|brooks|JOHN|jane|smith/i.test(out), out);
    assert.match(out, /(Scout|Adult) [A-Z]/);
  }
});
test('2: sidepanel shows a standing "Check for names before sending" note, and the preview shows the lowercase caveat', async () => {
  const fs = await import('node:fs');
  const html = fs.readFileSync(new URL('../sidepanel.html', import.meta.url), 'utf8');
  assert.match(html, /id="typed-note"[^>]*>\s*<strong>Check for names before sending/);
  assert.match(html, /id="pv-note"[^>]*>\s*<strong>Names in lowercase or unusual spelling may not be caught - read every line/);
  assert.ok(html.indexOf('typed-note') < html.indexOf('id="input"'), 'note sits above the input');
});

// 3 ---------------------------------------------------------------------------------------------
test('3: ALL-CAPS names in page free text are aliased (First Last and LAST, FIRST)', () => {
  const r = page({ text: 'JOHN SMITH completed COOKING. Contact MARY JONES about SMITH, JOHN. BSA and YPT stay.' });
  for (const w of ['JOHN', 'SMITH', 'MARY', 'JONES']) assert.ok(!has(r.page, w), r.page.text);
  assert.match(r.page.text, /COOKING/);
  assert.match(r.page.text, /BSA and YPT/);
});
test('3: ALL-CAPS names in table cells match the mixed-case name from another cell (same alias)', () => {
  const r = page({ text: 'SMITH, JOHN is ready', tables: [{ headers: ['Name', 'Rank'], rows: [['John Smith', 'Star'], ['DOE, JANE', 'Life']] }] });
  assert.ok(!has(r.page, 'SMITH') && !has(r.page, 'JOHN') && !has(r.page, 'DOE') && !has(r.page, 'JANE'), J(r.page));
  assert.match(r.page.text, /^Scout A is ready/);
});
test('3: a single ALL-CAPS non-vocabulary word is flagged; acronyms and rank words are not', () => {
  assert.ok(findCandidates('Please see TYLER about it').includes('TYLER'));
  assert.deepEqual(findCandidates('BSA YPT SPL PLC GSS GTA SM ASM OA STEM CPR COOKING EAGLE'), []);
  assert.equal(isNameToken('BSA'), false);
  assert.equal(isNameToken('JOHN'), true);
});

// 4 ---------------------------------------------------------------------------------------------
test('4: lowercase names in page text / non-name columns are flagged in the preview scan', () => {
  const r = page({ text: 'tyler brooks forgot his slip. smith, john is ready.', tables: [{ headers: ['Event', 'Notes'], rows: [['Campout', 'jane doe forgot her permission slip']] }] });
  const f = flagsOf(r);
  for (const w of ['tyler brooks', 'smith, john', 'jane doe']) assert.ok(f.includes(w), `${w} in ${J(f)}`);
});
test('4: clicking a lowercase flag hides that name; the preview marks it', () => {
  const ctx = createChatContext();
  const raw = { url: 'https://advancements.scouting.org/x', title: '', text: 'tyler brooks forgot his slip', tables: [], headings: [] };
  let p = buildPagePayload(raw, ctx.session, { question: 'q' });
  addSessionNames(ctx, ['tyler brooks']);
  p = buildPagePayload(raw, ctx.session, { question: 'q', extraNames: ctx.sessionNames });
  assert.ok(!/tyler|brooks/i.test(p.page.text), p.page.text);
  const dom = new JSDOM('<pre id=p></pre>');
  renderPreview(dom.window.document, dom.window.document.getElementById('p'), { text: 'tyler brooks forgot' }, ['tyler brooks'], () => {});
  assert.equal(dom.window.document.querySelector('mark').textContent, 'tyler brooks');
});
test('4: ordinary lowercase page text is not flooded with flags', () => {
  const r = page({ text: 'The scout completed the requirements for cooking and will attend the camping trip next month with the patrol.' });
  assert.deepEqual(flagsOf(r).filter((x) => x !== 'Summarize' && x !== 'hi'), []);
});

// 5 ---------------------------------------------------------------------------------------------
test('5: CJK / Hangul / Cyrillic names in a Name column are replaced; odd name cells are aliased whole', () => {
  const r = page({ tables: [{ headers: ['Name', 'Rank'], rows: [['李伟', 'Star'], ['김민수', 'Life'], ['王小明 / Tom', 'Star'], ['Иван Петров', 'Life']] }], text: '李伟 earned it.' });
  for (const w of ['李伟', '김민수', '王小明', 'Tom', 'Иван', 'Петров']) assert.ok(!J(r.page).includes(w), `${w}: ${J(r.page)}`);
});
test('5: uncased-script runs elsewhere are flagged as candidates', () => {
  for (const s of ['李伟 is great', '홍길동 here', 'สมชาย ใจดี', 'محمد علي', 'דוד כהן', 'राम शर्मा']) assert.ok(findCandidates(s).length >= 1, s);
  const r = page({ text: 'Please thank 李伟 for the help' });
  assert.ok(flagsOf(r).includes('李伟'));
  assert.ok(findCandidates('Please thank 李伟').includes('李伟'));
});
test('5: clicking a flagged CJK run hides it', () => {
  const ctx = createChatContext();
  const raw = { url: 'https://advancements.scouting.org/x', title: '', text: 'Please thank 李伟 now', tables: [], headings: [] };
  addSessionNames(ctx, ['李伟']);
  const p = buildPagePayload(raw, ctx.session, { question: 'q', extraNames: ctx.sessionNames });
  assert.ok(!p.page.text.includes('李伟'), p.page.text);
});

// 7 ---------------------------------------------------------------------------------------------
test('7: the extension\'s own "Headings:" prefix is not flagged', () => {
  const r = page({ headings: ['Advancement History'], text: 'ok' });
  assert.match(r.page.text, /^Headings: /);
  assert.ok(!flagsOf(r).some((f) => /headings/i.test(f)), J(flagsOf(r)));
});
