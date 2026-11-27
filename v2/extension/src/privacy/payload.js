// Builds the anonymized chat payload for "This page" mode. Nothing leaves the browser unless this ran.
import { createSession } from './session.js';
import { buildFacts, factsForQuestion } from './aggregate.js';

export const PAGE_LIMITS = { text: 12000, tables: 5, rows: 60, cols: 20, cell: 200 };

/** origin + path only. Any segment that is not a short plain lowercase word (digits, uuids, slugs, names) becomes ':id'. Never query/hash. */
export function safeUrl(u) {
  try {
    const x = new URL(u);
    const segs = x.pathname.split('/').map((seg) => {
      if (!seg) return seg;
      let d = seg; try { d = decodeURIComponent(seg); } catch { /* keep */ }
      return /^[a-z]{1,24}$/.test(d) ? d : ':id';
    });
    return x.origin + segs.join('/');
  } catch { return ''; }
}
function kindFor(u) {
  try { const h = new URL(u).hostname; return /scoutbook|advancements/.test(h) ? 'scoutbook' : 'generic'; } catch { return 'generic'; }
}

/**
 * @param raw   {url,title,text,tables,headings} from the content script
 * @param session privacy session (alias map lives here, in memory)
 * @param opts  {question, extraNames}
 * @returns {{message:string, page:PageContext}} page.anonymized === true only after the pipeline ran
 */
export function buildPagePayload(raw, session, { question = '', extraNames = [] } = {}) {
  raw = raw || {};
  const rawTables = Array.isArray(raw.tables) ? raw.tables : [];
  session.discover({ ...raw, tables: rawTables }, extraNames);
  const red = (s) => session.redactText(s);

  const facts = {};
  const f1 = buildFacts(rawTables), f2 = factsForQuestion(question, rawTables);
  for (const [k, v] of Object.entries({ ...f1, ...f2 })) facts[red(k)] = typeof v === 'string' ? red(v) : v;

  let text = red(raw.text || '');
  const heads = (raw.headings || []).map(red).filter(Boolean);
  if (heads.length) text = `Headings: ${heads.join(' | ')}\n${text}`;
  if (text.length > PAGE_LIMITS.text) text = text.slice(0, PAGE_LIMITS.text);

  const tables = rawTables.slice(0, PAGE_LIMITS.tables).map((t) => {
    const r = session.redactTable({ ...t, headers: (t.headers || []).slice(0, PAGE_LIMITS.cols), rows: (t.rows || []).slice(0, PAGE_LIMITS.rows).map((x) => x.slice(0, PAGE_LIMITS.cols)) });
    return r;
  });

  const page = {
    anonymized: true,
    url: red(safeUrl(raw.url)),
    title: red(raw.title || '').slice(0, 300),
    kind: kindFor(raw.url),
    text,
    ...(tables.length ? { tables } : {}),
    ...(Object.keys(facts).length ? { facts } : {}),
  };
  return { message: red(question).slice(0, 2000), page };
}

/** Anonymize a plain chat message (no page): emails/phones/ids/addresses + any names already known. */
export function anonymizeMessage(text, session, extraNames = []) {
  if (extraNames && extraNames.length) session.discover({ tables: [] }, extraNames);
  return session.redactText(text);
}

export { createSession };
