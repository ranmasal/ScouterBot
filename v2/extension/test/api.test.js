import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chat, health, normalizeBackendUrl, ApiError, formatRetry } from '../src/api.js';

const json = (status, body, headers = {}) => ({ ok: status >= 200 && status < 300, status, headers: { get: (k) => headers[k] ?? null }, json: async () => body });
const B = 'https://sb.example.workers.dev';

test('normalizeBackendUrl', () => {
  // Round-2 hardening: *.workers.dev is no longer specially trusted (no `custom` flag); the UI shows the exact origin for confirmation.
  assert.deepEqual(normalizeBackendUrl('https://sb.me.workers.dev/'), { ok: true, origin: 'https://sb.me.workers.dev' });
  assert.equal(normalizeBackendUrl('sb.me.workers.dev/api?x=1').origin, 'https://sb.me.workers.dev');
  assert.equal(normalizeBackendUrl('https://bot.mypack.org').origin, 'https://bot.mypack.org');
  for (const bad of ['', 'http://x.workers.dev', 'ftp://x.com', 'https://localhost', 'https://127.0.0.1', 'https://user:pw@x.workers.dev', 'javascript:alert(1)', 'https://nodot']) assert.equal(normalizeBackendUrl(bad).ok, false, bad);
});

test('chat success: request shape', async () => {
  let seen;
  const fetchImpl = async (url, init) => { seen = { url, init }; return json(200, { reply: 'ok', sources: [], mode: 'policy', remainingToday: 5 }); };
  const hist = Array.from({ length: 10 }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', content: 'm' + i }));
  const r = await chat({ baseUrl: B, installId: 'id-1', message: 'hello', history: hist, mode: 'policy', fetchImpl });
  assert.equal(r.remainingToday, 5);
  assert.equal(seen.url, B + '/api/chat');
  assert.equal(seen.init.method, 'POST'); assert.equal(seen.init.credentials, 'omit');
  const body = JSON.parse(seen.init.body);
  assert.equal(body.history.length, 6); assert.equal(body.history[5].content, 'm9');
  assert.equal(body.mode, 'policy'); assert.equal(body.installId, 'id-1'); assert.ok(!('page' in body));
});

test('chat refuses un-anonymized page context', async () => {
  await assert.rejects(chat({ baseUrl: B, installId: 'i', message: 'x', page: { anonymized: false, text: 'John' }, fetchImpl: async () => { throw new Error('must not be called'); } }), (e) => e.code === 'bad_request');
  await assert.rejects(chat({ baseUrl: B, installId: 'i', message: 'x', page: { text: 'John' }, fetchImpl: async () => { throw new Error('no'); } }), (e) => e.code === 'bad_request');
});

test('chat passes anonymized page', async () => {
  let body;
  await chat({ baseUrl: B, installId: 'i', message: 'x', mode: 'page', page: { anonymized: true, url: 'u', title: 't', kind: 'generic', text: 'x' }, fetchImpl: async (u, init) => { body = JSON.parse(init.body); return json(200, { reply: '' }); } });
  assert.equal(body.page.anonymized, true);
});

test('error mapping', async () => {
  const cases = [
    [429, { error: { code: 'rate_limited', message: 'm', retryAfterSeconds: 3600 } }, 'rate_limited', /60 minutes/],
    [503, { error: { code: 'not_ready', message: 'm' } }, 'not_ready', /not loaded/],
    [401, { error: { code: 'unauthorized', message: 'm' } }, 'unauthorized', /refused/],
    [400, { error: { code: 'bad_request', message: 'too long' } }, 'bad_request', /too long/],
    [502, { error: { code: 'upstream', message: 'The AI model did not answer.' } }, 'upstream', /did not answer/],
    [429, { error: { code: 'rate_limited', message: "ScouterBot's free daily AI allowance is used up. It resets at 00:00 UTC.", retryAfterSeconds: 3600 } }, 'rate_limited', /allowance is used up/],
    [500, null, 'upstream', /problem/],
    [429, null, 'rate_limited', /limit/],
  ];
  for (const [status, body, code, msg] of cases) {
    await assert.rejects(chat({ baseUrl: B, installId: 'i', message: 'x', fetchImpl: async () => json(status, body) }), (e) => e instanceof ApiError && e.code === code && msg.test(e.message) && e.status === status, `${status}`);
  }
  await assert.rejects(chat({ baseUrl: B, installId: 'i', message: 'x', fetchImpl: async () => json(429, { error: { code: 'rate_limited' } }, { 'Retry-After': '120' }) }), (e) => e.retryAfterSeconds === undefined || e.retryAfterSeconds === 120);
  await assert.rejects(chat({ baseUrl: B, installId: 'i', message: 'x', fetchImpl: async () => json(429, { error: { code: 'rate_limited', retryAfterSeconds: 45 } }) }), (e) => e.retryAfterSeconds === 45 && /45 seconds/.test(e.message));
});

test('POST /api/chat is never auto-retried (a retry could be double-counted against the daily cap)', async () => {
  let n = 0;
  await assert.rejects(chat({ baseUrl: B, installId: 'i', message: 'x', fetchImpl: async () => { n++; throw new TypeError('Failed to fetch'); } }), (e) => e.code === 'offline');
  assert.equal(n, 1);
});

test('GET (health) retries once on network error, then succeeds', async () => {
  let n = 0;
  const r = await health(B, { retryDelayMs: 1, fetchImpl: async () => { if (n++ === 0) throw new TypeError('Failed to fetch'); return json(200, { ok: true }); } });
  assert.equal(r.ok, true); assert.equal(n, 2);
});

test('GET (health) two network errors -> offline, exactly 2 attempts', async () => {
  let n = 0;
  await assert.rejects(health(B, { retryDelayMs: 1, fetchImpl: async () => { n++; throw new TypeError('Failed to fetch'); } }), (e) => e.code === 'offline');
  assert.equal(n, 2);
});

test('HTTP error responses are not retried', async () => {
  let n = 0;
  await assert.rejects(chat({ baseUrl: B, installId: 'i', message: 'x', fetchImpl: async () => { n++; return json(502, null); } }));
  assert.equal(n, 1);
});

test('timeout maps to timeout error and is not retried', async () => {
  let n = 0;
  const fetchImpl = (u, { signal }) => new Promise((_, rej) => { n++; signal.addEventListener('abort', () => rej(Object.assign(new Error('aborted'), { name: 'AbortError' }))); });
  await assert.rejects(chat({ baseUrl: B, installId: 'i', message: 'x', fetchImpl, timeoutMs: 30 }), (e) => e.code === 'timeout');
  assert.equal(n, 1);
});

test('default timeout is >= 15s', async () => {
  const orig = globalThis.setTimeout; const delays = [];
  globalThis.setTimeout = (f, d, ...a) => { delays.push(d); return orig(f, d, ...a); };
  try { await chat({ baseUrl: B, installId: 'i', message: 'x', fetchImpl: async () => json(200, {}) }); } finally { globalThis.setTimeout = orig; }
  assert.ok(Math.max(...delays) >= 15000, JSON.stringify(delays));
});

test('health', async () => {
  let u;
  const r = await health(B, { fetchImpl: async (url) => { u = url; return json(200, { ok: true, chunks: 3 }); } });
  assert.equal(u, B + '/api/health'); assert.equal(r.chunks, 3);
  await assert.rejects(health(B, { fetchImpl: async () => json(503, { error: { code: 'not_ready', message: 'm' } }) }), (e) => e.code === 'not_ready');
});

test('never logs message bodies', async () => {
  const logs = [];
  const orig = { log: console.log, error: console.error, warn: console.warn };
  console.log = console.error = console.warn = (...a) => logs.push(a.join(' '));
  try { await chat({ baseUrl: B, installId: 'i', message: 'SECRET-BODY', fetchImpl: async () => json(500, null) }).catch(() => {}); } finally { Object.assign(console, orig); }
  assert.deepEqual(logs, []);
  const fs = await import('node:fs');
  assert.ok(!/console\./.test(fs.readFileSync(new URL('../src/api.js', import.meta.url), 'utf8')));
});

test('formatRetry', () => {
  assert.equal(formatRetry(undefined), 'later'); assert.equal(formatRetry(30), 'in 30 seconds'); assert.equal(formatRetry(600), 'in about 10 minutes'); assert.equal(formatRetry(7200), 'in about 2 hours');
});
