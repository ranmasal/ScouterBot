// Regression tests for the independent privacy review (round 2). Inputs reuse /tmp/rv/t1.mjs and t2.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import fs from 'node:fs';
import {
  createSession, buildPagePayload, createChatContext, resetContext, beginPageRead, checkTypedMessage, finalizeMessage,
  addSessionNames, scanBody, buildRedactedBody, findCandidates, isSafeHeader,
} from '../src/privacy/index.js';
import { safeUrl } from '../src/privacy/payload.js';
import { renderPreview } from '../src/preview.js';
import { buildChatBody, chat } from '../src/api.js';

function run(raw, q = 'hi', extra = [], session = createSession()) {
  return { session, ...buildPagePayload({ url: 'https://advancements.scouting.org/x', title: 't', text: '', tables: [], headings: [], ...raw }, session, { question: q, extraNames: extra }) };
}
const J = (x) => JSON.stringify(x);
const leaks = (x, names) => names.filter((n) => new RegExp(`(?<![\\p{L}])${n}(?![\\p{L}])`, 'iu').test(J(x)));

const T1 = {
  url: 'https://advancements.scouting.org/#!/units/12345/youth/1234567?token=abc&name=John',
  title: 'John Smith - Scoutbook',
  text: 'Welcome, Pat Jones\nProfile: Tyler Brooks is a Life Scout. Contact: tbrooks@example.com 555-123-4567. Parent Linda Brooks.\nBorn 03/04/2010. BSA ID 12345678. Member ID: 123456\nApproved by Mark Lee on 2024-01-02',
  tables: [
    { headers: ['Name', 'Rank', 'Counselor', 'Approved By', 'Parent/Guardian', 'Notes'], rows: [
      ['Smith, John', 'Star', 'Dave Wilson', 'Mark Lee', 'Linda Smith', 'Mom Linda said Johnny is sick'],
      ['Doe, Jane A.', 'Life', 'Dave Wilson', 'Mark Lee', 'Bob Doe', 'talk to Jane about camping'] ] },
    { headers: ['Scout', 'Requirement', 'Date'], rows: [['John Smith', 'Cooking 3', '2024-01-02'], ['J. Doe', 'x', 'y']] },
  ],
  headings: ['John Smith', 'Tyler Brooks'],
};

test('reviewer t1: no youth/adult name survives anywhere in the payload', () => {
  const r = run(T1, 'Is John Smith ready for Star? His mom is Linda Smith, phone 555.222.3333');
  const bad = leaks({ m: r.message, p: r.page }, ['John', 'Smith', 'Johnny', 'Tyler', 'Brooks', 'Linda', 'Pat', 'Jones', 'Dave', 'Wilson', 'Mark', 'Lee', 'Jane', 'Doe', 'Bob']);
  assert.deepEqual(bad, [], J(r.page));
  assert.ok(!/example\.com|555|2010|12345678/.test(J(r.page)));
});

test('profile page with no table: title, heading, text and Parent: label', () => {
  const r = run({ url: 'https://scoutbook.scouting.org/mobile/dashboard/youth/123456?x=1', title: 'Tyler Brooks', text: 'Tyler Brooks\nTenderfoot\nPatrol: Eagles\nParent: Linda Brooks (linda@x.com)', headings: ['Tyler Brooks'] });
  assert.deepEqual(leaks(r.page, ['Tyler', 'Brooks', 'Linda']), [], J(r.page));
  assert.match(r.page.text, /Parent: Adult [A-Z]/); // label context => adult
  assert.match(r.page.title, /^Scout [A-Z]$/);
  assert.match(r.page.text, /Tenderfoot/); // rank vocabulary untouched
});

test('Counselor / Approved By / Parent-Guardian / Notes columns are sensitive by default', () => {
  const r = run({ tables: [{ headers: ['Name', 'Rank', 'Counselor', 'Approved By', 'Parent/Guardian', 'Notes', 'Leader', 'Contact'], rows: [
    ['Ann Bee', 'Star', 'Dave Wilson', 'Mark Lee', 'Linda Bee', 'Mom Linda said Johnny is sick', 'Pat Quinn', 'Rae Park'] ] }] });
  assert.deepEqual(leaks(r.page, ['Dave', 'Wilson', 'Mark', 'Lee', 'Linda', 'Pat', 'Quinn', 'Rae', 'Park']), [], J(r.page.tables));
  const row = r.page.tables[0].rows[0];
  assert.equal(row[1], 'Star'); // allowlisted column untouched
  assert.match(row[2], /^Adult [A-Z]$/);
});

