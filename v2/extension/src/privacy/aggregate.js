// Local aggregation helpers: counting is done in code, never by the model.
import { isNameHeader } from './names.js';
import { fold, isSafeHeader } from './vocab.js';

const SENSITIVE_COL = /birth|dob|e-?mail|phone|address|\bid\b|pid|bsa|#/i;
const norm = (s) => fold(String(s == null ? '' : s)).replace(/\s+/g, ' ').trim();

/** Resolve a column spec (index | exact header | substring | RegExp) to an index, or -1. */
export function colIndex(table, spec) {
  const h = table.headers || [];
  if (typeof spec === 'number') return spec >= 0 && spec < h.length ? spec : -1;
  if (spec instanceof RegExp) return h.findIndex((x) => spec.test(x));
  const q = norm(spec);
  let i = h.findIndex((x) => norm(x) === q);
  if (i < 0) i = h.findIndex((x) => norm(x).includes(q));
  return i;
}

export const countRows = (table) => (table.rows || []).length;

/** {value: count} for one column, values trimmed; blanks counted under "(blank)". */
export function countBy(table, col) {
  const i = colIndex(table, col);
  const out = {};
  if (i < 0) return out;
  for (const r of table.rows || []) {
    const v = String(r[i] == null ? '' : r[i]).trim() || '(blank)';
    out[v] = (out[v] || 0) + 1;
  }
  return out;
}

/** Number of rows with any cell (or the given column) containing the text (case/accent-insensitive). */
export function countContaining(table, needle, { column } = {}) {
  const n = norm(needle);
  if (!n) return 0;
  const i = column === undefined ? -1 : colIndex(table, column);
  if (column !== undefined && i < 0) return 0;
  return (table.rows || []).filter((r) => (i >= 0 ? [r[i]] : r).some((c) => norm(c).includes(n))).length;
}

/** Number of rows where the column equals the value (case/accent/space-insensitive). */
export function countWhere(table, col, value) {
  const i = colIndex(table, col);
  if (i < 0) return 0;
  const v = norm(value);
  return (table.rows || []).filter((r) => norm(r[i]) === v).length;
}

const factKey = (ti, table, header, value) => `table${ti + 1}${table.caption ? ' (' + table.caption + ')' : ''}: ${header} = ${value}`;

function usableColumns(table) {
  const rows = table.rows || [];
  const cols = [];
  (table.headers || []).forEach((h, i) => {
    // conservative: only clearly non-personal (allowlisted) columns may feed facts
    if (!String(h).trim() || isNameHeader(h) || SENSITIVE_COL.test(h) || !isSafeHeader(h)) return;
    cols.push(i);
  });
  return { cols, rows };
}

/** Generic facts: row counts and value distributions of low-cardinality, non-sensitive columns. */
export function buildFacts(tables, { maxFacts = 60 } = {}) {
  const facts = {};
  const add = (k, v) => { if (Object.keys(facts).length < maxFacts) facts[k] = v; };
  (tables || []).forEach((t, ti) => {
    add(`table${ti + 1}${t.caption ? ' (' + t.caption + ')' : ''}: total rows`, countRows(t));
    const { cols, rows } = usableColumns(t);
    for (const i of cols) {
      const dist = countBy(t, i);
      const keys = Object.keys(dist);
      if (keys.length > 15 || (keys.length >= rows.length && rows.length > 2)) continue;
      for (const v of keys) add(factKey(ti, t, t.headers[i], v), dist[v]);
    }
  });
  return facts;
}

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
function mentions(question, term) {
  const q = ` ${norm(question).replace(/[^\p{L}\p{N}]+/gu, ' ')} `;
  const t = norm(term).replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  return t.length >= 2 && q.includes(` ${t} `);
}

/** Facts tailored to a question like "how many Scouts are Star?" / "how many contain 'canoe'". */
export function factsForQuestion(question, tables) {
  const facts = {};
  const q = String(question || '');
  (tables || []).forEach((t, ti) => {
    const { cols } = usableColumns(t);
    for (const i of cols) {
      const h = String(t.headers[i]);
      const dist = countBy(t, i);
      const keys = Object.keys(dist);
      // whole distribution when the column itself is named in the question
      const hs = norm(h).replace(/s$/, '');
      if (hs.length >= 3 && norm(q).includes(hs) && keys.length <= 25) for (const v of keys) facts[factKey(ti, t, h, v)] = dist[v];
      if (keys.length > 200) continue;
      for (const v of keys) if (v !== '(blank)' && v.length <= 40 && mentions(q, v)) facts[factKey(ti, t, h, v)] = dist[v];
    }
    const quoted = [...q.matchAll(/"([^"]{2,40})"|“([^”]{2,40})”/g)].map((m) => m[1] || m[2]);
    for (const term of quoted) facts[`table${ti + 1}: rows containing "${term}"`] = countContaining(t, term);
  });
  return facts;
}
void escapeRe;
