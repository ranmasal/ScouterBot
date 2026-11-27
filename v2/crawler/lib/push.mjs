// Push Chunk[] batches to the Worker: POST /admin/ingest (API.md). The token is never logged.
import { randomUUID } from 'node:crypto';
import { USER_AGENT } from './net.mjs';

export const BATCH_SIZE = 50 // the Worker rejects more than 50 chunks per request;

export class PushError extends Error {
  constructor(message, status) {
    super(message);
    this.name = 'PushError';
    this.status = status;
  }
}

export function batches(arr, size = BATCH_SIZE) {
  const out = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}

export function normalizeWorkerUrl(u) {
  let url;
  try {
    url = new URL(u);
  } catch {
    throw new PushError(`--worker is not a valid URL: ${u}`);
  }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.protocol !== 'https:' && !(local && url.protocol === 'http:')) throw new PushError('--worker must be an https:// URL (the admin token is sent with every request).');
  return url.origin + url.pathname.replace(/\/+$/, '');
}

async function postJson(fetchImpl, sleep, url, token, body, retries = 3) {
  let last;
  for (let a = 0; a <= retries; a++) {
    if (a) await sleep(1000 * 2 ** (a - 1));
    let res;
    try {
      res = await fetchImpl(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, 'User-Agent': USER_AGENT },
        body: JSON.stringify(body),
      });
    } catch (e) {
      last = new PushError(`network error talking to the Worker: ${e.cause?.code || e.message}`);
      continue;
    }
    const text = await res.text();
    if (res.status === 401) throw new PushError('The Worker rejected the admin token (401). Check ADMIN_TOKEN.', 401);
    if (res.status >= 500 || res.status === 429) {
      last = new PushError(`Worker returned HTTP ${res.status}: ${text.slice(0, 200)}`, res.status);
      continue;
    }
    if (!res.ok) throw new PushError(`Worker returned HTTP ${res.status}: ${text.slice(0, 300)}`, res.status);
    try {
      return JSON.parse(text);
    } catch {
      throw new PushError('Worker returned a non-JSON response.', res.status);
    }
  }
  throw last;
}

/** Sanity check: ask the Worker how many chunks it holds for this source. Returns null when unknown. */
export async function previousCount(worker, source, { fetchImpl = globalThis.fetch } = {}) {
  try {
    const res = await fetchImpl(`${worker}/api/health`, { headers: { 'User-Agent': USER_AGENT } });
    if (!res.ok) return null;
    const j = await res.json();
    return typeof j?.sources?.[source] === 'number' ? j.sources[source] : null;
  } catch {
    return null;
  }
}

/** Push all chunks of ONE source as one run; only the last batch carries final:true. */
export async function pushSource({ worker, token, source, chunks, fetchImpl = globalThis.fetch, sleep, runId = randomUUID(), log = () => {} }) {
  sleep ||= (ms) => new Promise((r) => setTimeout(r, ms));
  const parts = batches(chunks);
  const total = { upserted: 0, skipped: 0, deleted: 0 };
  for (let i = 0; i < parts.length; i++) {
    const final = i === parts.length - 1;
    const r = await postJson(fetchImpl, sleep, `${worker}/admin/ingest`, token, { source, runId, chunks: parts[i], final });
    for (const k of Object.keys(total)) total[k] += Number(r?.[k]) || 0;
    log(`  ${source}: batch ${i + 1}/${parts.length}${final ? ' (final)' : ''} -> upserted ${r?.upserted ?? '?'}, skipped ${r?.skipped ?? '?'}, deleted ${r?.deleted ?? '?'}`);
  }
  return { runId, ...total };
}