test('single-token cell in a person column (Counselor: "Dave") is aliased', () => {
  const r = run({ tables: [{ headers: ['Scout', 'Counselor'], rows: [['Ann Bee', 'Dave']] }], text: 'Dave signed it.' });
  assert.deepEqual(leaks(r.page, ['Dave']), []);
});

test("'Welcome, Pat Jones' is discovered from text", () => {
  const r = run({ text: 'Welcome, Pat Jones\nYour units' });
  assert.deepEqual(leaks(r.page, ['Pat', 'Jones']), [], r.page.text);
  assert.match(r.page.text, /^Welcome, Adult A/);
});

test("nickname 'Johnny' is redacted when 'John' is known", () => {
  const r = run({ text: 'Johnny is sick. Jonny too.', tables: [{ headers: ['Name'], rows: [['John Smith']] }] });
  assert.deepEqual(leaks(r.page, ['Johnny']), [], r.page.text);
});

test("'Jane Doe - Den Leader' in a name column", () => {
  const r = run({ tables: [{ headers: ['Name', 'Role'], rows: [['Jane Doe - Den Leader', 'x']] }], text: 'Ask Jane or Doe.' });
  assert.deepEqual(leaks(r.page, ['Jane', 'Doe']), [], J(r.page));
  assert.match(r.page.tables[0].rows[0][0], /Den Leader$/);
});

test("'Will did great' (common-word first name, capitalised)", () => {
  const r = run({ text: 'Will did great. We will win.', tables: [{ headers: ['Name', 'Rank'], rows: [['Smith, Will', 'Star']] }] });
  assert.match(r.page.text, /^Scout A did great\. We will win\./);
});

test("2-letter name 'Li' (first and last) is redacted everywhere", () => {
  const r = run({ text: 'Li Wu was there. Max Li came. Ask Li.', tables: [{ headers: ['Name'], rows: [['Max Li']] }] });
  assert.deepEqual(leaks(r.page, ['Li', 'Wu', 'Max']), [], r.page.text);
});

test('O\'Brien, McDonald, hyphenated, accented and Jr./III names found in plain text', () => {
  const r = run({ text: "Sean O'Brien and Ian McDonald met Mary-Jane Watson III and José Núñez Jr. today." });
  assert.deepEqual(leaks(r.page, ["O'Brien", 'Sean', 'McDonald', 'Ian', 'Mary-Jane', 'Watson', 'José', 'Núñez']), [], r.page.text);
});

test('Last, First in text and protected vocabulary is not mangled', () => {
  const r = run({ text: 'Brooks, Tyler earned Merit Badge Cooking in March. Troop 123 Life Scout Eagle Scout rank. Guide to Safe Scouting.' });
  assert.deepEqual(leaks(r.page, ['Tyler', 'Brooks']), []);
  assert.match(r.page.text, /Merit Badge Cooking in March\. Troop 123 Life Scout Eagle Scout rank\. Guide to Safe Scouting\./);
});

test('allowlisted headers', () => {
  for (const h of ['Rank', 'Status', 'Merit Badge', 'Requirement', 'Date Completed', 'Count', 'Version', 'Earned', 'Started']) assert.ok(isSafeHeader(h), h);
  for (const h of ['Counselor', 'Approved By', 'Parent/Guardian', 'Notes', 'Leader', 'Contact', 'Name', 'Comments']) assert.ok(!isSafeHeader(h), h);
});

test('facts never draw from non-allowlisted columns', () => {
  const r = run({ tables: [{ headers: ['Name', 'Counselor', 'Rank'], rows: [['A Bee', 'Dave Wilson', 'Star'], ['C Dee', 'Dave Wilson', 'Star']] }] }, 'who is the counselor?');
  assert.ok(!Object.keys(r.page.facts).some((k) => /Counselor/.test(k)), J(r.page.facts));
});

