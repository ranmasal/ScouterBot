// HTML guide parser: strips site chrome, walks H1/H2/H3 into sections.
import * as cheerio from 'cheerio';

const JUNK_TAGS = 'script,style,noscript,template,iframe,svg,canvas,input,select,button,textarea,object,embed';
const CHROME_TAGS = 'nav,footer,aside,[role=navigation],[role=banner],[role=contentinfo],[role=complementary],[aria-hidden=true],[hidden]';
const CHROME_CLASS =
  /(^|[-_\s])(nav|navbar|navigation|menu|megamenu|mega|footer|breadcrumbs?|cookie|cookies|consent|chat|chatbot|livechat|search|skip|skiplink|sidebar|social|share|modal|popup|toolbar|utility|newsletter|subscribe|print-only|sr-only|visually-hidden)([-_\s]|$)/i;
const NOISE_LINE =
  /^(back to top|top of page|print( this page)?|share( this page)?|skip to (main )?content|was this (page )?helpful\??|on this page|table of contents)$/i;

const HEADINGS = new Set(['h1', 'h2', 'h3', 'h4', 'h5', 'h6']);
const INLINE = new Set(['a', 'span', 'b', 'strong', 'i', 'em', 'u', 'sup', 'sub', 'br', 'small', 'code', 'mark', 'abbr', 'font', 'cite', 'q', 's', 'del', 'ins', 'label', 'time', 'img', 'wbr']);
const BLOCKISH = new Set(['p', 'div', 'ul', 'ol', 'li', 'table', 'section', 'article', 'blockquote', 'pre', 'dl', 'dt', 'dd', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'figure', 'tr', 'main']);

export const normText = (s) =>
  s
    .replace(/[   ]/g, ' ')
    .replace(/[​-‍﻿]/g, '')
    .replace(/[ \t\r\f\v]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{2,}/g, '\n')
    .trim();

export const normKey = (s) => normText(s).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

function textOf(node) {
  if (node.type === 'text') return node.data;
  if (node.type !== 'tag') return '';
  if (node.name === 'br') return '\n';
  return (node.children || []).map(textOf).join('');
}
const hasBlock = (node) =>
  (node.children || []).some((c) => c.type === 'tag' && (BLOCKISH.has(c.name) || hasBlock(c)));

function findAnchor(node) {
  if (node.attribs?.id) return node.attribs.id;
  const stack = [...(node.children || [])];
  while (stack.length) {
    const c = stack.shift();
    if (c.type !== 'tag') continue;
    if (c.name === 'a' && (c.attribs.id || c.attribs.name)) return c.attribs.id || c.attribs.name;
    stack.push(...(c.children || []));
  }
  // an empty <a name="x"> placed just before the heading
  let p = node.prev;
  while (p && p.type === 'text' && !p.data.trim()) p = p.prev;
  if (p?.type === 'tag' && p.name === 'a' && (p.attribs.id || p.attribs.name) && !textOf(p).trim()) return p.attribs.id || p.attribs.name;
  return null;
}

/**
 * Parse a guide page into sections.
 * @returns {{title:string, sections:{path:string[], anchor:string|null, paras:string[]}[]}}
 * hints: { h1Strip?: regexSource, removeSelectors?: string[], contentSelector?: string, noiseLines?: regexSource[] }
 * anchors: optional Map(normKey(heading) -> anchor) taken from the table-of-contents page.
 */
