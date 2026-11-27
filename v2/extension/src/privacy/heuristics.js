// Capitalised-name heuristics over free text. Conservative: it is better to alias a heading than to leak a youth's name.
import { PROTECTED, COMMON, NOT_NAME_WORDS, NAME_LIKE_COMMON, NAME_PREFIXES, SURNAME_LIKE, SURNAME_PARTICLES, NAME_SUFFIXES, LABEL_KIND, KNOWN_ACRONYMS, SCOUT_LOWER, fold } from './vocab.js';
import { COMMON_LOWER } from './wordlist.js';

const WORD = /[\p{L}\p{M}]+(?:['’\-][\p{L}\p{M}]+)*/gu;
const isCap = (w) => w[0] !== w[0].toLowerCase();
const allCaps = (w) => w.length >= 2 && w === w.toUpperCase() && w !== w.toLowerCase();
const stripPoss = (w) => w.replace(/['’]s$/i, '');

function isBreaker(w) {
  const parts = fold(w).split(/-/).filter(Boolean);
  const hit = (f) => !NAME_LIKE_COMMON.has(f) && (PROTECTED.has(f) || COMMON.has(f) || NOT_NAME_WORDS.has(f));
  const whole = fold(w);
  if (hit(whole)) return true;
  return parts.length > 1 && parts.every(hit);
}
/** A word that can be part of a person's name in running text. ALL-CAPS words count unless they are known acronyms / vocabulary. */
export function isNameToken(w, { initialOk = false } = {}) {
  if (!w || !isCap(w)) return false;
  if (w.length === 1) return initialOk;
  if (allCaps(w) && KNOWN_ACRONYMS.has(w.replace(/['’]s$/i, ''))) return false;
  return !isBreaker(w);
}

// ---- lowercase / unusual-spelling candidates ----
const LOWER_OK = new Set(COMMON_LOWER.split(/\s+/).filter(Boolean));
for (const s of [COMMON, PROTECTED, NOT_NAME_WORDS, SCOUT_LOWER, NAME_PREFIXES, NAME_SUFFIXES, SURNAME_PARTICLES]) for (const x of s) LOWER_OK.add(x);
const SUFFIXES = [['s', ''], ['es', ''], ['ies', 'y'], ['ed', ''], ['ed', 'e'], ['d', ''], ['ing', ''], ['ing', 'e'], ['ly', ''], ['er', ''], ['ers', ''], ['est', ''], ['ment', ''], ['ness', ''], ['ful', ''], ['able', ''], ['al', '']];
const CONTRACTION = /(?:n['’]t|['’](?:s|re|ve|ll|d|m))$/i;
/** Is this lowercase word an ordinary English / Scouting word (so NOT worth flagging)? */
export function isKnownLower(w) {
  let f = fold(w).replace(CONTRACTION, '');
  if (!f || f.length < 3) return true;
  if (f.includes('-')) return f.split(/-/).every((p) => !p || isKnownLower(p));
  if (LOWER_OK.has(f)) return true;
  for (const [suf, add] of SUFFIXES) if (f.length > suf.length + 2 && f.endsWith(suf) && LOWER_OK.has(f.slice(0, -suf.length) + add)) return true;
  return false;
}
const LATIN_LOWER = /^[\p{Ll}\p{M}'’\-]+$/u;
/**
 * Lowercase words that are not in the bundled vocabulary (possible names typed without capitals).
 * Adjacent unknown words ('tyler brooks') and a 'smith, john' pair are returned as ONE candidate.
 */
export function findLowercaseCandidates(text) {
  const s = String(text == null ? '' : text);
  const words = [...s.matchAll(WORD)].map((m) => ({ w: stripPoss(m[0]), i: m.index, e: m.index + m[0].length }));
  const runs = [];
  let cur = null, prevIdx = -2;
  words.forEach((x, k) => {
    // only cased Latin-script (or other cased) lowercase words; ALL-CAPS/Capitalised words are handled elsewhere
    const unknown = x.w.length >= 3 && LATIN_LOWER.test(x.w) && x.w !== x.w.toUpperCase() && !isKnownLower(x.w);
    if (!unknown) { cur = null; return; }
    const gap = cur ? s.slice(cur.end, x.i) : '';
    if (cur && prevIdx === k - 1 && /^[ \t]+$/.test(gap)) { cur.tokens.push(x.w); cur.end = x.e; }
    else if (cur && prevIdx === k - 1 && /^,[ \t]+$/.test(gap) && cur.tokens.length === 1) { cur.tokens.push(x.w); cur.end = x.e; cur.comma = true; cur.sep = gap; cur.split = cur.start + cur.tokens[0].length; }
    else { cur = { tokens: [x.w], start: x.i, end: x.e }; runs.push(cur); }
    prevIdx = k;
  });
  return runs.map((r) => s.slice(r.start, r.end));
}

const NONLATIN = '\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}\\p{Script=Hangul}\\p{Script=Thai}\\p{Script=Arabic}\\p{Script=Hebrew}\\p{Script=Devanagari}';
const NONLATIN_RUN = new RegExp(`[${NONLATIN}](?:[${NONLATIN}]|\\p{M})*`, 'gu');
/** Runs of uncased scripts (CJK, Hangul, Thai, Arabic, Hebrew, Devanagari): capitalisation cannot be used, so they are all candidates. */
export function findNonLatinRuns(text) {
  return [...String(text == null ? '' : text).matchAll(NONLATIN_RUN)].map((m) => m[0]);
}

/**
 * Scan text for name-like runs.
 * @returns {{tokens:string[], labelled:boolean, kind:'Scout'|'Adult'|null, last:boolean}[]}
 *   labelled: introduced by Name:/Parent:/Welcome,/Mr./... so a single token counts as a name.
 */
export function scanRuns(text, { labelAll = false, defaultKind = null } = {}) {
  const s = String(text == null ? '' : text);
  const words = [...s.matchAll(WORD)].map((m) => ({ w: m[0], i: m.index, e: m.index + m[0].length }));
  const runs = [];
  let cur = null, pendingLabel = null, prev = null;
  const flush = () => { if (cur && cur.tokens.length) runs.push(cur); cur = null; };
  for (let k = 0; k < words.length; k++) {
    const { w: raw, i } = words[k];
    const w = stripPoss(raw);
    const gap = prev ? s.slice(prev.e, i) : '';
    const spaced = /^[ \t]+$/.test(gap) || (prev && prev.w.length === 1 && /^\.[ \t]+$/.test(gap));
    const lw = fold(w);
    const lab = LABEL_KIND.get(lw);
    const labelOk = lab && (isCap(w) || /^[ \t]*[:,\-–—][ \t]*$/.test(s.slice(words[k].e, words[k + 1] ? words[k + 1].i : s.length)));
    const gapIsLabelJoin = prev && /^[ \t]*[:,\-–—]?[ \t]*$/.test(gap);
    if (labelOk && (isBreaker(w) || !isCap(w) || NAME_PREFIXES.has(lw) || lab)) {
      // 'by' only introduces a person after approved/signed/...
      if (lw !== 'by' || (prev && /^(approved|signed|submitted|reviewed|reported|added|led|completed|verified)$/.test(fold(prev.w)))) {
        flush(); pendingLabel = { kind: lab }; prev = words[k]; continue;
      }
    }
    if (lw === 'by' && !pendingLabel) { flush(); prev = words[k]; continue; }
    const particle = SURNAME_PARTICLES.has(lw) && !isCap(w) && cur && cur.tokens.length && spaced;
    const nextIsTok = words[k + 1] && isNameToken(stripPoss(words[k + 1].w)) && /^[ \t]+$/.test(s.slice(words[k].e, words[k + 1].i));
    if (particle && nextIsTok) { cur.pendingParticle = (cur.pendingParticle || []).concat(w); prev = words[k]; continue; }
    const initial = isNameToken(w, { initialOk: true }) && w.length === 1 && words[k + 1] && /^\.[ \t]+/.test(s.slice(words[k].e, words[k].e + 2 + 1)) ;
    const surnameLike = cur && spaced && SURNAME_LIKE.has(lw) && isCap(w) && !allCaps(w);
    if (isNameToken(w) || surnameLike || (initial && cur)) {
      if (cur && spaced) { if (cur.pendingParticle) { cur.tokens.push(...cur.pendingParticle); cur.pendingParticle = null; } cur.tokens.push(w); cur.end = words[k].e; }
      else { flush(); const lbl = pendingLabel && gapIsLabelJoin !== false ? pendingLabel : null; cur = { tokens: [w], labelled: !!lbl || labelAll, kind: (lbl && lbl.kind) || defaultKind, start: i, end: words[k].e }; }
      pendingLabel = null;
    } else {
      flush(); pendingLabel = null;
    }
    prev = words[k];
    if (NAME_SUFFIXES.has(lw) && cur) { /* suffix word (Jr, III) is attached by the forms; not a token */ }
  }
  flush();
  // 'Last, First' : two single-token runs joined by ", "
  const out = [];
  for (let r = 0; r < runs.length; r++) {
    const a = runs[r], b = runs[r + 1];
    if (a && b && a.tokens.length === 1 && b.tokens.length === 1) {
      const between = s.slice(a.end, b.start);
      if (/^,[ \t]+$/.test(between) && !b.labelled) { out.push({ tokens: [b.tokens[0], a.tokens[0]], labelled: true, kind: a.kind || b.kind, lastFirst: true }); r++; continue; }
    }
    out.push(a);
  }
  return out;
}

/** Turn a run into a person record (or null when too long to be a name). */
export function runToPerson(run, kind) {
  const t = run.tokens.map((x) => x.replace(/^[.,]+|[.,]+$/g, ''));
  if (t.length === 0 || t.length > 4) return null;
  const k = kind || run.kind || 'Scout';
  if (t.length === 1) return { first: t[0], middles: [], last: '', suffix: '', kind: k, extra: [] };
  return { first: t[0], middles: t.slice(1, -1), last: t[t.length - 1], suffix: '', kind: k, extra: t.length >= 3 ? t : [] };
}

/**
 * Candidate names still present in (already redacted) text: runs of 2+ name tokens, labelled singles,
 * and any other capitalised word that is not in the vocabulary.
 */
export function findCandidates(text, { lowercase = false } = {}) {
  const s = String(text == null ? '' : text);
  const out = new Set();
  for (const r of findNonLatinRuns(s)) out.add(r);
  if (lowercase) for (const r of findLowercaseCandidates(s)) out.add(r);
  const covered = new Set();
  for (const r of scanRuns(s)) {
    if (r.tokens.length >= 2 || r.labelled) out.add(r.tokens.join(' '));
    if (r.tokens.length >= 2 || r.labelled) r.tokens.forEach((t) => covered.add(t));
  }
  for (const m of s.matchAll(WORD)) {
    const w = stripPoss(m[0]);
    if (covered.has(w)) continue;
    if (isNameToken(w) && w.length >= 2) out.add(w);
  }
  return [...out];
}

/** Capitalised unknown single words that are NOT at the start of a sentence/cell (used for sensitive table cells). */
export function scanMidSentenceSingles(text) {
  const s = String(text == null ? '' : text);
  const out = [];
  for (const m of s.matchAll(WORD)) {
    const w = stripPoss(m[0]);
    if (!isNameToken(w) || w.length < 2) continue;
    const before = s.slice(0, m.index).trimEnd();
    if (!before || /[.!?:;\n]$/.test(before)) continue; // sentence/cell start: ambiguous, left to the residual review
    out.push(w);
  }
  return out;
}