test('URL: /youth/123456 -> :id; no query, no hash; slugs and uuids replaced', () => {
  assert.equal(safeUrl('https://scoutbook.scouting.org/mobile/dashboard/youth/123456?x=1#!/a/b'), 'https://scoutbook.scouting.org/mobile/dashboard/youth/:id');
  assert.equal(safeUrl('https://a.scouting.org/p/3f2b8c1e-aaaa-bbbb-cccc-123456789012/tyler-brooks/v2'), 'https://a.scouting.org/p/:id/:id/:id');
  const r = run({ url: 'https://advancements.scouting.org/#!/units/12345/youth/1234567?token=abc&name=John' });
  assert.equal(r.page.url, 'https://advancements.scouting.org/');
});

test('residual scan flags remaining capitalised words; clicking (session names) removes them', () => {
  const ctx = createChatContext();
  const raw = { url: 'https://x.scouting.org/', title: 'Report', text: 'Tessa went camping. Contact Zed.', tables: [], headings: [] };
  const build = () => { const p = buildPagePayload(raw, ctx.session, { question: 'hi', extraNames: ctx.sessionNames }); const b = buildRedactedBody({ installId: 'i', message: p.message, history: ctx.history, mode: 'page', page: p.page, session: ctx.session }); return { b, flags: scanBody(b) }; };
  let { b, flags } = build();
  assert.ok(flags.includes('Tessa'), J(flags));
  addSessionNames(ctx, ['Tessa']);
  ({ b, flags } = build());
  assert.ok(!flags.includes('Tessa'));
  assert.ok(!/Tessa/.test(J(b)));
});

test('typed message: "Does Tyler Brooks need YPT?" is caught; alias / as-is / known-name paths', () => {
  const ctx = createChatContext();
  const chk = checkTypedMessage(ctx, 'Does Tyler Brooks need YPT? email me a@b.co', []);
  assert.deepEqual(chk.candidates, ['Tyler Brooks']);
  assert.match(chk.aliased, /\[email\]/);
  const asis = finalizeMessage(ctx, 'Does Tyler Brooks need YPT?', 'asis', []);
  assert.equal(asis, 'Does Tyler Brooks need YPT?'); // explicit user choice; PII patterns still masked
  const al = finalizeMessage(ctx, 'Does Tyler Brooks need YPT?', 'alias', []);
  assert.equal(al, 'Does Scout A need YPT?');
  // later messages in the session: known names replaced, nothing left to warn about
  const again = checkTypedMessage(ctx, 'Is Tyler registered? And Brooks?', []);
  assert.equal(again.aliased, 'Is Scout A registered? And [name]?'.replace('[name]', 'Scout A'));
  assert.deepEqual(again.candidates, []);
});

test('typed policy questions with ordinary Scouting words do not nag', () => {
  for (const q of ['What does the Guide to Safe Scouting say about Youth Protection Training?', 'How many adults are needed for a Troop campout?', 'Is a Life Scout eligible for Eagle Scout?']) assert.deepEqual(findCandidates(q), [], q);
});

test('history/alias collision: reset clears history and aliases never carry to another person', () => {
  const ctx = createChatContext();
  const pageA = { url: 'https://x.scouting.org/#a', title: 't', text: '', tables: [{ headers: ['Name'], rows: [['Ann Bee']] }] };
  const pageB = { url: 'https://x.scouting.org/#b', title: 't', text: '', tables: [{ headers: ['Name'], rows: [['Cy Dee']] }] };
  assert.equal(beginPageRead(ctx, pageA).reset, false);
  const a = buildPagePayload(pageA, ctx.session, { question: 'Is Ann Bee ready?' });
  assert.equal(a.message, 'Is Scout A ready?');
  ctx.history.push({ role: 'user', content: a.message }, { role: 'assistant', content: 'Scout A needs one more.' });
  assert.equal(beginPageRead(ctx, pageA).reset, false); // same page keeps aliases
  assert.equal(ctx.history.length, 2);
  assert.equal(beginPageRead(ctx, pageB).reset, true); // different page: reset
  assert.deepEqual(ctx.history, []);
  const b = buildPagePayload(pageB, ctx.session, { question: 'Is Cy Dee ready?' });
  assert.equal(b.message, 'Is Scout A ready?'); // alias A now means a different person, but no history connects them
  assert.equal(buildRedactedBody({ installId: 'i', message: b.message, history: ctx.history, mode: 'page', page: b.page, session: ctx.session }).history.length, 0);
  ctx.sessionNames.push('x'); ctx.history.push({ role: 'user', content: 'z' });
  resetContext(ctx);
  assert.deepEqual([ctx.history, ctx.sessionNames, ctx.session.size], [[], [], 0]);
});