export function parseHtmlGuide(html, { hints = {}, anchors = null } = {}) {
  const $ = cheerio.load(html);
  const titleTag = normText($('head title').first().text() || $('title').first().text()).replace(/\s*[|\-–—]\s*(Scouting America|BSA).*$/i, '');
  $('head').remove();
  $(JUNK_TAGS).remove();
  $('[style*="display:none"],[style*="display: none"]').remove();
  // The content H1: prefer one inside main/article, else the first H1 that is not in header/nav/footer, else the first H1.
  const h1s = $('h1').get();
  const chosenH1 =
    $('main h1, [role=main] h1, article h1').get(0) ||
    h1s.find((h) => $(h).closest('header,nav,footer,aside,[role=banner],[role=navigation]').length === 0) ||
    h1s[0] ||
    null;
  const holdsH1 = (el) => chosenH1 && (el === chosenH1 || $(el).find(chosenH1).length > 0);
  const dropUnlessH1 = (sel) => $(sel).filter((_, el) => !holdsH1(el)).remove();
  dropUnlessH1(CHROME_TAGS);
  dropUnlessH1('header');
  if (hints.removeSelectors?.length) dropUnlessH1(hints.removeSelectors.join(','));
  $('[class],[id]')
    .filter((_, el) => {
      const tokens = `${el.attribs.class || ''} ${el.attribs.id || ''}`;
      return CHROME_CLASS.test(tokens) && !HEADINGS.has(el.name) && el.name !== 'body' && el.name !== 'html' && !holdsH1(el) && !($(el).find('h2').length > 0 && $(el).text().length > 2000);
    })
    .remove();

  const extraNoise = (hints.noiseLines || []).map((r) => new RegExp(r, 'i'));
  const isNoise = (t) => NOISE_LINE.test(t) || extraNoise.some((r) => r.test(t));
  const h1Strip = hints.h1Strip ? new RegExp(hints.h1Strip, 'i') : null;

  let title = '';
  const sections = [];
  let cur = null;
  let started = false;

  const open = (path, anchor) => {
    cur = { path, anchor, paras: [] };
    sections.push(cur);
  };
  const emit = (text, prefix = '') => {
    const t = normText(text);
    if (!t || isNoise(t) || !cur) return;
    const full = prefix + t;
    if (cur.paras[cur.paras.length - 1] === full) return;
    cur.paras.push(full);
  };
  const headingText = (el) => normText(textOf(el)).replace(/\s*[:：]\s*$/, '');

  function handleHeading(el) {
    const level = Number(el.name[1]);
    const text = headingText(el);
    if (!text) return;
    if (level === 1) {
      if (started || (chosenH1 && el !== chosenH1)) return; // ignore any other H1 (site chrome such as logos)
      started = true;
      title = h1Strip ? text.replace(h1Strip, '').trim() || text : text;
      open([title], null);
      return;
    }
    if (!started) return;
    const anchor = findAnchor(el) || anchors?.get(normKey(text)) || null;
    if (level === 2) open([title, text], anchor);
    else if (level === 3) open(cur.path.length >= 2 ? [cur.path[0], cur.path[1], text] : [title, text], anchor);
    else emit(text); // h4-h6 are kept as a leading line of the current section
  }

  function flushInline(buf, prefix) {
    if (!buf.length) return;
    emit(buf.join(''), prefix);
    buf.length = 0;
  }

  function walk(el, prefix = '') {
    let usedPrefix = false;
    const buf = [];
    const flush = () => {
      if (buf.join('').trim() && prefix && !usedPrefix) {
        usedPrefix = true;
        flushInline(buf, prefix);
      } else flushInline(buf, prefix && usedPrefix ? '  ' : '');
    };
    for (const c of el.children || []) {
      if (c.type === 'text') {
        buf.push(c.data);
        continue;
      }
      if (c.type !== 'tag') continue;
      if (INLINE.has(c.name) && !hasBlock(c)) {
        buf.push(textOf(c));
        continue;
      }
      flush();
      if (HEADINGS.has(c.name)) handleHeading(c);
      else if (!started) walk(c); // keep looking for the first H1
      else if (c.name === 'table') walkTable(c);
      else if (c.name === 'ul' || c.name === 'ol') {
        for (const li of (c.children || []).filter((x) => x.type === 'tag' && x.name === 'li')) walk(li, '- ');
        for (const other of (c.children || []).filter((x) => x.type === 'tag' && x.name !== 'li')) walk({ children: [other] });
      } else if (c.name === 'pre') emit(textOf(c));
      else if (c.name === 'p' || c.name === 'dt' || c.name === 'dd' || c.name === 'figcaption' || c.name === 'caption') {
        if (hasBlock(c)) walk(c);
        else emit(textOf(c));
      } else walk(c);
    }
    flush();
  }

  function walkTable(t) {
    const rows = [];
    const stack = [...(t.children || [])];
    const trs = [];
    while (stack.length) {
      const n = stack.shift();
      if (n.type !== 'tag') continue;
      if (n.name === 'tr') trs.push(n);
      else if (n.name !== 'table') stack.unshift(...(n.children || []));
    }
    for (const tr of trs) {
      const cells = (tr.children || []).filter((x) => x.type === 'tag' && (x.name === 'td' || x.name === 'th')).map((x) => normText(textOf(x)).replace(/\n/g, ' '));
      if (cells.some(Boolean)) rows.push(cells.join(' | '));
    }
    for (const r of rows) emit(r);
  }

  let root = hints.contentSelector ? $(hints.contentSelector).get(0) : null;
  root = root || $('body').get(0) || $.root().get(0);
  if (!chosenH1) {
    // no H1 at all: fall back to the <title> tag as chapter title
    started = true;
    title = titleTag || 'Untitled';
    open([title], null);
  }
  walk(root);
  return { title, sections: sections.filter((s) => s.paras.length) };
}
