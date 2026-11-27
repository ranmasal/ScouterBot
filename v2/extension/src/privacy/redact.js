// Pattern-based PII redaction + name matching. Pure functions.
import { isCommonWord, isProtected, fold, NAME_LIKE_COMMON, nicknamesOf } from './vocab.js';

const EMAIL = /[\p{L}\p{N}._%+'-]+@[\p{L}\p{N}.-]+\.[\p{L}]{2,}/gu;
const LABELED_ID = /\b(?:BSA|member|person|PID|scout|youth|adult|customer)\s*(?:ID|#|no\.?|number)\s*[:#]?\s*\d{4,}\b|\bPID\s*[:#]?\s*\d{4,}\b/gi;
const DOB_LABEL = /\b(?:DOB|D\.O\.B\.?|date of birth|birth\s*date|birthday|born(?:\s+on)?)\b\s*[:\-]?\s*(?:\d{1,2}[\/.\-]\d{1,2}[\/.\-]\d{2,4}|\d{4}-\d{1,2}-\d{1,2}|[A-Za-z]{3,9}\.?\s+\d{1,2},?\s+\d{4}|\d{1,2}\s+[A-Za-z]{3,9}\.?,?\s+\d{4})/gi;
const PHONE = /(?<![\d])(?:\+?1[\s.\-]?)?(?:\(\d{3}\)|\d{3})[\s.\-]?\d{3}[\s.\-]?\d{4}(?![\d])/g;
const STREET_WORDS = 'Street|St|Avenue|Ave|Road|Rd|Drive|Dr|Lane|Ln|Boulevard|Blvd|Court|Ct|Way|Place|Pl|Circle|Cir|Trail|Trl|Parkway|Pkwy|Highway|Hwy|Terrace|Ter|Loop|Square|Sq';
const ADDRESS = new RegExp(
  `(?<![\\p{L}\\p{N}])\\d{1,6}\\s+(?:[NSEW]\\.?\\s+|North\\s+|South\\s+|East\\s+|West\\s+)?(?:[\\p{L}0-9.'’-]+\\s+){0,4}?(?:${STREET_WORDS})\\b\\.?(?:,?\\s*(?:Apt|Unit|Suite|Ste|#)\\.?\\s*[\\w-]+)?(?:,\\s*[\\p{L}][\\p{L} .'’-]*,\\s*[A-Z]{2}\\.?\\s+\\d{5}(?:-\\d{4})?)?`,
  'giu'
);
const BARE_ID = /(?<![\d.])\d{7,12}(?![\d])/g;

/** Redact emails, ids, DOBs, phones, street addresses. Returns the redacted string. */
export function redactPII(text) {
  let s = String(text == null ? '' : text);
  s = s.replace(EMAIL, '[email]');
  s = s.replace(LABELED_ID, '[id]');
  s = s.replace(DOB_LABEL, '[dob]');
  s = s.replace(PHONE, '[phone]');
  s = s.replace(ADDRESS, '[address]');
  s = s.replace(BARE_ID, '[id]');
  return s;
}

// ---- name matching ----
// Matching is done on NFD-normalised text, so every precomposed accented letter (including Vietnamese, U+1EA0-1EF9) is
// already 'base letter + combining marks'. Only letters that do NOT decompose need an explicit equivalence set.
const ACCENTS = { a: 'aæ', e: 'eæ', i: 'iı', o: 'oøœ', d: 'dđð', l: 'lłŀ', h: 'hħ', t: 'tŧþ', g: 'g', b: 'b' };
const NO_DECOMPOSE = { đ: 'd', ð: 'd', ł: 'l', ŀ: 'l', ø: 'o', ħ: 'h', ŧ: 't', ı: 'i', æ: 'a', œ: 'o', þ: 't' };
const APOS = `['’‘\`´ʼ]`;
const DASH = '[-\\u2010\\u2011\\u2012\\u2013\\u2014]';

function letterPattern(ch) {
  let f = fold(ch);
  if (/\p{L}/u.test(ch)) {
    f = NO_DECOMPOSE[f] || f;
    const set = ACCENTS[f] ? ACCENTS[f] : f;
    return `[${set}]\\p{M}*`;
  }
  if (ch === "'" || ch === '’') return APOS;
  if (ch === '-') return DASH;
  if (/\s/.test(ch)) return '\\s+';
  return ch.replace(/[.*+?^${}()|[\]\\\/]/g, '\\$&');
}
export function wordPattern(word) {
  return [...fold(word)].map(letterPattern).join('');
}
const SUFFIX_OPT = `(?:,?\\s+(?:Jr|Sr|II|III|IV)\\b\\.?)?`;
const BEFORE = '(?<![\\p{L}\\p{N}_])';
const AFTER = '(?![\\p{L}\\p{N}_])';
const INITIAL_OPT = (mid) => `(?:\\s+(?:\\p{L}\\.?${mid.length ? '|' + mid.map(wordPattern).join('|') : ''}))?`;

/** Forms for one person: [{src, nameCellOnly, capOnly, weight, token}] */
export function formsForPerson(p, { forced = false } = {}) {
  const forms = [];
  const F = p.first, L = p.last, mids = p.middles || [];
  const add = (src, nameCellOnly = false, weight = src.length, token = null, capOnly = false) => forms.push({ src, nameCellOnly, weight, token, capOnly });
  const wF = wordPattern(F);
  if (L) {
    const wL = wordPattern(L);
    add(`${wF}${INITIAL_OPT(mids)}\\s+${wL}${SUFFIX_OPT}`, false, 200 + F.length + L.length);
    add(`${wL}\\s*,\\s*${wF}${INITIAL_OPT(mids)}${SUFFIX_OPT}`, false, 210 + F.length + L.length);
    add(`${wordPattern(F[0])}\\.?\\s+${wL}`, false, 100 + L.length);
    add(`${wF}\\s+${wordPattern(L[0])}\\.`, false, 100 + F.length);
    add(`${wL}\\s*,\\s*${wordPattern(F[0])}\\.?`, false, 100 + L.length);
  }
  const singles = new Set();
  const consider = (tok) => { if (tok) singles.add(tok); };
  const splitDash = (x) => { consider(x); if (/[-\u2010-\u2014]/.test(x)) x.split(/[-\u2010-\u2014]/).forEach(consider); };
  splitDash(F);
  if (L) splitDash(L);
  for (const t of p.extra || []) splitDash(t);
  for (const t of singles) {
    if (t.length < 2) continue;
    // 2-letter tokens (Li, Wu, Jo) and ordinary-word first names (Will, Mark, Grace) are replaced only when CAPITALISED.
    const capOnly = t.length === 2 || (t === F && (isCommonWord(t) || NAME_LIKE_COMMON.has(fold(t))));
    if (forced) { add(wordPattern(t), false, t.length, t, capOnly); continue; }
    if (isProtected(t)) { add(wordPattern(t), true, t.length, t, false); continue; }
    if (isCommonWord(t) && !(t === F && capOnly) && t.length > 2) continue;
    add(wordPattern(t), false, t.length, t, capOnly);
  }
  // nicknames / short forms of the first name (capitalised tokens only)
  if (F.length >= 3 && !isProtected(F)) {
    add(`${wordPattern(F)}(?:y|ie|ey|ny|nie)`, false, F.length, null, true);
    for (const n of nicknamesOf(F)) if (n.length >= 3) add(wordPattern(n), false, n.length, null, true);
  }
  return forms;
}

export function compileForms(forms) {
  return forms
    .sort((a, b) => b.weight - a.weight)
    .map((f) => ({ re: new RegExp(`${BEFORE}(?:${f.src})${AFTER}`, 'giu'), alias: f.alias, nameCellOnly: f.nameCellOnly, capOnly: !!f.capOnly }));
}

const SENT_OPEN = '\uE000', SENT_CLOSE = '\uE001';

/** Replace every known name form (longest first) with its alias. inNameCell unlocks protected single tokens. */
export function replaceNames(text, compiled, { inNameCell = false } = {}) {
  let s = String(text == null ? '' : text);
  if (!s) return s;
  s = s.normalize('NFD'); // patterns are written for decomposed text: [base]\p{M}*
  const aliases = [];
  for (const c of compiled) {
    if (c.nameCellOnly && !inNameCell) continue;
    c.re.lastIndex = 0;
    s = s.replace(c.re, (m) => { if (c.capOnly && m[0] === m[0].toLowerCase() && m[0] !== m[0].toUpperCase()) return m; /* uncased scripts (CJK...) have no capital to test */ aliases.push(c.alias); return `${SENT_OPEN}${aliases.length - 1}${SENT_CLOSE}`; });
  }
  return s.replace(new RegExp(`${SENT_OPEN}(\\d+)${SENT_CLOSE}`, 'g'), (_, i) => aliases[Number(i)]).normalize('NFC');
}