test('history in the outgoing body is re-redacted when a name is added later', () => {
  const ctx = createChatContext();
  ctx.history.push({ role: 'user', content: 'Does Zed need it?' });
  addSessionNames(ctx, ['Zed']);
  const b = buildRedactedBody({ installId: 'i', message: 'ok', history: ctx.history, mode: 'auto', session: ctx.session });
  assert.ok(!/Zed/.test(J(b)));
});

test('preview shows the full body incl. history and installId, highlights flags, has no "don\'t ask again"', () => {
  const dom = new JSDOM('<pre id="p"></pre>');
  const doc = dom.window.document;
  const body = buildChatBody({ installId: 'install-1234', message: 'Q about Tessa', history: [{ role: 'user', content: 'earlier' }, { role: 'assistant', content: 'reply' }], mode: 'page', page: { anonymized: true, url: 'u', title: 't', kind: 'generic', text: 'Tessa here' } });
  let clicked = null;
  const r = renderPreview(doc, doc.getElementById('p'), body, ['Tessa'], (t) => { clicked = t; });
  const shown = doc.getElementById('p').textContent;
  assert.equal(shown, JSON.stringify(body, null, 2)); // exact body, nothing hidden
  assert.match(shown, /install-1234/); assert.match(shown, /"history"/); assert.match(shown, /earlier/); assert.match(shown, /reply/);
  const marks = doc.querySelectorAll('mark.flag');
  assert.equal(marks.length, 2); assert.equal(r.marks, 2);
  assert.match(marks[0].title, /possible name/);
  marks[0].click();
  assert.equal(clicked, 'Tessa');
  const html = fs.readFileSync(new URL('../sidepanel.html', import.meta.url), 'utf8');
  const js = fs.readFileSync(new URL('../src/sidepanel.js', import.meta.url), 'utf8');
  assert.ok(!/ask again|pv-remember|sb_skip_preview/i.test(html + js), 'the skip-preview option must be gone');
  assert.match(js, /buildRedactedBody/); assert.match(js, /body,\s*\}|chat\(\{ baseUrl: state\.cfg\.backendUrl, body \}\)/);
});

test('chat() sends exactly the prebuilt body and still refuses non-anonymized page', async () => {
  let sent;
  const body = buildChatBody({ installId: 'i', message: 'm', history: [], mode: 'page', page: { anonymized: true, url: 'u', title: 't', kind: 'generic', text: 'x' } });
  await chat({ baseUrl: 'https://sb.example.com', body, fetchImpl: async (u, init) => { sent = init.body; return { ok: true, status: 200, headers: { get: () => null }, json: async () => ({ reply: '' }) }; } });
  assert.equal(sent, JSON.stringify(body));
  await assert.rejects(chat({ baseUrl: 'https://sb.example.com', body: { ...body, page: { text: 'x' } }, fetchImpl: async () => { throw new Error('no'); } }), (e) => e.code === 'bad_request');
});

test('no special trust for *.workers.dev: normalizeBackendUrl returns no trusted flag; UI shows exact origin', async () => {
  const { normalizeBackendUrl } = await import('../src/api.js');
  assert.ok(!('custom' in normalizeBackendUrl('https://x.workers.dev')));
  assert.equal(normalizeBackendUrl('http://x.workers.dev').ok, false);
  const js = fs.readFileSync(new URL('../src/sidepanel.js', import.meta.url), 'utf8');
  assert.match(js, /exactly this server/);
  assert.ok(!/workers\.dev/.test(js.replace(/\/\/.*$/gm, '')));
});
