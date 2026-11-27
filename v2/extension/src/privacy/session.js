// A privacy session: holds the alias map IN MEMORY ONLY for one page-read/chat session.
import { discoverPeople, parseName, parseExtraNames, personKey, nameColumnIndexes } from './names.js';
import { redactPII, formsForPerson, compileForms, replaceNames } from './redact.js';
import { fold, isSafeHeader, PERSON_HEADER, ADULT_COLUMN, NOT_A_NAME, isProtected, isCommonWord } from './vocab.js';
import { scanRuns, runToPerson, scanMidSentenceSingles, findNonLatinRuns } from './heuristics.js';

const BIRTH_COL = /birth|dob/i;
const ID_COL = /\b(id|pid|bsa|member\s*#|member\s*number)\b|#/i;

export function aliasLabel(n) {
  let s = '';
  n += 1;
  while (n > 0) { const r = (n - 1) % 26; s = String.fromCharCode(65 + r) + s; n = Math.floor((n - 1) / 26); }
  return s;
}

export function createSession() {
  const people = new Map(); // key -> {kind, first, middles, last, suffix, alias, forced}
  const counters = { Scout: 0, Adult: 0 };
  let compiled = null;

  function addPerson(p) {
    const key = personKey(p);
    if (people.has(key)) {
      const ex = people.get(key);
      if (p.forced) ex.forced = true;
      if (!ex.last && p.last) { ex.last = p.last; compiled = null; }
      if (p.extra && p.extra.length) { ex.extra = [...new Set([...(ex.extra || []), ...p.extra])]; compiled = null; }
      return ex;
    }
    const kind = p.kind === 'Adult' ? 'Adult' : 'Scout';
    const alias = `${kind} ${aliasLabel(counters[kind]++)}`;
    const rec = { kind, first: p.first, middles: p.middles || [], last: p.last || '', suffix: p.suffix || '', alias, forced: !!p.forced, extra: p.extra || [] };
    people.set(key, rec);
    compiled = null;
    return rec;
  }

  function compile() {
    if (compiled) return compiled;
    const all = [];
    const tokenOwners = new Map();
    const own = (t, rec) => { const k = fold(t); if (!tokenOwners.has(k)) tokenOwners.set(k, new Set()); tokenOwners.get(k).add(rec.alias); };
    for (const rec of people.values()) {
      own(rec.first, rec); if (rec.last) { own(rec.last, rec); rec.last.split(/[-‐-—]/).forEach((t) => own(t, rec)); }
      for (const t of rec.extra || []) own(t, rec);
    }
    for (const rec of people.values()) {
      for (const f of formsForPerson(rec, { forced: rec.forced })) {
        // a single-token form shared by several people gets a neutral placeholder instead of a wrong alias
        const shared = f.token && (tokenOwners.get(fold(f.token)) || new Set()).size > 1;
        all.push({ ...f, alias: shared ? '[name]' : rec.alias });
      }
    }
    compiled = compileForms(all);
    return compiled;
  }

  function redactText(text, { inNameCell = false } = {}) {
    let s = redactPII(text);
    if (people.size) s = replaceNames(s, compile(), { inNameCell });
    return s;
  }

  const knownToken = (t) => { const f = fold(t); for (const r of people.values()) if (fold(r.first) === f || (r.last && fold(r.last) === f) || (r.extra || []).some((x) => fold(x) === f)) return true; return false; };
  const addRun = (run, kind) => {
    const p = runToPerson(run, kind);
    if (!p) return;
    if (!p.last && knownToken(p.first)) return; // a lone token of someone we already know needs no new alias
    addPerson(p);
  };
  /** Capitalised-name heuristics over a piece of text. Labelled pass first so 'Parent: Linda Brooks' becomes an Adult. */
  function discoverText(strs, { kind = null, labelAll = false } = {}) {
    const all = [];
    for (const t of strs) if (t) for (const r of scanRuns(t, { labelAll, defaultKind: kind })) all.push(r);
    for (const r of all) if (r.labelled && (r.tokens.length >= 1)) addRun(r, r.kind || kind);
    for (const r of all) if (!r.labelled && r.tokens.length >= 2) addRun(r, r.kind || kind);
  }

  function wholeCellAlias(cell, kind) {
    const c = cell.replace(/\s+/g, ' ').trim();
    if (!c || c.length > 70 || !/\p{L}/u.test(c) || NOT_A_NAME.has(fold(c)) || isProtected(c) || isCommonWord(c)) return;
    if (!findNonLatinRuns(c).length && scanRuns(c, { labelAll: true, defaultKind: kind }).length) return; // the capitalised-name heuristic handles it
    addPerson({ first: c, middles: [], last: '', kind, forced: true });
  }

  /** Conservative discovery: name columns, every non-allowlisted column, title/headings/text/captions. */
  function discover(raw, extraNames) {
    for (const p of parseExtraNames(extraNames)) addPerson(p);
    raw = raw || {};
    const tables = raw.tables || [];
    for (const p of discoverPeople(tables)) addPerson(p);
    for (const t of tables) {
      const headers = (t.headers || []).map(String);
      const nameCols = nameColumnIndexes(t);
      headers.forEach((h, i) => {
        if (BIRTH_COL.test(h) || ID_COL.test(h)) return;
        const isName = nameCols.has(i);
        if (!isName && isSafeHeader(h)) return;
        const kind = ADULT_COLUMN.test(h) ? 'Adult' : 'Scout';
        const person = isName || PERSON_HEADER.test(h);
        for (const r of t.rows || []) {
          const cell = r[i];
          if (cell == null || cell === '') continue;
          if (isName && parseName(String(cell)) && !/\s[-–—]\s/.test(String(cell))) continue; // already handled by discoverPeople
          // name cell parseName could not read: if the heuristic cannot see a capitalised name in it either (uncased scripts, odd formats), alias the WHOLE cell
          if (isName) wholeCellAlias(String(cell), kind);
          // name cells that parseName could not read ('Jane Doe - Den Leader') still go through the heuristic
          discoverText([String(cell)], { kind, labelAll: person });
          // sensitive column: capitalised words mid-sentence ('said Johnny is sick') are names too
          for (const w of scanMidSentenceSingles(String(cell))) addRun({ tokens: [w], labelled: true }, kind);
        }
      });
      if (t.caption) discoverText([String(t.caption)]);
    }
    discoverText([raw.title, ...(raw.headings || []), raw.text]);
    return people.size;
  }

  function redactTable(t) {
    const nameCols = nameColumnIndexes(t);
    const headers = (t.headers || []).map((h) => redactText(h));
    const birth = new Set(), ids = new Set();
    (t.headers || []).forEach((h, i) => { if (BIRTH_COL.test(h)) birth.add(i); else if (ID_COL.test(h)) ids.add(i); });
    const rows = (t.rows || []).map((r) =>
      r.map((c, i) => {
        const cell = String(c == null ? '' : c);
        if (!cell.trim()) return cell;
        if (birth.has(i)) return '[dob]';
        if (ids.has(i) && /\d{4,}/.test(cell)) return '[id]';
        return redactText(cell, { inNameCell: nameCols.has(i) });
      })
    );
    const out = { headers, rows };
    if (t.caption) out.caption = redactText(t.caption);
    return out;
  }

  const reverse = () => {
    const m = new Map();
    for (const r of people.values()) m.set(r.alias, [r.first, r.last].filter(Boolean).join(' '));
    return m;
  };
  function dealias(text) {
    const m = reverse();
    if (!m.size) return String(text == null ? '' : text);
    return String(text == null ? '' : text).replace(/\b(Scout|Adult) ([A-Z]{1,3})\b/g, (all, k, l) => m.get(`${k} ${l}`) || all);
  }

  return {
    discover, discoverText, redactText, redactTable, dealias,
    get size() { return people.size; },
    aliases() { return [...people.values()].map((r) => r.alias); },
    reset() { people.clear(); counters.Scout = 0; counters.Adult = 0; compiled = null; },
  };
}
