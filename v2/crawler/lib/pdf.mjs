// PDF text extraction (pdfjs-dist) + cleanup + decimal-section splitting (Guide to Advancement).
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';

const COLUMN_GAP = 30; // points; larger gaps on one baseline are treated as separate columns
const SIDEBAR_X = 0.62; // cells starting right of this fraction of page width may be sidebar text

/** Returns pages: [{ page, width, rows:[{y, h, cells:[{x, text}]}] }] (rows top-to-bottom). */
export async function extractPdfRows(buffer) {
  const data = new Uint8Array(buffer);
  const task = getDocument({ data, useSystemFonts: false, isEvalSupported: false, verbosity: 0, disableFontFace: true });
  const doc = await task.promise;
  const pages = [];
  try {
    for (let n = 1; n <= doc.numPages; n++) {
      const page = await doc.getPage(n);
      const viewport = page.getViewport({ scale: 1 });
      const content = await page.getTextContent();
      const items = content.items
        .filter((it) => typeof it.str === 'string' && it.str.length)
        .map((it) => ({ x: it.transform[4], y: it.transform[5], w: it.width, h: it.height || Math.abs(it.transform[3]) || 10, s: it.str }));
      items.sort((a, b) => b.y - a.y || a.x - b.x);
      const lines = [];
      for (const it of items) {
        const last = lines[lines.length - 1];
        if (last && Math.abs(last.y - it.y) <= Math.max(2, last.h * 0.4)) last.items.push(it);
        else lines.push({ y: it.y, h: it.h, items: [it] });
      }
      const rows = lines.map((l) => {
        l.items.sort((a, b) => a.x - b.x);
        const cells = [];
        let cell = null;
        let prevEnd = 0;
        for (const it of l.items) {
          if (cell && it.x - prevEnd <= COLUMN_GAP) {
            const gap = it.x - prevEnd;
            const needsSpace = gap > l.h * 0.15 && !cell.text.endsWith(' ') && !it.s.startsWith(' ');
            cell.text += (needsSpace ? ' ' : '') + it.s;
          } else {
            cell = { x: it.x, text: it.s };
            cells.push(cell);
          }
          prevEnd = it.x + it.w;
        }
        cells.forEach((c) => (c.text = c.text.replace(/\s+/g, ' ').trim()));
        return { y: l.y, h: l.h, cells: cells.filter((c) => c.text) };
      }).filter((r) => r.cells.length);
      pages.push({ page: n, width: viewport.width, rows });
      page.cleanup();
    }
  } finally {
    await task.destroy();
  }
  return pages;
}

const edgeKey = (s) => s.toLowerCase().replace(/\d+/g, '#').replace(/\s+/g, ' ').trim();
const DEFAULT_HEADER_PATTERNS = [
  /^\d+\s*\|\s*guide to advancement$/i,
  /^guide to advancement\s*\|\s*\d+$/i,
  /^guide to advancement(\s+\d{4})?$/i,
  /^section\s+\d+\s*\|\s*\d+$/i,
  /^\d+\s*\|\s*section\s+\d+$/i,
];

/** Drop running headers/footers: pattern match, bare page numbers, and edge lines repeated across pages. */
export function stripRunningHeaders(pages, { headerPatterns = [] } = {}) {
  const pats = [...DEFAULT_HEADER_PATTERNS, ...headerPatterns.map((r) => new RegExp(r, 'i'))];
  const rowText = (r) => r.cells.map((c) => c.text).join(' ');
  const counts = new Map();
  const edges = (p) => [...p.rows.slice(0, 2), ...p.rows.slice(-2)];
  for (const p of pages) for (const k of new Set(edges(p).map((r) => edgeKey(rowText(r))))) counts.set(k, (counts.get(k) || 0) + 1);
  const threshold = Math.max(2, Math.ceil(pages.length * 0.3));
  for (const p of pages) {
    const edgeSet = new Set(edges(p));
    p.rows = p.rows.filter((r) => {
      const t = rowText(r);
      if (pats.some((re) => re.test(t))) return false;
      if (!edgeSet.has(r)) return true;
      if (/^\d{1,4}$/.test(t)) return false; // bare page number
      return (counts.get(edgeKey(t)) || 0) < threshold;
    });
  }
  return pages;
}

/** Turn pages into an ordered list of lines {text, page, y, h, side}; sidebar cells go after the body of their page. */
export function pagesToLines(pages) {
  const out = [];
  for (const p of pages) {
    const sideStart = p.width * SIDEBAR_X;
    const multi = p.rows.filter((r) => r.cells.length > 1).length;
    const hasSidebar = multi >= 1 && p.rows.some((r) => r.cells.length > 1 && r.cells[r.cells.length - 1].x >= sideStart);
    // Two-column pages (the Guide to Advancement): many lines have one cell on each half of the page. Reading across
    // would splice the columns line by line, so read the whole left column first, then the right one.
    // Lines of the two columns rarely share a baseline, so count lines with text in each half, not lines with both.
    const mid = p.width * 0.47;
    const leftRows = p.rows.filter((r) => r.cells.some((c) => c.x < mid)).length;
    const rightRows = p.rows.filter((r) => r.cells.some((c) => c.x >= mid && c.x < sideStart)).length;
    const twoCol = p.rows.length >= 8 && leftRows >= p.rows.length * 0.25 && rightRows >= p.rows.length * 0.25;
    const body = [];
    const right = [];
    const side = [];
    for (const r of p.rows) {
      r.cells.forEach((c) => {
        const isSide = hasSidebar && !twoCol && c.x >= sideStart;
        const isRight = twoCol && c.x >= mid;
        (isSide ? side : isRight ? right : body).push({ text: c.text, page: p.page, y: r.y, h: r.h, side: isSide });
      });
    }
    out.push(...body, ...right, ...side);
  }
  return out;
}

