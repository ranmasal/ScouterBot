// Source list handling + turning a source into Chunk[].
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { Fetcher, HttpError } from './net.mjs';
import { ChunkBuilder } from './chunk.mjs';
import { parseHtmlGuide, normKey } from './html.mjs';
import { extractPdfRows, pdfToSections } from './pdf.mjs';
import * as cheerio from 'cheerio';
import { buildRankApi, buildAwardApi, buildMeritBadgePages } from './requirements.mjs';

/** Defensive check for every URL-ish field in sources.json: https only, no '..'/backslash/encoded-slash segments, no local paths. */
export function checkSourceUrl(raw, where) {
  if (typeof raw !== 'string' || !/^https:\/\//i.test(raw)) throw new Error(`${where}: must be an https:// URL (absolute or local file paths are not allowed): ${String(raw).slice(0, 80)}`);
  let u;
  try { u = new URL(raw.replace(/\{n\}/g, '1')); } catch { throw new Error(`${where}: not a valid URL: ${raw.slice(0, 80)}`); }
  if (u.username || u.password) throw new Error(`${where}: credentials in URLs are not allowed`);
  if (/\\|%5c|%2f/i.test(u.pathname)) throw new Error(`${where}: backslash or encoded slash in path is not allowed`);
  // check the RAW text too: URL parsing silently normalizes '..' away
  const rawPath = raw.replace(/^https:\/\/[^/]*/i, '');
  if (/\\|%5c|%2f/i.test(rawPath)) throw new Error(`${where}: backslash or encoded slash in path is not allowed`);
  for (const seg of rawPath.split(/[/?#]/)) {
    let d = seg;
    try { d = decodeURIComponent(seg); } catch { /* keep raw */ }
    if (d === '..' || d === '.' || seg === '..') throw new Error(`${where}: '..' path segments are not allowed`);
  }
}

export async function loadSources(file) {
  const j = JSON.parse(await readFile(file, 'utf8'));
  if (!Array.isArray(j.sources)) throw new Error(`${file}: "sources" must be an array`);
  for (const s of j.sources) {
    if (!s.id || !s.docTitle || !['html', 'pdf', 'rankapi', 'mbpages', 'awardapi'].includes(s.type)) throw new Error(`${file}: every source needs id, docTitle and type html|pdf|rankapi|mbpages (problem near "${s.id ?? '?'}")`);
    if (!/^[A-Za-z0-9_-]{1,32}$/.test(String(s.id))) throw new Error(`${file}: source id "${s.id}" must match [A-Za-z0-9_-]{1,32}`);
    const where = `${file}: source "${s.id}"`;
    if (s.type === 'rankapi' || s.type === 'mbpages' || s.type === 'awardapi') {
      checkSourceUrl(s.api, `${where} api`);
      if (s.type !== 'mbpages') checkSourceUrl(s.citeUrl, `${where} citeUrl`);
      else checkSourceUrl(String(s.pagePattern || '').replace('{slug}', 'x'), `${where} pagePattern`);
      continue;
    }
    if (!s.urls?.length && !s.probe) throw new Error(`${file}: source "${s.id}" needs "urls" or "probe"`);
    for (const e of s.urls || []) checkSourceUrl(typeof e === 'string' ? e : e?.pattern ?? e?.url, `${where} urls`);
    if (s.toc) checkSourceUrl(s.toc, `${where} toc`);
    if (s.probe) checkSourceUrl(s.probe.pattern, `${where} probe.pattern`);
  }
  return j.sources;
}

/** Expand "urls" entries into [{url, title?}] */
export function expandUrls(entries = []) {
  const out = [];
  for (const e of entries) {
    if (typeof e === 'string') out.push({ url: e });
    else if (e.pattern) {
      for (let n = e.from ?? 1; n <= (e.to ?? e.from ?? 1); n++) {
        if (e.skip?.includes(n)) continue;
        out.push({ url: e.pattern.replace('{n}', e.pad ? String(n).padStart(e.pad, '0') : String(n)), title: e.title });
      }
    } else out.push({ url: e.url, title: e.title });
  }
  return out;
}

const lastSegment = (url) => decodeURIComponent(new URL(url).pathname.split('/').filter(Boolean).pop() || 'index');
/** File name used by --from-dir for a URL. */
export function localName(url, type) {
  const seg = lastSegment(url);
  if (type === 'json') return `${seg}${new URL(url).search.replace(/[^A-Za-z0-9]+/g, '_')}`.replace(/_+$/, '') + '.json';
  return /\.[a-z0-9]{2,5}$/i.test(seg) ? seg : seg + (type === 'pdf' ? '.pdf' : '.html');
}

/** Returns an object with get(url,type) -> Buffer|null (null = not found). */
/** Resolve a --from-dir file name defensively: single path segment, must stay inside dir. */
export function safeLocalPath(dir, name) {
  if (!name || name === '.' || name === '..' || /[\\/\0]/.test(name) || path.isAbsolute(name)) throw new Error(`unsafe local file name derived from URL: ${JSON.stringify(name)}`);
  const root = path.resolve(dir);
  const full = path.resolve(root, name);
  if (path.dirname(full) !== root) throw new Error(`unsafe local file name derived from URL: ${JSON.stringify(name)}`);
  return full;
}

export function makeLoader({ fromDir, fetcher, warn = () => {} }) {
  if (fromDir) {
    return {
      mode: 'dir',
      async get(url, type) {
        try {
          return await readFile(safeLocalPath(fromDir, localName(url, type)));
        } catch (e) {
          if (e.code === 'ENOENT') return null;
          throw e;
        }
      },
    };
  }
  return {
    mode: 'net',
    async get(url) {
      try {
        return await fetcher.get(url);
      } catch (e) {
        if (e instanceof HttpError && (e.status === 404 || e.status === 410)) return null;
        throw e;
      }
    },
  };
}

function tocAnchorMap(html, tocUrl) {
  const $ = cheerio.load(html);
  const byPage = new Map(); // page path -> Map(normKey(text) -> anchor)
  $('a[href*="#"]').each((_, a) => {
    let u;
    try {
      u = new URL($(a).attr('href'), tocUrl);
    } catch {
      return;
    }
    if (!u.hash || u.hash.length < 2) return;
    const key = u.pathname.replace(/\/+$/, '');
    if (!byPage.has(key)) byPage.set(key, new Map());
    const m = byPage.get(key);
    const k = normKey($(a).text());
    if (k && !m.has(k)) m.set(k, u.hash.slice(1));
  });
  return byPage;
}

/**
 * Fetch+parse one source into chunks.
 * @returns {{chunks, pages: number, warnings: string[]}}
 */
export async function buildSource(src, { loader, fetchedAt, log = () => {} }) {
  const builder = new ChunkBuilder({ source: src.id, docTitle: src.docTitle, fetchedAt });
  const warnings = [];
  const hints = src.parser || {};
  let pages = 0;

  if (src.type === 'rankapi' || src.type === 'mbpages' || src.type === 'awardapi') {
    const fn = src.type === 'rankapi' ? buildRankApi : src.type === 'awardapi' ? buildAwardApi : buildMeritBadgePages;
    pages = await fn(src, { loader, builder, log, warnings });
  } else if (src.type === 'html') {
    let tocMap = null;
    if (src.toc) {
      const buf = await loader.get(src.toc, 'html');
      if (buf) tocMap = tocAnchorMap(buf.toString('utf8'), src.toc);
      else warnings.push(`TOC page not found (${src.toc}); chunk URLs will have no #anchors unless the page headings have ids.`);
    }
    for (const { url } of expandUrls(src.urls)) {
      log(`  fetching ${url}`);
      const buf = await loader.get(url, 'html');
      if (!buf) {
        if (loader.mode === 'dir') warnings.push(`missing fixture ${localName(url, 'html')}`);
        else throw new Error(`Page not found: ${url}. It may have moved - update sources.json.`);
        continue;
      }
      pages++;
      const anchors = tocMap?.get(new URL(url).pathname.replace(/\/+$/, '')) || null;
      const { title, sections } = parseHtmlGuide(buf.toString('utf8'), { hints, anchors });
      if (!sections.length) warnings.push(`no content found on ${url} (page layout may have changed)`);
      for (const s of sections) {
        builder.add({
          section: s.path.join(' › '),
          url: s.anchor ? `${url}#${s.anchor}` : url,
          paras: s.paras,
        });
      }
      void title;
    }
  } else {
    const targets = [];
    const probe = src.probe;
    if (probe) {
      const max = probe.max ?? 40;
      for (let n = probe.start ?? 1; n <= max; n++) {
        const url = probe.pattern.replace('{n}', String(n));
        log(`  fetching ${url}`);
        const buf = await loader.get(url, 'pdf');
        if (!buf) {
          if (n <= (probe.min ?? 1)) throw new Error(`Expected at least section ${probe.min ?? 1} but got "not found" for ${url}.`);
          log(`  ${url} not found - end of series`);
          break;
        }
        targets.push({ url, buf, n });
      }
    }
    for (const e of expandUrls(src.urls)) {
      log(`  fetching ${e.url}`);
      const buf = await loader.get(e.url, 'pdf');
      if (!buf) {
        if (loader.mode === 'dir') warnings.push(`missing fixture ${localName(e.url, 'pdf')}`);
        else throw new Error(`PDF not found: ${e.url}. It may have moved - update sources.json.`);
        continue;
      }
      targets.push({ url: e.url, buf, title: e.title });
    }
    for (const t of targets) {
      if (t.buf.subarray(0, 5).toString('latin1') !== '%PDF-') throw new Error(`${t.url} did not return a PDF (got something else - possibly a block page).`);
      pages++;
      const rows = await extractPdfRows(t.buf);
      const stem = lastSegment(t.url).replace(/\.pdf$/i, '');
      const sections = pdfToSections(rows, {
        ...hints,
        title: t.title || stem,
        preambleLabel: hints.preambleLabel ? hints.preambleLabel.replace('{n}', String(t.n ?? stem)) : undefined,
      });
      if (!sections.length) warnings.push(`no text found in ${t.url} (scanned/image-only PDF?)`);
      for (const s of sections) builder.add({ section: s.label, url: `${t.url}#page=${s.page}`, paras: s.paras });
    }
  }
  const before = builder.chunks.length;
  const chunks = builder.chunks.filter((c) => !isJunkChunk(c, hints.drop || []));
  if (chunks.length < before) log(`  dropped ${before - chunks.length} junk chunk(s) (${(hints.drop || []).join(', ')})`);
  return { chunks, pages, warnings };
}

/**
 * Junk filters, enabled per source with parser.drop:
 *  - "sectionIndex": a back-of-book index (mostly lists of decimal section numbers), which would otherwise be cited as
 *    whatever section it happened to follow.
 *  - "checkGrid": a check-mark table flattened to text (rows of "√" with no readable row/column meaning).
 */
export function isJunkChunk(c, rules) {
  const words = (c.text.match(/[A-Za-z]{3,}/g) || []).length || 1;
  if (rules.includes('sectionIndex')) {
    const refs = (c.text.match(/\b\d{1,2}\.\d\.\d\.\d{1,2}\b/g) || []).length;
    if (refs >= 15 && refs / words > 0.25) return true;
  }
  if (rules.includes('checkGrid')) {
    const checks = (c.text.match(/√/g) || []).length;
    if (checks >= 20 && checks / words > 0.2) return true;
  }
  return false;
}

export { Fetcher };
