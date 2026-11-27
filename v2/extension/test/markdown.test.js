import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { renderMarkdown, safeHref } from '../src/markdown.js';

const doc = new JSDOM('<!doctype html><body></body>').window.document;
const html = (md, sources) => { const d = doc.createElement('div'); d.appendChild(renderMarkdown(md, { doc, sources })); return d; };

test('basic formatting', () => {
  const d = html('# Title\n\nSome **bold**, *ital*, _under_, `code` text.\n\n- a\n- b\n\n1. x\n2. y\n\n> quote\n\n```\nlet x = <b>1</b>;\n```');
  assert.equal(d.querySelector('h3').textContent, 'Title');
  assert.equal(d.querySelector('strong').textContent, 'bold');
  assert.equal(d.querySelectorAll('em').length, 2);
  assert.equal(d.querySelector('p code').textContent, 'code');
  assert.equal(d.querySelectorAll('ul li').length, 2);
  assert.equal(d.querySelectorAll('ol li').length, 2);
  assert.ok(d.querySelector('blockquote'));
  assert.equal(d.querySelector('pre code').textContent, 'let x = <b>1</b>;');
  assert.equal(d.querySelector('pre b'), null);
});
test('XSS: raw html is shown as text', () => {
  const d = html('<img src=x onerror=alert(1)> <script>alert(1)</script> <b onclick=x>hi</b>');
  assert.equal(d.querySelector('img'), null); assert.equal(d.querySelector('script'), null); assert.equal(d.querySelector('b'), null);
  assert.ok(d.textContent.includes('<img src=x onerror=alert(1)>'));
});
test('XSS: nested html inside emphasis/link/heading/list', () => {
  const d = html('**<img src=x onerror=1>** [<svg onload=1>](https://ok.example/) # x\n\n- <iframe src=//evil>\n\n## <script>1</script>');
  assert.equal(d.querySelectorAll('img,svg,iframe,script').length, 0);
});
test('XSS: javascript:, data:, vbscript: links are not links', () => {
  for (const u of ['javascript:alert(1)', 'JaVaScRiPt:alert(1)', ' javascript:alert(1)', 'data:text/html,<script>1</script>', 'vbscript:x', '//evil.com', 'file:///etc/passwd']) {
    const d = html(`[click](${u})`);
    assert.equal(d.querySelector('a'), null, u);
  }
  assert.equal(safeHref('javascript:1'), null);
});
test('safe links open in new tab with noopener', () => {
  const a = html('[site](https://www.scouting.org/x?y=1)').querySelector('a');
  assert.equal(a.href, 'https://www.scouting.org/x?y=1'); assert.equal(a.target, '_blank'); assert.match(a.rel, /noopener/);
});
test('citations link to sources only when source url is safe', () => {
  const src = { 1: { url: 'https://www.scouting.org/gss' }, 2: { url: 'javascript:alert(1)' } };
  const d = html('Rule [1] and [2] and [3].', src);
  const as = d.querySelectorAll('a.cite');
  assert.equal(as.length, 1); assert.equal(as[0].textContent, '[1]'); assert.equal(as[0].rel, 'noopener noreferrer');
  assert.equal(d.textContent, 'Rule [1] and [2] and [3].');
});
test('attributes cannot be injected via link text or url', () => {
  const d = html('[x" onmouseover="alert(1)](https://a.example/" onclick="1)');
  for (const el of d.querySelectorAll('*')) for (const at of el.attributes) assert.ok(!/^on/i.test(at.name));
});
test('empty/non-string input', () => {
  assert.equal(html('').childNodes.length, 0); assert.equal(html(null).childNodes.length, 0);
});
test('snake_case and stray asterisks are not emphasised', () => {
  const d = html('use snake_case_name and 2 * 3 * 4');
  assert.equal(d.querySelector('em'), null);
});
test('deeply nested emphasis does not blow up', () => {
  html('*'.repeat(500) + 'x' + '*'.repeat(500)); html('['.repeat(2000));
});
test('source has no innerHTML usage', async () => {
  const fs = await import('node:fs');
  for (const f of ['markdown.js', 'sidepanel.js']) assert.ok(!/innerHTML|outerHTML|insertAdjacentHTML|document\.write|eval\(|new Function/.test(fs.readFileSync(new URL('../src/' + f, import.meta.url), 'utf8')), f);
});
