// ScouterBot content script (classic script, no imports). Does NOTHING until the side panel
// sends {type:'SB_READ_PAGE'}. Returns the raw, un-anonymized page content to the extension only.
(function () {
  'use strict';
  var LIMITS = { text: 60000, tables: 30, rows: 300, cols: 40, cell: 200, headings: 50, caption: 200 };
  var SKIP = { SCRIPT: 1, STYLE: 1, NOSCRIPT: 1, TEMPLATE: 1, HEAD: 1, INPUT: 1, TEXTAREA: 1, SVG: 1, CANVAS: 1, OBJECT: 1, EMBED: 1, LINK: 1, META: 1 };
  var BLOCK = { P: 1, DIV: 1, LI: 1, UL: 1, OL: 1, H1: 1, H2: 1, H3: 1, H4: 1, H5: 1, H6: 1, SECTION: 1, ARTICLE: 1, HEADER: 1, FOOTER: 1, NAV: 1, MAIN: 1, ASIDE: 1, TR: 1, BR: 1, FORM: 1, FIELDSET: 1, BLOCKQUOTE: 1, PRE: 1, DL: 1, DT: 1, DD: 1 };
  var CELL_ROLES = { cell: 1, gridcell: 1, columnheader: 1, rowheader: 1 };

  function clean(s) { return String(s == null ? '' : s).replace(/[ ​\s]+/g, ' ').trim(); }
  function cap(s, n) { s = clean(s); return s.length > n ? s.slice(0, n) : s; }
  function lc(s) { return (s || '').toLowerCase(); }

  function isHidden(el) {
    if (el.nodeType !== 1) return false;
    if (el.hasAttribute('hidden') || el.getAttribute('aria-hidden') === 'true') return true;
    var w = el.ownerDocument && el.ownerDocument.defaultView;
    if (w && w.getComputedStyle) {
      try {
        var cs = w.getComputedStyle(el);
        if (cs.display === 'none' || cs.visibility === 'hidden' || cs.visibility === 'collapse') return true;
      } catch (e) { /* ignore */ }
    }
    return false;
  }

  function selectLabel(sel) {
    var label = sel.getAttribute('aria-label') || '';
    if (!label && sel.id && sel.ownerDocument) {
      var l = sel.ownerDocument.querySelector('label[for="' + String(sel.id).replace(/"/g, '') + '"]');
      if (l) label = l.textContent;
    }
    if (!label && sel.closest) { var wl = sel.closest('label'); if (wl) label = wl.textContent.replace(sel.textContent, ''); }
    return clean(label);
  }
  function selectedOptions(sel) {
    var out = [];
    var opts = sel.options || sel.querySelectorAll('option');
    for (var i = 0; i < opts.length; i++) if (opts[i].selected) out.push(clean(opts[i].textContent));
    return out.filter(Boolean);
  }

  function childrenOf(node) {
    // Flattened composed children: open shadow roots, slots, same-origin iframes.
    var out = [];
    if (node.nodeType === 1) {
      if (node.shadowRoot) return Array.prototype.slice.call(node.shadowRoot.childNodes);
      if (node.tagName === 'SLOT') {
        var assigned = node.assignedNodes ? node.assignedNodes({ flatten: true }) : [];
        return assigned.length ? Array.prototype.slice.call(assigned) : Array.prototype.slice.call(node.childNodes);
      }
      if (node.tagName === 'IFRAME' || node.tagName === 'FRAME') {
        try { var d = node.contentDocument; if (d && d.body) return [d.body]; } catch (e) { /* cross-origin */ }
        return [];
      }
    }
    return Array.prototype.slice.call(node.childNodes || []);
  }

  function Ctx(collect) { this.out = []; this.len = 0; this.tables = []; this.selected = []; this.collect = collect; }
  Ctx.prototype.push = function (s) { if (this.len < LIMITS.text * 2) { this.out.push(s); this.len += s.length; } };

  function collectSelectedInHidden(el, ctx) {
    var nodes = [];
    try { nodes = el.querySelectorAll('[aria-selected="true"]'); } catch (e) { return; }
    if (el.getAttribute && el.getAttribute('aria-selected') === 'true') nodes = [el];
    for (var i = 0; i < nodes.length; i++) { var t = cap(nodes[i].textContent, 80); if (t && ctx.selected.indexOf(t) < 0) ctx.selected.push(t); }
  }

  function isAriaTable(el) { var r = lc(el.getAttribute && el.getAttribute('role')); return r === 'table' || r === 'grid' || r === 'treegrid'; }

  function isDivGrid(el) {
    if (el.nodeType !== 1 || el.tagName === 'TABLE' || el.tagName === 'UL' || el.tagName === 'OL') return false;
    var kids = Array.prototype.filter.call(el.children || [], function (c) { return !SKIP[c.tagName]; });
    if (kids.length < 2) return false;
    var cls = lc(el.getAttribute('class'));
    var rowish = kids.filter(function (k) { return /(^|[\s_-])(row|tr)([\s_-]|$)/.test(lc(k.getAttribute('class'))) || /row/.test(lc(k.getAttribute('class'))); });
    if (rowish.length < 2 || rowish.length < kids.length - 1) return false;
    if (!/table|grid|list|roster|rows/.test(cls) && rowish.length < 3) return false;
    var counts = rowish.map(function (r) { return r.children.length; });
    return counts[0] >= 2 && counts.filter(function (c) { return c === counts[0]; }).length >= Math.ceil(counts.length * 0.7);
  }

  function cellText(el) {
    var c = new Ctx(false);
    walk(el, c, true);
    return cap(c.out.join(''), LIMITS.cell);
  }

  function rowsFromHtmlTable(t) {
    var trs = Array.prototype.slice.call(t.querySelectorAll('tr')).filter(function (tr) { return tr.closest('table') === t; });
    var rows = [], headerRow = null;
    trs.forEach(function (tr, i) {
      if (isHidden(tr)) return;
      var cells = Array.prototype.filter.call(tr.children, function (c) { return (c.tagName === 'TD' || c.tagName === 'TH') && !isHidden(c); });
      var vals = cells.map(cellText).slice(0, LIMITS.cols);
      if (!vals.some(Boolean)) return;
      var allTh = cells.length > 0 && cells.every(function (c) { return c.tagName === 'TH'; });
      if (!headerRow && (allTh || (tr.parentNode && tr.parentNode.tagName === 'THEAD'))) headerRow = vals; else rows.push(vals);
    });
    if (!headerRow && rows.length) headerRow = rows.shift();
    return { headers: headerRow || [], rows: rows };
  }

  function rowsFromRoleTable(t) {
    var rowEls = Array.prototype.slice.call(t.querySelectorAll('[role="row"]'));
    var rows = [], headerRow = null;
    rowEls.forEach(function (r) {
      if (isHidden(r)) return;
      var cells = Array.prototype.filter.call(r.querySelectorAll('[role]'), function (c) { return CELL_ROLES[lc(c.getAttribute('role'))] && !isHidden(c); });
      var vals = cells.map(cellText).slice(0, LIMITS.cols);
      if (!vals.some(Boolean)) return;
      var isHead = cells.length > 0 && cells.every(function (c) { return lc(c.getAttribute('role')) === 'columnheader'; });
      if (!headerRow && isHead) headerRow = vals; else rows.push(vals);
    });
    if (!headerRow && rows.length) headerRow = rows.shift();
    return { headers: headerRow || [], rows: rows };
  }

  function rowsFromDivGrid(g) {
    var kids = Array.prototype.filter.call(g.children, function (k) { return /row/.test(lc(k.getAttribute('class'))) && !isHidden(k); });
    var rows = [], headerRow = null;
    kids.forEach(function (k) {
      var vals = Array.prototype.filter.call(k.children, function (c) { return !isHidden(c); }).map(cellText).slice(0, LIMITS.cols);
      if (!vals.some(Boolean)) return;
      if (!headerRow && /head/.test(lc(k.getAttribute('class')))) headerRow = vals; else rows.push(vals);
    });
    if (!headerRow && rows.length) headerRow = rows.shift();
    return { headers: headerRow || [], rows: rows };
  }

  function addTable(el, kind, ctx) {
    var data = kind === 'html' ? rowsFromHtmlTable(el) : kind === 'aria' ? rowsFromRoleTable(el) : rowsFromDivGrid(el);
    var caption = '';
    if (kind === 'html') { var cp = el.querySelector('caption'); if (cp) caption = cap(cp.textContent, LIMITS.caption); }
    else caption = cap(el.getAttribute('aria-label') || '', LIMITS.caption);
    if (!data.rows.length && !data.headers.length) return false;
    if (ctx.tables.length >= LIMITS.tables) return true;
    var t = { headers: data.headers, rows: data.rows.slice(0, LIMITS.rows) };
    if (caption) t.caption = caption;
    ctx.tables.push(t);
    ctx.push('\n[Table ' + ctx.tables.length + (caption ? ': ' + caption : '') + ']\n');
    return true;
  }

  function walk(node, ctx, inCell) {
    if (node.nodeType === 3) { ctx.push(node.nodeValue.replace(/\s+/g, ' ')); return; }
    if (node.nodeType !== 1 && node.nodeType !== 11 && node.nodeType !== 9) return;
    if (node.nodeType === 1) {
      if (SKIP[node.tagName] || SKIP[(node.tagName || '').toUpperCase()]) return;
      if (isHidden(node)) { collectSelectedInHidden(node, ctx); return; }
      if (node.tagName === 'SELECT') {
        var sel = selectedOptions(node);
        if (sel.length) { var lb = selectLabel(node); ctx.push(' [' + (lb ? lb + ': ' : '') + sel.join(', ') + '] '); }
        return;
      }
      if (ctx.collect && !inCell) {
        if (node.tagName === 'TABLE' && addTable(node, 'html', ctx)) return;
        if (isAriaTable(node) && addTable(node, 'aria', ctx)) return;
        if (isDivGrid(node) && addTable(node, 'div', ctx)) return;
      }
      if (lc(node.getAttribute('role')) === 'option' || lc(node.getAttribute('role')) === 'tab') {
        if (node.getAttribute('aria-selected') === 'true') { var st = cap(node.textContent, 80); if (st && ctx.selected.indexOf(st) < 0) ctx.selected.push(st); }
      }
    }
    var block = node.nodeType === 1 && BLOCK[node.tagName];
    if (block) ctx.push('\n');
    var kids = childrenOf(node);
    for (var i = 0; i < kids.length; i++) walk(kids[i], ctx, inCell);
    if (block) ctx.push('\n');
    else if (node.nodeType === 1 && (node.tagName === 'TD' || node.tagName === 'TH')) ctx.push(' ');
  }

  function collectHeadings(root, out, depth) {
    if (!root || depth > 6) return;
    var els = [];
    try { els = root.querySelectorAll('h1,h2,h3,h4,h5,h6,[role="heading"],*'); } catch (e) { return; }
    for (var i = 0; i < els.length; i++) {
      var el = els[i];
      if (out.length >= LIMITS.headings) return;
      if (el.shadowRoot) collectHeadings(el.shadowRoot, out, depth + 1);
      if (el.tagName === 'IFRAME') { try { if (el.contentDocument) collectHeadings(el.contentDocument, out, depth + 1); } catch (e) { /* x-origin */ } }
      var isH = /^H[1-6]$/.test(el.tagName) || lc(el.getAttribute('role')) === 'heading';
      if (!isH) continue;
      var hidden = false;
      for (var p = el; p && p.nodeType === 1; p = p.parentElement) { if (isHidden(p)) { hidden = true; break; } }
      if (hidden) continue;
      var t = cap(el.textContent, 160);
      if (t && out.indexOf(t) < 0) out.push(t);
    }
  }

  function readPage(doc) {
    doc = doc || document;
    var ctx = new Ctx(true);
    walk(doc.body || doc.documentElement, ctx, false);
    var text = ctx.out.join('').replace(/[\u00a0\u200b]/g, ' ').replace(/[ \t\r\f]+/g, ' ').replace(/ ?\n[ \n]*/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
    if (ctx.selected.length) text += '\n[Selected filters: ' + ctx.selected.join('; ') + ']';
    if (text.length > LIMITS.text) text = text.slice(0, LIMITS.text);
    var headings = [];
    collectHeadings(doc.body || doc, headings, 0);
    return {
      url: doc.location ? doc.location.href : '',
      title: clean(doc.title),
      text: text,
      tables: ctx.tables,
      headings: headings
    };
  }
  var api = { readPage: readPage, LIMITS: LIMITS };
  try { globalThis.__scouterbotReader = api; } catch (e) { /* ignore */ }

  if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.onMessage) {
    chrome.runtime.onMessage.addListener(function (msg, sender, sendResponse) {
      if (!msg || msg.type !== 'SB_READ_PAGE') return false;
      try { sendResponse({ ok: true, raw: readPage(document) }); }
      catch (e) { sendResponse({ ok: false, error: 'read_failed' }); }
      return false;
    });
  }
})();
