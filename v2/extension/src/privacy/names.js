// Name discovery from tables + parsing of name cells. Pure functions.
import { NAME_PREFIXES, NAME_SUFFIXES, SURNAME_PARTICLES, NOT_A_NAME, fold } from './vocab.js';

export const NAME_HEADER = /name|scout|member|participant|youth|adult|leader/i;
const EXCLUDE_HEADER =
  /\b(rank|badge|award|position|status|count|date|total|number|age|e-?mail|phone|role|requirement|event|activity|category|type|id|since|joined|expir\w*|years?|time|school|grade|city|state|zip)\b|#|(patrol|unit|troop|den|pack|crew|ship|event|file|report|class|badge|award|rank)\s+name/i;
const ADULT_HEADER = /adult|leader|parent|guardian|volunteer|scouter|committee|scoutmaster|cubmaster/i;
const FIRST_HEADER = /\bfirst\b|given|forename/i;
const LAST_HEADER = /\blast\b|surname|family/i;

export function isNameHeader(h) {
  const s = String(h || '');
  if (!NAME_HEADER.test(s)) return false;
  // "Patrol Leader" is a person; "Scout Rank" is not.
  return !EXCLUDE_HEADER.test(s) || /\bleader\b/i.test(s) && !/\b(rank|date|position|id|age|status)\b/i.test(s);
}
export const kindForHeader = (h) => (ADULT_HEADER.test(String(h || '')) ? 'Adult' : 'Scout');

const TOKEN = /^[\p{L}][\p{L}'’.\-]*$/u;
const stripDots = (t) => t.replace(/^[.,]+|[.,]+$/g, '');

function stripSuffix(s) {
  let suffix = '';
  for (;;) {
    const m = s.match(/(?:,\s*|\s+)([A-Za-z]{1,3})\.?$/);
    if (m && NAME_SUFFIXES.has(m[1].toLowerCase()) && s.length > m[0].length + 1) { suffix = m[1]; s = s.slice(0, m.index).trim(); } else break;
  }
  return { s, suffix };
}

/** Parse a name cell into {first, middles[], last, suffix}; null if it does not look like a person's name. */
export function parseName(cell) {
  let s = String(cell == null ? '' : cell).normalize('NFC').replace(/\([^)]*\)|\[[^\]]*\]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!s || s.length > 70 || /[0-9@\/\\:;_=<>{}|*#]/.test(s)) return null;
  const sf = stripSuffix(s);
  s = sf.s;
  let first = '', last = '', middles = [];
  if (s.includes(',')) {
    const parts = s.split(',').map((p) => p.trim()).filter(Boolean);
    if (parts.length < 2) return parseTokens(s.replace(/,/g, ' '), sf.suffix);
    last = parts[0];
    const rest = parts[1].split(/\s+/).map(stripDots).filter(Boolean);
    while (rest.length && NAME_PREFIXES.has(rest[0].toLowerCase())) rest.shift();
    first = rest[0] || '';
    middles = rest.slice(1);
    const lt = last.split(/\s+/).map(stripDots).filter(Boolean);
    if (!lt.length || lt.length > 4 || !lt.every((t) => TOKEN.test(t))) return null;
    last = lt.join(' ');
    if (!first || !TOKEN.test(first) || !middles.every((t) => TOKEN.test(t))) return null;
  } else {
    return parseTokens(s, sf.suffix);
  }
  return finish({ first, middles, last, suffix: sf.suffix });
}

function parseTokens(s, suffix) {
  let toks = s.split(/\s+/).map(stripDots).filter(Boolean);
  while (toks.length > 1 && NAME_PREFIXES.has(toks[0].toLowerCase())) toks.shift();
  if (!toks.length || toks.length > 5 || !toks.every((t) => TOKEN.test(t))) return null;
  if (toks.length === 1) return finish({ first: toks[0], middles: [], last: '', suffix });
  let li = toks.length - 1;
  while (li > 1 && SURNAME_PARTICLES.has(fold(toks[li - 1]))) li--;
  return finish({ first: toks[0], middles: toks.slice(1, li), last: toks.slice(li).join(' '), suffix });
}

function finish(p) {
  if (NOT_A_NAME.has(fold(p.first)) && !p.last) return null;
  if (!p.last && NOT_A_NAME.has(fold(p.first))) return null;
  if (p.first.length === 1 && !p.last) return null;
  return p;
}

const personKey = (p) => `${fold(p.first)}|${fold(p.last)}`;
export { personKey };

/**
 * Discover people from tables. Returns [{kind, first, middles, last, suffix, fromColumn}].
 * Handles single name columns and split First/Last columns.
 */
export function discoverPeople(tables) {
  const found = [];
  for (const t of tables || []) {
    const headers = (t.headers || []).map(String);
    const rows = t.rows || [];
    const firstCols = [], lastCols = [], nameCols = [];
    headers.forEach((h, i) => {
      if (!isNameHeader(h) && !(FIRST_HEADER.test(h) && /name/i.test(h)) && !(LAST_HEADER.test(h) && /name|sur/i.test(h))) return;
      if (EXCLUDE_HEADER.test(h) && !/\bleader\b/i.test(h) && !/^(first|last)\s*name$/i.test(h.trim())) return;
      if (FIRST_HEADER.test(h) && /name/i.test(h)) firstCols.push(i);
      else if (LAST_HEADER.test(h) && /name|sur/i.test(h)) lastCols.push(i);
      else nameCols.push(i);
    });
    for (const r of rows) {
      for (const i of nameCols) {
        const p = parseName(r[i]);
        if (p) found.push({ ...p, kind: kindForHeader(headers[i]) });
      }
      if (firstCols.length && lastCols.length) {
        const f = String(r[firstCols[0]] || '').trim(), l = String(r[lastCols[0]] || '').trim();
        const kind = kindForHeader(headers[firstCols[0]] + ' ' + (t.caption || ''));
        const pf = parseName(f), pl = parseName(l);
        if (pf && pl) found.push({ first: pf.first, middles: pf.middles, last: pl.first + (pl.last ? ' ' + pl.last : ''), suffix: '', kind });
        else if (pf) found.push({ ...pf, kind });
        else if (pl) found.push({ ...pl, kind });
      } else {
        for (const i of [...firstCols, ...lastCols]) {
          const p = parseName(r[i]);
          if (p) found.push({ ...p, kind: kindForHeader(headers[i]) });
        }
      }
    }
  }
  return found;
}

/** Column indexes that hold names in a table (used to unlock single-token protected-word replacement). */
export function nameColumnIndexes(table) {
  const out = new Set();
  (table.headers || []).forEach((h, i) => {
    if (isNameHeader(h) || (FIRST_HEADER.test(h) && /name/i.test(h)) || (LAST_HEADER.test(h) && /name|sur/i.test(h))) out.add(i);
  });
  return out;
}

/** Parse the user's "extra names" setting: one per line; optional "Adult:" / "Scout:" prefix. */
export function parseExtraNames(list) {
  const lines = Array.isArray(list) ? list : String(list || '').split(/\r?\n/);
  const out = [];
  for (let line of lines) {
    line = String(line).trim();
    if (!line) continue;
    let kind = 'Scout';
    const m = line.match(/^(adult|scout)\s*:\s*(.+)$/i);
    if (m) { kind = m[1][0].toUpperCase() + m[1].slice(1).toLowerCase(); line = m[2]; }
    const p = parseName(line) || (/^[\p{L}][\p{L}'’\- ]{1,40}$/u.test(line) ? { first: line, middles: [], last: '', suffix: '' } : null);
    if (p) out.push({ ...p, kind, forced: true });
  }
  return out;
}
