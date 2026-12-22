// Safe mini-markdown renderer: builds DOM nodes with textContent only. Never assigns HTML strings.
const INLINE = /`([^`\n]+)`|\[([^\]\n]+)\]\(([^)\s]+)\)|\*\*(.+?)\*\*|__(.+?)__|\*([^*\s][^*\n]*?)\*|(?<![\w])_([^_\s][^_\n]*?)_(?![\w])|\[(\d{1,3})\]/g;

export function safeHref(url) {
  try {
    const u = new URL(String(url).trim());
    return u.protocol === 'https:' || u.protocol === 'http:' ? u.href : null;
  } catch { return null; }
}

function link(doc, href, children, cls) {
  const a = doc.createElement('a');
  a.href = href; a.target = '_blank'; a.rel = 'noopener noreferrer';
  if (cls) a.className = cls;
  for (const c of children) a.appendChild(c);
  return a;
}

function inline(doc, text, opts, depth = 0) {
  const out = [];
  let last = 0, m;
  INLINE.lastIndex = 0;
  const re = new RegExp(INLINE.source, 'g');
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(doc.createTextNode(text.slice(last, m.index)));
    last = m.index + m[0].length;
    if (m[1] !== undefined) { const c = doc.createElement('code'); c.textContent = m[1]; out.push(c); }
    else if (m[2] !== undefined) {
      const href = safeHref(m[3]);
      const kids = depth < 3 ? inline(doc, m[2], { ...opts, noCite: true }, depth + 1) : [doc.createTextNode(m[2])];
      if (href) out.push(link(doc, href, kids)); else for (const k of kids) out.push(k);
    }
    else if (m[4] !== undefined || m[5] !== undefined) { const b = doc.createElement('strong'); for (const k of depth < 3 ? inline(doc, m[4] ?? m[5], opts, depth + 1) : [doc.createTextNode(m[4] ?? m[5])]) b.appendChild(k); out.push(b); }
    else if (m[6] !== undefined || m[7] !== undefined) { const i = doc.createElement('em'); for (const k of depth < 3 ? inline(doc, m[6] ?? m[7], opts, depth + 1) : [doc.createTextNode(m[6] ?? m[7])]) i.appendChild(k); out.push(i); }
    else if (m[8] !== undefined) {
      const src = opts.sources && opts.sources[Number(m[8])];
      const href = src && !opts.noCite ? safeHref(src.url) : null;
      if (href) out.push(link(doc, href, [doc.createTextNode(`[${m[8]}]`)], 'cite')); else out.push(doc.createTextNode(m[0]));
    }
  }
  if (last < text.length) out.push(doc.createTextNode(text.slice(last)));
  return out;
}

const isRow = (l) => /^\s*\|.*\|\s*$/.test(l);
const isSeparator = (l) => /^\s*\|(\s*:?-{3,}:?\+?\s*\|)+\s*$/.test(l);
/** Cells of a | row; a \| inside a cell is a literal bar. */
function cells(l) {
  return l.trim().replace(/^\|/, '').replace(/\|$/, '').split(/(?<!\\)\|/).map((c) => c.replace(/\\\|/g, '|').trim());
}

/**
 * @param text    markdown from the model (untrusted)
 * @param opts    {doc, sources: {[id]: {url,title}}}
 * @returns DocumentFragment
 */
export function renderMarkdown(text, { doc = globalThis.document, sources = {} } = {}) {
  const frag = doc.createDocumentFragment();
  const lines = String(text == null ? '' : text).replace(/\r\n?/g, '\n').split('\n');
  const opts = { sources };
  let i = 0;
  const append = (el, str) => { for (const n of inline(doc, str, opts)) el.appendChild(n); };
  while (i < lines.length) {
    const line = lines[i];
    if (/^\s*$/.test(line)) { i++; continue; }
    const fence = line.match(/^\s*(```|~~~)/);
    if (fence) {
      const buf = []; i++;
      while (i < lines.length && !lines[i].trim().startsWith(fence[1])) buf.push(lines[i++]);
      i++;
      const pre = doc.createElement('pre'), code = doc.createElement('code');
      code.textContent = buf.join('\n'); pre.appendChild(code); frag.appendChild(pre); continue;
    }
    const h = line.match(/^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/);
    if (h) { const el = doc.createElement(`h${Math.min(6, Math.max(3, h[1].length + 2))}`); append(el, h[2]); frag.appendChild(el); i++; continue; }
    if (/^\s*>/.test(line)) {
      const buf = [];
      while (i < lines.length && /^\s*>/.test(lines[i])) buf.push(lines[i++].replace(/^\s*>\s?/, ''));
      const bq = doc.createElement('blockquote'); append(bq, buf.join(' ')); frag.appendChild(bq); continue;
    }
    const ul = /^\s*[-*•]\s+/, ol = /^\s*\d{1,3}[.)]\s+/;
    if (ul.test(line) || ol.test(line)) {
      const ordered = ol.test(line);
      const re = ordered ? ol : ul;
      const list = doc.createElement(ordered ? 'ol' : 'ul');
      while (i < lines.length && re.test(lines[i])) {
        const li = doc.createElement('li'); append(li, lines[i].replace(re, '')); list.appendChild(li); i++;
      }
      frag.appendChild(list); continue;
    }
    if (/^\s*([-*_])\1{2,}\s*$/.test(line)) { frag.appendChild(doc.createElement('hr')); i++; continue; }
    // Table: a | row followed by a |---| separator row. Cells are text only; a wide table scrolls sideways in its box.
    if (isRow(line) && i + 1 < lines.length && isSeparator(lines[i + 1])) {
      const head = cells(line);
      // A separator cell ending in "+" marks a column shown only after "Show all columns" (placed results, tools.js).
      const extra = cells(lines[i + 1]).map((c) => c.endsWith('+'));
      const table = doc.createElement('table'), thead = doc.createElement('thead'), tbody = doc.createElement('tbody'), tr = doc.createElement('tr');
      head.forEach((c, k) => { const th = doc.createElement('th'); th.scope = 'col'; if (extra[k]) th.className = 'extra'; append(th, c.replace(/_/g, ' ')); tr.appendChild(th); });
      thead.appendChild(tr); table.appendChild(thead);
      i += 2;
      while (i < lines.length && isRow(lines[i])) {
        const row = doc.createElement('tr'), vals = cells(lines[i++]);
        for (let k = 0; k < head.length; k++) { const td = doc.createElement('td'); if (extra[k]) td.className = 'extra'; append(td, vals[k] ?? ''); row.appendChild(td); }
        tbody.appendChild(row);
      }
      table.appendChild(tbody);
      const wrap = doc.createElement('div'); wrap.className = 'table-wrap'; wrap.appendChild(table);
      frag.appendChild(wrap);
      const hidden = extra.filter(Boolean).length;
      if (hidden) {
        table.className = 'some-columns';
        const b = doc.createElement('button'); b.type = 'button'; b.className = 'link show-columns';
        const label = (open) => (open ? 'Show fewer columns' : `Show all ${head.length} columns (${hidden} more)`);
        b.textContent = label(false);
        b.setAttribute('aria-expanded', 'false');
        b.addEventListener('click', () => { const open = table.classList.toggle('some-columns') === false; b.textContent = label(open); b.setAttribute('aria-expanded', String(open)); });
        frag.appendChild(b);
      }
      continue;
    }
    const buf = [];
    while (i < lines.length && !/^\s*$/.test(lines[i]) && !/^\s*(```|~~~)/.test(lines[i]) && !/^\s{0,3}#{1,6}\s/.test(lines[i]) && !/^\s*>/.test(lines[i]) && !ul.test(lines[i]) && !ol.test(lines[i]) && !(isRow(lines[i]) && i + 1 < lines.length && isSeparator(lines[i + 1]))) buf.push(lines[i++]);
    const p = doc.createElement('p');
    buf.forEach((b, k) => { if (k) p.appendChild(doc.createElement('br')); append(p, b); });
    frag.appendChild(p);
  }
  return frag;
}
