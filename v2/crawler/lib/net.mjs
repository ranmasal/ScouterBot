// Polite fetching: identifying User-Agent, delay between requests, retries with backoff.
// Blocked responses (403/429/challenge pages) are reported and STOP the run. No evasion of any kind.
export const USER_AGENT = 'ScouterBot crawler (volunteer tool)';

export class BlockedError extends Error {
  constructor(url, status, why) {
    super(
      `Blocked by the website (${why}) while fetching ${url}. ` +
        'Not retrying and not trying to work around it. Wait a while and run again later, or ask Scouting America for permission/an official data feed.'
    );
    this.name = 'BlockedError';
    this.url = url;
    this.status = status;
  }
}
export class HttpError extends Error {
  constructor(url, status) {
    super(`HTTP ${status} while fetching ${url}`);
    this.name = 'HttpError';
    this.url = url;
    this.status = status;
  }
}

export class RedirectError extends Error {
  constructor(url, why) {
    super(`Refusing redirect while fetching ${url}: ${why}. Redirects are only followed within scouting.org (https, max ${MAX_REDIRECTS} hops). If the site moved, update sources.json.`);
    this.name = 'RedirectError';
    this.url = url;
  }
}

export const MAX_REDIRECTS = 5;
/** Redirect targets must be https on scouting.org, *.scouting.org (incl. filestore.scouting.org). */
export function isAllowedRedirectTarget(u) {
  let url;
  try { url = u instanceof URL ? u : new URL(u); } catch { return false; }
  if (url.protocol !== 'https:' || url.username || url.password) return false;
  if (url.port && url.port !== '443') return false;
  const h = url.hostname.toLowerCase();
  return h === 'scouting.org' || h.endsWith('.scouting.org');
}

const CHALLENGE = /just a moment|enable javascript and cookies|attention required|verify you are (a )?human|captcha|access denied/i;

export class Fetcher {
  constructor({ fetchImpl = globalThis.fetch, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), delayMs = 1000, retries = 3, timeoutMs = 60000, log = () => {} } = {}) {
    Object.assign(this, { fetchImpl, sleep, delayMs, retries, timeoutMs, log });
    this.count = 0;
  }

  /** One logical request: follows redirects manually, only to allowed hosts, at most MAX_REDIRECTS hops. */
  async fetchFollowing(startUrl) {
    let current = startUrl;
    for (let hop = 0; ; hop++) {
      const res = await this.fetchImpl(current, {
        headers: { 'User-Agent': USER_AGENT, Accept: 'text/html,application/pdf,*/*;q=0.8' },
        redirect: 'manual',
        signal: AbortSignal.timeout(this.timeoutMs),
      });
      if (![301, 302, 303, 307, 308].includes(res.status)) return res;
      const loc = res.headers?.get?.('location');
      if (!loc) throw new RedirectError(startUrl, `HTTP ${res.status} without a Location header`);
      if (hop >= MAX_REDIRECTS) throw new RedirectError(startUrl, `more than ${MAX_REDIRECTS} redirects`);
      let next;
      try { next = new URL(loc, current); } catch { throw new RedirectError(startUrl, 'invalid redirect target'); }
      if (!isAllowedRedirectTarget(next)) throw new RedirectError(startUrl, `redirect target ${next.protocol}//${next.host} is not https on scouting.org`);
      try { await res.arrayBuffer(); } catch { /* drain */ }
      current = next.href;
    }
  }

  /** @returns {Promise<Buffer>} */
  async get(url) {
    if (this.count++ > 0 && this.delayMs > 0) await this.sleep(this.delayMs);
    let lastErr;
    for (let attempt = 0; attempt <= this.retries; attempt++) {
      if (attempt > 0) {
        const wait = 1000 * 2 ** (attempt - 1);
        this.log(`  retry ${attempt}/${this.retries} for ${url} in ${wait}ms (${lastErr.message})`);
        await this.sleep(wait);
      }
      let res;
      try {
        res = await this.fetchFollowing(url);
      } catch (e) {
        if (e instanceof RedirectError) throw e; // policy failure: never retried
        lastErr = new Error(`network error: ${e.cause?.code || e.message}`);
        continue;
      }
      if (res.status === 403 || res.status === 429) throw new BlockedError(url, res.status, `HTTP ${res.status}`);
      if (res.headers?.get?.('cf-mitigated')) throw new BlockedError(url, res.status, 'bot challenge');
      if (res.status === 404 || res.status === 410) throw new HttpError(url, res.status);
      if (res.status >= 500 || res.status === 408) {
        lastErr = new HttpError(url, res.status);
        continue;
      }
      if (!res.ok) throw new HttpError(url, res.status);
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length < 30000 && /html/i.test(res.headers?.get?.('content-type') || '') && CHALLENGE.test(buf.toString('utf8'))) {
        throw new BlockedError(url, res.status, 'looks like a bot-check page');
      }
      return buf;
    }
    throw lastErr;
  }
}
