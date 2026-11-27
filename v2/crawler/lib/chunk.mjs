// Chunking per DESIGN.md D7 and ids/hashes per API.md.
import { createHash } from 'node:crypto';

export const TARGET = 1500; // target max chars per chunk (including breadcrumb line)
export const HARD_MAX = 1800; // API.md hard limit
export const OVERLAP = 150; // only used when ONE section must be split

export const sha256hex = (s) => createHash('sha256').update(s, 'utf8').digest('hex');

/** API.md: sha256(source + "|" + section + "|" + index) first 32 hex */
export const chunkId = (source, section, index) => sha256hex(`${source}|${section}|${index}`).slice(0, 32);

const MAX_HEADER = 300;

function splitWords(str, limit) {
  const out = [];
  let cur = '';
  for (const w of str.split(/\s+/)) {
    if (!w) continue;
    if (w.length > limit) {
      if (cur) out.push(cur), (cur = '');
      for (let i = 0; i < w.length; i += limit) out.push(w.slice(i, i + limit));
      continue;
    }
    if (cur && cur.length + 1 + w.length > limit) out.push(cur), (cur = w);
    else cur = cur ? cur + ' ' + w : w;
  }
  if (cur) out.push(cur);
  return out;
}

function splitParagraph(p, limit) {
  if (p.length <= limit) return [p];
  const sentences = p.split(/(?<=[.!?])\s+/);
  const out = [];
  let cur = '';
  for (const s of sentences) {
    if (s.length > limit) {
      if (cur) out.push(cur), (cur = '');
      out.push(...splitWords(s, limit));
      continue;
    }
    if (cur && cur.length + 1 + s.length > limit) out.push(cur), (cur = s);
    else cur = cur ? cur + ' ' + s : s;
  }
  if (cur) out.push(cur);
  return out;
}

/** Split paragraphs into body strings each <= budget. Overlap only when more than one piece results. */
export function splitBody(paras, budget, overlap = OVERLAP) {
  const whole = paras.join('\n');
  if (whole.length <= budget) return whole ? [whole] : [];
  const limit = budget - overlap - 1;
  const units = paras.flatMap((p) => splitParagraph(p, limit));
  const pieces = [];
  let cur = '';
  for (const u of units) {
    if (cur && cur.length + 1 + u.length > limit) pieces.push(cur), (cur = u);
    else cur = cur ? cur + '\n' + u : u;
  }
  if (cur) pieces.push(cur);
  return pieces.map((piece, i) => {
    if (i === 0) return piece;
    const prev = pieces[i - 1];
    let tail = prev.slice(-overlap);
    if (prev.length > overlap && !/\s/.test(prev[prev.length - overlap - 1] ?? ' ')) {
      const sp = tail.search(/\s/);
      tail = sp >= 0 ? tail.slice(sp + 1) : '';
    }
    tail = tail.trim();
    return tail ? tail + '\n' + piece : piece;
  });
}

export class ChunkBuilder {
  constructor({ source, docTitle, fetchedAt }) {
    this.source = source;
    this.docTitle = docTitle;
    this.fetchedAt = fetchedAt;
    this.counters = new Map(); // section -> next index (keeps ids unique if a breadcrumb repeats)
    this.seenText = new Set();
    this.chunks = [];
  }

  /** paras: string[] body paragraphs of ONE section (never spans a heading). */
  add({ section, url, paras }) {
    const clean = paras.map((p) => p.trim()).filter(Boolean);
    if (!clean.length) return;
    let header = `${this.docTitle} › ${section}`;
    if (header.length > MAX_HEADER) header = header.slice(0, MAX_HEADER - 1) + '…';
    const budget = TARGET - header.length - 1;
    for (const body of splitBody(clean, budget)) {
      const index = this.counters.get(section) ?? 0;
      this.counters.set(section, index + 1);
      let text = `${header}\n${body}`;
      if (text.length > HARD_MAX) text = text.slice(0, HARD_MAX);
      const contentHash = sha256hex(text);
      if (this.seenText.has(contentHash)) continue; // dedupe identical chunks
      this.seenText.add(contentHash);
      this.chunks.push({
        id: chunkId(this.source, section, index),
        source: this.source,
        docTitle: this.docTitle,
        section,
        url,
        text,
        contentHash,
        fetchedAt: this.fetchedAt,
      });
    }
  }
}
