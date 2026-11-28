// Chat-flow helpers shared by the side panel and the tests: context (session + history), typed-message check,
// request-body construction and the residual-risk scan. No DOM, no storage.
import { createSession } from './session.js';
import { findCandidates } from './heuristics.js';
import { ITEM_WORDS } from '../advancement/item-words.js';
// Rank, merit badge and award words ("Totin Chip", "Firem'n Chit") are not names.
const isItemWords = (c) => String(c).toLowerCase().replace(/[’']/g, '').split(/\s+/).every((w) => ITEM_WORDS.has(w));
import { parseExtraNames } from './names.js';

export function createChatContext() {
  return { session: createSession(), history: [], sessionNames: [], lastPageKey: null };
}
/** Drop the alias map, the history (which contains aliases) and session-added names together. */
export function resetContext(ctx) {
  ctx.session.reset();
  ctx.history = [];
  ctx.sessionNames = [];
  ctx.lastPageKey = null;
}
/** Call with the raw page before using it. A different page (full URL incl. hash) starts a fresh alias session. */
export function beginPageRead(ctx, raw) {
  const key = String((raw && raw.url) || '');
  const reset = ctx.lastPageKey !== null && ctx.lastPageKey !== key;
  if (reset) resetContext(ctx);
  ctx.lastPageKey = key;
  return { reset };
}
export function addSessionNames(ctx, names) {
  for (const n of names) {
    const t = String(n).trim();
    if (t && !ctx.sessionNames.includes(t)) ctx.sessionNames.push(t);
  }
  ctx.session.discover(null, ctx.sessionNames);
}

/** Typed message: replace known names/PII; report capitalised candidates that remain. */
export function checkTypedMessage(ctx, text, cfgExtra = []) {
  ctx.session.discover(null, [...cfgExtra, ...ctx.sessionNames]);
  const aliased = ctx.session.redactText(text);
  // typed text is free-form, so lowercase / unusual-spelling words are candidates too (users type 'is tyler brooks ready?')
  return { aliased, candidates: findCandidates(aliased, { lowercase: true }).filter((c) => !isItemWords(c)) };
}
/** choice: 'alias' (treat candidates as names) | 'asis' (explicit send as typed; known names/PII still masked). */
export function finalizeMessage(ctx, text, choice, cfgExtra = []) {
  const chk = checkTypedMessage(ctx, text, cfgExtra);
  if (choice === 'alias' && chk.candidates.length) {
    addSessionNames(ctx, chk.candidates);
    return ctx.session.redactText(text);
  }
  return chk.aliased;
}

/** The exact request body that chat() will send. History is re-redacted so later-added names also apply to it. */
export function buildRedactedBody({ installId, message, history = [], mode = 'auto', page, session }) {
  const red = session ? (x) => session.redactText(x) : (x) => x;
  const body = {
    message,
    installId,
    history: history.slice(-6).map((h) => ({ role: h.role === 'assistant' ? 'assistant' : 'user', content: red(String(h.content)).slice(0, 2000) })),
    mode,
  };
  if (page) body.page = page;
  return body;
}

/** Residual-risk scan of an outgoing body: capitalised runs / unknown capitalised words that are still there. */
export function scanBody(body, { lowercase = true } = {}) {
  const found = new Set();
  const add = (x, lc = lowercase) => { if (typeof x === 'string') for (const c of findCandidates(x, { lowercase: lc })) found.add(c); };
  add(body.message);
  for (const h of body.history || []) if (h.role === 'user') add(h.content);
  const p = body.page;
  if (p) {
    add(p.title); add(p.text); add(p.url, false);
    for (const t of p.tables || []) { add(t.caption); (t.headers || []).forEach(add); (t.rows || []).forEach((r) => r.forEach(add)); }
    for (const [k, v] of Object.entries(p.facts || {})) { add(k); add(v); }
  }
  return [...found];
}
void parseExtraNames;