const DECIMAL_HEADING = /^(\d{1,2}(?:\.\d{1,2}){2,4})\s+([A-Za-z0-9“"‘'(].{1,118})$/;
export function parseDecimalHeading(line) {
  const m = DECIMAL_HEADING.exec(line.trim());
  if (!m) return null;
  if (/\.{3,}|…|\s\.\s\./.test(m[2])) return null; // table-of-contents leader lines
  if (/\s\d{1,3}$/.test(m[2]) && /\.\s*\d{1,3}$/.test(line)) return null;
  return { number: m[1], title: m[2].trim().replace(/\s+/g, ' '), label: `${m[1]} ${m[2].trim().replace(/\s+/g, ' ')}` };
}

export function isGarbled(t) {
  const tokens = t.split(/\s+/).filter(Boolean);
  if (t.length < 8) return false;
  const alnum = (t.match(/[A-Za-z0-9]/g) || []).length;
  if (alnum / t.length < 0.5) return true;
  if (tokens.length >= 6 && tokens.filter((x) => x.length === 1).length / tokens.length > 0.5) return true;
  return false;
}

const startsNewPara = (t) => /^([•●▪◦•●-]\s|\d+[.)]\s|[a-z][.)]\s|\(\w\)\s)/.test(t);

/** Assemble lines into paragraphs inside one section. */
function linesToParas(lines) {
  const gaps = [];
  for (let i = 1; i < lines.length; i++) if (lines[i].page === lines[i - 1].page && !lines[i].side && !lines[i - 1].side) gaps.push(lines[i - 1].y - lines[i].y);
  gaps.sort((a, b) => a - b);
  const median = gaps.length ? gaps[Math.floor(gaps.length / 2)] : 0;
  const paras = [];
  let cur = '';
  let prev = null;
  for (const l of lines) {
    let brk = !prev || startsNewPara(l.text) || l.side !== prev.side;
    if (!brk && prev.page === l.page && median > 0 && prev.y - l.y > median * 1.5) brk = true;
    if (!brk && prev.page !== l.page && /[.!?:]$/.test(cur) && /^[A-Z]/.test(l.text)) brk = true;
    if (brk) {
      if (cur) paras.push(cur);
      cur = l.text;
    } else if (/[a-z]-$/.test(cur) && /^[a-z]/.test(l.text)) cur = cur.slice(0, -1) + l.text;
    else cur += ' ' + l.text;
    prev = l;
  }
  if (cur) paras.push(cur);
  return paras;
}

/** Remove paragraphs duplicated inside a section (sidebar pull quotes repeating body text). */
export function dedupeParas(paras) {
  const norm = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const kept = [];
  const keptNorm = [];
  for (const p of paras) {
    const n = norm(p);
    if (n.length >= 30 && keptNorm.some((k) => k.includes(n))) continue;
    kept.push(p);
    keptNorm.push(n);
  }
  return kept;
}

/**
 * @param opts { split: 'decimal'|'flat', title?: string, preambleLabel?: string, headerPatterns?: string[] }
 * @returns [{ label, page, paras }]
 */
export function pdfToSections(pagesIn, opts = {}) {
  const pages = stripRunningHeaders(pagesIn, opts);
  const lines = pagesToLines(pages).filter((l) => !isGarbled(l.text) && !/(\.\s?){4,}\s*\d*\s*$/.test(l.text));
  if (opts.split === 'flat') {
    return [{ label: opts.title || 'Document', page: lines[0]?.page || 1, paras: dedupeParas(linesToParas(lines)) }].filter((s) => s.paras.length);
  }
  const sections = [];
  let cur = { label: opts.preambleLabel || opts.title || 'Introduction', page: lines[0]?.page || 1, lines: [], preamble: true };
  for (const l of lines) {
    const h = !l.side ? parseDecimalHeading(l.text) : null;
    if (h) {
      sections.push(cur);
      cur = { label: h.label, page: l.page, lines: [] };
    } else cur.lines.push(l);
  }
  sections.push(cur);
  return sections
    .map((s) => ({ label: s.label, page: s.page, paras: dedupeParas(linesToParas(s.lines)), preamble: !!s.preamble }))
    .filter((s) => s.paras.length && !(s.preamble && s.paras.join(' ').length < 80));
}
