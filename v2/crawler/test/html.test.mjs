import test from 'node:test';
import assert from 'node:assert/strict';
import { parseHtmlGuide } from '../lib/html.mjs';
import { gssHtml } from './helpers.mjs';

const page = () =>
  gssHtml({
    title: 'Camping',
    topics: [
      { id: 'a', title: 'Lightning Risk Reduction', html: '<p>Seek shelter when thunder is heard.</p><ul><li>Count seconds</li><li>Move to a building</li></ul>', subs: [{ id: 'a1', title: 'Thirty-Thirty Rule', html: '<p>If the flash-to-bang is under 30 seconds, take cover.</p>' }] },
      { id: 'b', title: 'Tent Camping', html: '<table><tr><th>Age</th><th>Max</th></tr><tr><td>11</td><td>2 nights</td></tr></table>' },
    ],
  });

test('chrome, menus, scripts, chat, footer are stripped (large noisy page)', () => {
  const html = page();
  assert.ok(html.length > 20000);
  const { sections } = parseHtmlGuide(html);
  const all = sections.flatMap((s) => s.paras).join('\n') + sections.map((s) => s.path.join('>')).join('\n');
  for (const bad of ['Mega menu', 'SCRIPT', 'CHAT WIDGET', 'FOOTER', 'SIDEBAR', 'MENU HEADING', 'Primary Nav', 'Site Logo', 'Skip to main', 'Back to top', 'Copyright']) {
    assert.ok(!all.includes(bad), `leaked: ${bad}`);
  }
  assert.ok(all.includes('Seek shelter when thunder is heard.'));
});

test('H1/H2/H3 become breadcrumb paths with anchors', () => {
  const { title, sections } = parseHtmlGuide(page());
  assert.equal(title, 'Camping');
  const paths = sections.map((s) => s.path.join(' › '));
  assert.deepEqual(paths, ['Camping › Lightning Risk Reduction', 'Camping › Lightning Risk Reduction › Thirty-Thirty Rule', 'Camping › Tent Camping']);
  assert.deepEqual(sections.map((s) => s.anchor), ['a', 'a1', 'b']);
});

test('lists and tables are flattened to text', () => {
  const { sections } = parseHtmlGuide(page());
  assert.ok(sections[0].paras.includes('- Count seconds'));
  assert.ok(sections[2].paras.includes('Age | Max'));
  assert.ok(sections[2].paras.includes('11 | 2 nights'));
});

test('anchors fall back to TOC map when headings have no id', () => {
  const html = gssHtml({ title: 'Camping', topics: [{ title: 'Tent Camping', html: '<p>Text</p>' }] });
  const { sections } = parseHtmlGuide(html, { anchors: new Map([['tent camping', 'b']]) });
  assert.equal(sections[0].anchor, 'b');
});

test('h1Strip hint removes a "Chapter N:" prefix', () => {
  const html = gssHtml({ title: 'Chapter 7: Camping', topics: [{ title: 'T', html: '<p>x</p>' }] });
  assert.equal(parseHtmlGuide(html, { hints: { h1Strip: '^Chapter\\s+\\d+\\s*:\\s*' } }).title, 'Camping');
});

test('page with no H1 falls back to <title>; ASP.NET-style outer <form> does not hide content', () => {
  const html = `<html><head><title>Preface | Scouting America</title></head><body><form id="f"><div><h2>Welcome</h2><p>Hello leaders.</p></div></form></body></html>`;
  const { title, sections } = parseHtmlGuide(html);
  assert.equal(title, 'Preface');
  assert.equal(sections[0].path.join(' › '), 'Preface › Welcome');
  assert.deepEqual(sections[0].paras, ['Hello leaders.']);
});
