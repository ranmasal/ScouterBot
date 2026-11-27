// Offline mock of API.md POST /api/chat for testing the runner.
import { createServer } from 'node:http';

/**
 * handler(body, ctx) may return { status, json } to override; otherwise the default
 * contract-compliant behaviour is used. ctx.count = number of chat requests so far.
 */
export async function startMock({ cap = 40, answer, remainingOffset = 0 } = {}) {
  const seen = [];
  const server = createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      const send = (status, json) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(json)); };
      if (req.method !== 'POST' || req.url !== '/api/chat') return send(404, { error: { code: 'bad_request', message: 'nope' } });
      let body;
      try { body = JSON.parse(raw); } catch { return send(400, { error: { code: 'bad_request', message: 'bad json' } }); }
      seen.push(body);
      if (typeof body.message !== 'string' || !body.message || typeof body.installId !== 'string') return send(400, { error: { code: 'bad_request', message: 'message/installId' } });
      if (body.page !== undefined && body.page.anonymized !== true) return send(400, { error: { code: 'bad_request', message: 'page must be anonymized' } });
      if (seen.length > cap) return send(429, { error: { code: 'rate_limited', message: 'cap', retryAfterSeconds: 3600 } });
      const out = answer?.(body, seen.length) ?? { reply: 'Two registered adult leaders 21 or older are required [1].', sources: [{ id: 1, title: 'Guide to Safe Scouting', section: 'Youth Protection and Adult Leadership › Barriers to Abuse', url: 'https://www.scouting.org/health-and-safety/gss/gss01/' }], mode: 'policy' };
      if (out.status) return send(out.status, out.json);
      send(200, { remainingToday: cap - seen.length + remainingOffset, ...out });
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${server.address().port}`, seen, close: () => new Promise((r) => { server.closeAllConnections?.(); server.close(r); }) };
}
