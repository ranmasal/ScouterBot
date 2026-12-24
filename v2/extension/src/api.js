// Network layer. Talks ONLY to the configured backend. Never logs message bodies.
export class ApiError extends Error {
  constructor(code, message, extra = {}) { super(message); this.name = 'ApiError'; this.code = code; Object.assign(this, extra); }
}

/** Validate a backend URL typed by the owner. Returns {ok, origin, error}. */
export function normalizeBackendUrl(input) {
  let s = String(input || '').trim();
  if (!s) return { ok: false, error: 'Enter the backend URL.' };
  if (!/^[a-z][a-z0-9+.-]*:/i.test(s)) s = 'https://' + s;
  let u;
  try { u = new URL(s); } catch { return { ok: false, error: 'That does not look like a valid URL.' }; }
  if (u.protocol !== 'https:') return { ok: false, error: 'The backend URL must start with https://' };
  if (u.username || u.password) return { ok: false, error: 'Do not put credentials in the URL.' };
  if (!u.hostname.includes('.') || /^\d+\.\d+\.\d+\.\d+$/.test(u.hostname) || u.hostname === 'localhost') return { ok: false, error: 'Use a real https host name (for example https://scouterbot.yourname.workers.dev).' };
  // No host is trusted specially (including *.workers.dev): the UI shows the exact origin and the owner must confirm it.
  return { ok: true, origin: u.origin };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function request(base, path, { method = 'GET', body, timeoutMs = 45000, fetchImpl = globalThis.fetch, retryDelayMs = 400 } = {}) {
  const url = base.replace(/\/+$/, '') + path;
  const init = { method, headers: { Accept: 'application/json' }, credentials: 'omit', cache: 'no-store', redirect: 'error' };
  if (body !== undefined) { init.headers['Content-Type'] = 'application/json'; init.body = JSON.stringify(body); }
  let lastErr;
  // Only GETs are retried. A POST (/api/chat) may have reached the server and been counted against the daily cap.
  const attempts = method === 'GET' ? 2 : 1;
  for (let attempt = 0; attempt < attempts; attempt++) {
    const ctl = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; ctl.abort(); }, timeoutMs);
    try {
      const res = await fetchImpl(url, { ...init, signal: ctl.signal });
      clearTimeout(timer);
      return await parse(res);
    } catch (e) {
      clearTimeout(timer);
      if (e instanceof ApiError) throw e;
      if (timedOut) throw new ApiError('timeout', 'The assistant took too long to answer. Please try again.');
      lastErr = e;
      if (attempt < attempts - 1) { await sleep(retryDelayMs); continue; }
    }
  }
  throw new ApiError('offline', 'Cannot reach the backend. Check your connection and the backend URL in Settings.', { cause: lastErr && lastErr.name });
}

async function parse(res) {
  let data = null;
  try { data = await res.json(); } catch { /* not json */ }
  if (res.ok && data && typeof data === 'object') return data;
  const err = data && data.error;
  const code = (err && err.code) || (res.status === 429 ? 'rate_limited' : res.status === 503 ? 'not_ready' : res.status === 401 ? 'unauthorized' : res.status === 400 ? 'bad_request' : 'upstream');
  const retry = (err && err.retryAfterSeconds) ?? (data && data.retryAfterSeconds) ?? (Number(res.headers && res.headers.get && res.headers.get('Retry-After')) || undefined);
  throw new ApiError(code, friendlyMessage(code, err && err.message, retry), { status: res.status, retryAfterSeconds: retry });
}

export function formatRetry(sec) {
  if (!sec || sec < 1) return 'later';
  if (sec < 90) return `in ${Math.ceil(sec)} seconds`;
  if (sec < 5400) return `in about ${Math.round(sec / 60)} minutes`;
  return `in about ${Math.round(sec / 3600)} hours`;
}

export function friendlyMessage(code, serverMsg, retry) {
  switch (code) {
    case 'rate_limited': return serverMsg && /allowance|capacity/i.test(serverMsg) ? `${serverMsg} (about ${formatRetry(retry).replace(/^in /, '')} from now)` : `You have reached today's question limit. Try again ${formatRetry(retry)}.`;
    case 'not_ready': return 'The knowledge base is not loaded yet. The owner needs to run the crawler/ingest first.';
    case 'unauthorized': return 'The backend refused this request.';
    case 'bad_request':
      if (/too large|missing or too large/i.test(serverMsg || '')) return "This chat has reached ScouterBot's length limit. Start a New chat (top of the panel) and ask again.";
      return `The backend could not accept that request${serverMsg ? ': ' + serverMsg : '.'}`;
    default: return serverMsg ? String(serverMsg).slice(0, 200) : 'The assistant had a problem answering. Please try again in a moment.';
  }
}

/** POST /api/chat. `history` is trimmed to the last 6 turns. */
export function buildChatBody({ installId, message, history = [], mode = 'auto', page }) {
  const body = {
    message,
    installId,
    history: history.slice(-6).map((h) => ({ role: h.role === 'assistant' ? 'assistant' : 'user', content: String(h.content).slice(0, 2000) })),
    mode,
  };
  if (page) {
    if (page.anonymized !== true) throw new ApiError('bad_request', 'Page context must be anonymized before sending.');
    body.page = page;
  }
  return body;
}

/** Send a request. Pass `body` (exactly what the Preview showed) or the loose fields. */
export async function chat({ baseUrl, installId, message, history = [], mode = 'auto', page, body: prebuilt, fetchImpl, timeoutMs }) {
  const body = prebuilt || buildChatBody({ installId, message, history, mode, page });
  if (prebuilt && body.page && body.page.anonymized !== true) throw new ApiError('bad_request', 'Page context must be anonymized before sending.');
  return request(baseUrl, '/api/chat', { method: 'POST', body, fetchImpl, timeoutMs: timeoutMs ?? 110000 }); // server: up to 50 s per model attempt, plus one fallback attempt
}

export const health = (baseUrl, opts = {}) => request(baseUrl, '/api/health', { timeoutMs: 15000, ...opts });
/** Right/wrong flag. Sends only the verdict, mode and cited section titles (never the question or answer). */
export const feedback = (baseUrl, { installId, verdict, mode, sections }, opts = {}) =>
  request(baseUrl, '/api/feedback', { method: 'POST', body: { installId, verdict, mode, sections }, timeoutMs: 15000, ...opts });
/** Ask the server what a question means. `message` must already have names replaced by "Person N" (advancement/mask.js). */
// `previous` = { question, plan } of the last turn (also name-masked) so follow-ups like "the least popular one?" work.
export const interpret = (baseUrl, { installId, message, previous }, opts = {}) =>
  request(baseUrl, '/api/interpret', { method: 'POST', body: { installId, message, ...(previous ? { previous } : {}) }, timeoutMs: 35000, ...opts });
/** D32: the AI reasons over the troop's ANONYMIZED digest (codes S1, S2...; built by advancement/digest.js). */
export const troop = (baseUrl, { installId, question, digest, history }, opts = {}) =>
  request(baseUrl, '/api/troop', { method: 'POST', body: { installId, question, digest, history: history || [] }, timeoutMs: 110000, ...opts });
/** D35: one round of the agent. `messages` is the (anonymized) conversation; the reply is either an answer or browser tool calls to run. */
export const agent = (baseUrl, { installId, messages, sources }, { version, ...opts } = {}) =>
  request(baseUrl, version === 'v3' ? '/api/agent3' : '/api/agent', { method: 'POST', body: { installId, messages, sources: sources || [], pickRows: true }, timeoutMs: 110000, ...opts });
