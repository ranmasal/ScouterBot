import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { main, EXIT } from '../crawl.mjs';
import { batches } from '../lib/push.mjs';
import { Fetcher, BlockedError, USER_AGENT, RedirectError, isAllowedRedirectTarget } from '../lib/net.mjs';
import { loadSources, makeLoader, safeLocalPath, localName } from '../lib/sources.mjs';
import { BATCH_SIZE } from '../lib/push.mjs';
import { gssHtml, tocHtml, makePdf, longText } from './helpers.mjs';

const TOKEN = 'sekrit-token-123';
const now = () => new Date('2026-02-03T04:05:06Z');

async function fixtureDir() {
  const dir = await mkdtemp(path.join(tmpdir(), 'sbfix-'));
  await writeFile(path.join(dir, 'toc.html'), tocHtml);
  await writeFile(path.join(dir, 'gss07.html'), gssHtml({ title: 'Camping', topics: [
    { title: 'Lightning Risk Reduction', html: `<p>${longText(80)}</p>` },
    { title: 'Tent Camping', html: '<p>Tents must be dry.</p>' },
  ] }));
  await writeFile(path.join(dir, 'gss.html'), gssHtml({ title: 'Preface', topics: [{ title: 'Welcome', html: '<p>Hello.</p>' }] }));
  await writeFile(path.join(dir, 'gta-section-1.pdf'), await makePdf([
    { header: '14 | GUIDE TO ADVANCEMENT', lines: ['1.1.0.0 Purpose', 'This guide explains advancement.'] },
    { header: 'SECTION 1 | 15', lines: ['1.2.0.0 Scope', 'It applies to all units.'] },
  ]));
  await writeFile(path.join(dir, 'gta-section-2.pdf'), await makePdf([{ lines: ['2.1.0.0 Boards', 'Boards of review are required.'] }]));
  return dir;
}
const srcFile = async () => {
  const f = path.join(await mkdtemp(path.join(tmpdir(), 'sbsrc-')), 'sources.json');
  await writeFile(f, JSON.stringify({ sources: [
    { id: 'gss', docTitle: 'Guide to Safe Scouting', type: 'html', toc: 'https://ex.test/gss/toc/',
      urls: ['https://ex.test/gss/', { pattern: 'https://ex.test/gss/gss{n}/', from: 7, to: 7, pad: 2 }] },
    { id: 'gta', docTitle: 'Guide to Advancement 2025', type: 'pdf', probe: { pattern: 'https://ex.test/gta-section-{n}.pdf', start: 1, min: 1, max: 20 }, parser: { split: 'decimal', preambleLabel: 'Section {n}' } },
  ] }));
  return f;
};
const capture = () => { const o = [], e = []; return { o, e, stdout: (s) => o.push(s), stderr: (s) => e.push(s) }; };

test('--from-dir --dry-run prints counts and writes nothing; token never logged', async () => {
  const dir = await fixtureDir(); const c = capture();
  const code = await main(['--dry-run', '--from-dir', dir, '--sources', await srcFile(), '--token', TOKEN], { ...c, now, sleep: async () => {} });
  assert.equal(code, EXIT.OK);
  const text = c.o.join('\n');
  assert.match(text, /\[gss\] \d+ chunks/);
  assert.match(text, /\[gta\] 3 chunks/);
  assert.ok(!(text + c.e.join('\n')).includes(TOKEN));
});

test('--only restricts sources; --out writes chunks with contract fields', async () => {
  const dir = await fixtureDir(); const c = capture();
  const out = path.join(dir, 'chunks.json');
  const code = await main(['--out', out, '--only', 'gta', '--from-dir', dir, '--sources', await srcFile()], { ...c, now });
  assert.equal(code, EXIT.OK);
  const chunks = JSON.parse(await readFile(out, 'utf8'));
  assert.equal(chunks.length, 3);
  for (const ch of chunks) {
    assert.deepEqual(Object.keys(ch).sort(), ['contentHash', 'docTitle', 'fetchedAt', 'id', 'section', 'source', 'text', 'url']);
    assert.equal(ch.source, 'gta');
    assert.equal(ch.fetchedAt, '2026-02-03T04:05:06.000Z');
    assert.match(ch.id, /^[0-9a-f]{32}$/);
  }
  assert.deepEqual(chunks.map((x) => x.section), ['1.1.0.0 Purpose', '1.2.0.0 Scope', '2.1.0.0 Boards']);
  assert.ok(chunks[0].url.endsWith('gta-section-1.pdf#page=1'));
});

test('gss: TOC anchors mapped into urls, breadcrumbs, long section split', async () => {
  const dir = await fixtureDir(); const c = capture();
  const out = path.join(dir, 'g.json');
  assert.equal(await main(['--out', out, '--only', 'gss', '--from-dir', dir, '--sources', await srcFile()], { ...c, now }), 0);
  const chunks = JSON.parse(await readFile(out, 'utf8'));
  const light = chunks.filter((x) => x.section === 'Camping › Lightning Risk Reduction');
  assert.ok(light.length >= 3);
  assert.ok(light.every((x) => x.url === 'https://ex.test/gss/gss07/#a' && x.text.length <= 1800));
  assert.equal(chunks.find((x) => x.section === 'Camping › Tent Camping').url, 'https://ex.test/gss/gss07/#b');
  assert.ok(chunks.some((x) => x.section === 'Preface › Welcome'));
});

/** Mock Worker + site */
function mockNet({ siteStatus = {}, workerStatus = 200, health = { sources: {} } } = {}) {
  const calls = { ingest: [], site: [], headers: [] };
  const dir = {};
  const fetchImpl = async (url, init = {}) => {
    const u = new URL(url);
    if (u.host === 'worker.test') {
      if (u.pathname === '/api/health') return new Response(JSON.stringify({ ok: true, ...health }), { status: 200 });
      const body = JSON.parse(init.body);
      calls.ingest.push({ body, auth: init.headers.Authorization });
      return new Response(JSON.stringify({ upserted: body.chunks.length, skipped: 0, deleted: body.final ? 2 : 0 }), { status: workerStatus });
    }
    calls.site.push(url);
    calls.headers.push(init.headers);
    if (siteStatus[url]) return new Response('nope', { status: siteStatus[url], headers: { 'content-type': 'text/html' } });
    if (dir[url]) return new Response(dir[url], { status: 200, headers: { 'content-type': url.endsWith('.pdf') ? 'application/pdf' : 'text/html' } });
    return new Response('not found', { status: 404 });
  };
  return { fetchImpl, calls, dir };
}

test('live-mode run (mock fetch): politeness, probe-until-404, batches<=50, runId + final only on last batch', async () => {
  const net = mockNet();
  net.dir['https://ex.test/gss/toc/'] = tocHtml;
  net.dir['https://ex.test/gss/'] = gssHtml({ title: 'Preface', topics: [{ title: 'Welcome', html: '<p>Hi</p>' }] });
  // many topics -> >100 gss chunks
  net.dir['https://ex.test/gss/gss07/'] = gssHtml({ title: 'Camping', topics: Array.from({ length: 230 }, (_, i) => ({ title: `Topic ${i}`, html: `<p>Body ${i}</p>` })) });
  net.dir['https://ex.test/gta-section-1.pdf'] = await makePdf([{ lines: ['1.1.0.0 Purpose', 'Text here.'] }]);
  net.dir['https://ex.test/gta-section-2.pdf'] = await makePdf([{ lines: ['2.1.0.0 Boards', 'More text.'] }]);
  const sleeps = []; const c = capture(); let n = 0;
  const code = await main(['--worker', 'https://worker.test', '--sources', await srcFile()], { ...c, env: { ADMIN_TOKEN: TOKEN }, fetchImpl: net.fetchImpl, sleep: async (ms) => sleeps.push(ms), now, runId: () => `run-${++n}` });
  assert.equal(code, EXIT.OK, c.e.join('\n'));
  assert.ok(net.calls.headers.every((h) => h['User-Agent'] === USER_AGENT));
  assert.ok(sleeps.filter((s) => s === 1000).length >= net.calls.site.length - 1, 'delay between requests');
  assert.ok(net.calls.site.includes('https://ex.test/gta-section-3.pdf'), 'probed past the last section');
  const gss = net.calls.ingest.filter((x) => x.body.source === 'gss');
  const gta = net.calls.ingest.filter((x) => x.body.source === 'gta');
  assert.equal(gss.length, 5); // 232+ chunks -> 5 batches of <=50
  assert.ok(gss.every((x) => x.body.chunks.length <= 50 && x.auth === `Bearer ${TOKEN}`));
  assert.deepEqual(gss.map((x) => x.body.final), [false, false, false, false, true]);
  assert.equal(new Set(gss.map((x) => x.body.runId)).size, 1);
  assert.equal(gss[0].body.runId, 'run-1');
  assert.equal(gta.length, 1);
  assert.equal(gta[0].body.final, true);
  assert.equal(gta[0].body.runId, 'run-2');
  assert.ok(!(c.o.join() + c.e.join()).includes(TOKEN));
});

for (const status of [403, 429]) {
  test(`blocked (${status}) => clean exit code ${EXIT.BLOCKED}, nothing pushed, no retries`, async () => {
    const net = mockNet({ siteStatus: { 'https://ex.test/gss/': status } });
    const c = capture();
    const code = await main(['--worker', 'https://worker.test', '--sources', await srcFile()], { ...c, env: { ADMIN_TOKEN: TOKEN }, fetchImpl: net.fetchImpl, sleep: async () => {}, now });
    assert.equal(code, EXIT.BLOCKED);
    assert.equal(net.calls.ingest.length, 0);
    assert.equal(net.calls.site.filter((u) => u === 'https://ex.test/gss/').length, 1, 'no retry on block');
    assert.match(c.e.join('\n'), /Blocked by the website/);
  });
}

test('bot-check page served with 200 is treated as blocked', async () => {
  const f = new Fetcher({ fetchImpl: async () => new Response('<html><title>Just a moment...</title></html>', { status: 200, headers: { 'content-type': 'text/html' } }), sleep: async () => {}, delayMs: 0 });
  await assert.rejects(f.get('https://ex.test/'), BlockedError);
});

test('5xx is retried with exponential backoff then succeeds', async () => {
  let n = 0; const sleeps = [];
  const f = new Fetcher({ fetchImpl: async () => (++n < 3 ? new Response('x', { status: 503 }) : new Response('ok', { status: 200 })), sleep: async (ms) => sleeps.push(ms), delayMs: 0 });
  assert.equal((await f.get('https://ex.test/')).toString(), 'ok');
  assert.deepEqual(sleeps, [1000, 2000]);
});

test('missing page in live mode is a clear error and nothing is pushed', async () => {
  const net = mockNet(); const c = capture();
  const code = await main(['--worker', 'https://worker.test', '--only', 'gss', '--sources', await srcFile()], { ...c, env: { ADMIN_TOKEN: TOKEN }, fetchImpl: net.fetchImpl, sleep: async () => {}, now });
  assert.equal(code, EXIT.ERROR);
  assert.equal(net.calls.ingest.length, 0);
});

test('worker 401 => push exit code; sanity check blocks a shrinking source unless --force', async () => {
  const dir = await fixtureDir(); const c = capture();
  const net = mockNet({ workerStatus: 401 });
  const args = ['--worker', 'https://worker.test', '--only', 'gta', '--from-dir', dir, '--sources', await srcFile()];
  assert.equal(await main(args, { ...c, env: { ADMIN_TOKEN: TOKEN }, fetchImpl: net.fetchImpl, sleep: async () => {}, now }), EXIT.PUSH);
  const net2 = mockNet({ health: { sources: { gta: 800 } } });
  assert.equal(await main(args, { ...capture(), env: { ADMIN_TOKEN: TOKEN }, fetchImpl: net2.fetchImpl, sleep: async () => {}, now }), EXIT.SANITY);
  assert.equal(net2.calls.ingest.length, 0);
  assert.equal(await main([...args, '--force'], { ...capture(), env: { ADMIN_TOKEN: TOKEN }, fetchImpl: net2.fetchImpl, sleep: async () => {}, now }), EXIT.OK);
});

test('usage errors: no action, missing token, http worker, unknown --only', async () => {
  const dir = await fixtureDir(); const s = await srcFile();
  const run = (a, env = {}) => main(a, { ...capture(), env, now });
  assert.equal(await run([]), EXIT.USAGE);
  assert.equal(await run(['--worker', 'https://worker.test', '--from-dir', dir, '--sources', s]), EXIT.USAGE);
  assert.equal(await run(['--worker', 'http://worker.test', '--from-dir', dir, '--sources', s], { ADMIN_TOKEN: 'x' }), EXIT.USAGE);
  assert.equal(await run(['--dry-run', '--only', 'nope', '--sources', s]), EXIT.USAGE);
});

test('batches helper', () => {
  assert.deepEqual(batches(Array.from({ length: 250 }, (_, i) => i)).map((b) => b.length), [50, 50, 50, 50, 50]);
  assert.deepEqual(batches([]).length, 0);
});

test('chunk ids stable across two full runs; changing page text changes only that hash', async () => {
  const dir = await fixtureDir(); const s = await srcFile();
  const run = async (name) => { const o = path.join(dir, name); await main(['--out', o, '--only', 'gss', '--from-dir', dir, '--sources', s], { ...capture(), now }); return JSON.parse(await readFile(o, 'utf8')); };
  const a = await run('a.json');
  assert.deepEqual(a.map((x) => x.id), (await run('b.json')).map((x) => x.id));
  await writeFile(path.join(dir, 'gss07.html'), gssHtml({ title: 'Camping', topics: [
    { title: 'Lightning Risk Reduction', html: `<p>${longText(80)}</p>` },
    { title: 'Tent Camping', html: '<p>Tents must be DRY and ventilated.</p>' },
  ] }));
  const b = await run('c.json');
  assert.deepEqual(a.map((x) => x.id), b.map((x) => x.id));
  const changed = b.filter((x, i) => x.contentHash !== a[i].contentHash).map((x) => x.section);
  assert.deepEqual(changed, ['Camping › Tent Camping']);
});

// ---------- review-fix tests ----------
const redirect = (to, status = 302) => new Response(null, { status, headers: { location: to } });
const fetcherFor = (map, seen = []) => new Fetcher({
  fetchImpl: async (url, init) => { seen.push({ url, redirect: init.redirect }); const r = map[url]; return typeof r === 'function' ? r() : r.clone(); },
  sleep: async () => {}, delayMs: 0,
});

test('batch size is 50', () => { assert.equal(BATCH_SIZE, 50); });

test('redirect allow-list: scouting.org, subdomains, filestore over https only', () => {
  for (const u of ['https://scouting.org/x', 'https://www.scouting.org/x', 'https://filestore.scouting.org/a.pdf']) assert.equal(isAllowedRedirectTarget(u), true, u);
  for (const u of ['http://www.scouting.org/x', 'https://evil.example/x', 'https://scouting.org.evil.example/', 'https://notscouting.org/', 'https://www.scouting.org@evil.example/', 'https://www.scouting.org:8443/', 'ftp://www.scouting.org/', 'not a url']) assert.equal(isAllowedRedirectTarget(u), false, u);
});

test('redirects within scouting.org are followed manually (relative + cross-subdomain)', async () => {
  const seen = [];
  const f = fetcherFor({
    'https://www.scouting.org/a': redirect('/b'),
    'https://www.scouting.org/b': redirect('https://filestore.scouting.org/c.pdf', 301),
    'https://filestore.scouting.org/c.pdf': new Response('PDFDATA', { status: 200 }),
  }, seen);
  assert.equal((await f.get('https://www.scouting.org/a')).toString(), 'PDFDATA');
  assert.ok(seen.every((s) => s.redirect === 'manual'));
  assert.equal(seen.length, 3);
});

test('redirect to another host, to http, or without Location fails clearly and is not retried', async () => {
  for (const to of ['https://evil.example/x', 'http://www.scouting.org/x', 'https://scouting.org.evil.example/']) {
    const seen = [];
    const f = fetcherFor({ 'https://www.scouting.org/a': redirect(to) }, seen);
    await assert.rejects(f.get('https://www.scouting.org/a'), (e) => e instanceof RedirectError && /scouting\.org/.test(e.message));
    assert.equal(seen.length, 1, 'no request to the off-host target, no retry');
  }
  await assert.rejects(fetcherFor({ 'https://www.scouting.org/a': new Response(null, { status: 302 }) }).get('https://www.scouting.org/a'), RedirectError);
});

test('more than 5 redirect hops is refused (5 hops ok)', async () => {
  const mk = (n) => { const m = {}; for (let i = 0; i < n; i++) m[`https://www.scouting.org/h${i}`] = redirect(`/h${i + 1}`); m[`https://www.scouting.org/h${n}`] = new Response('end', { status: 200 }); return m; };
  assert.equal((await fetcherFor(mk(5)).get('https://www.scouting.org/h0')).toString(), 'end');
  await assert.rejects(fetcherFor(mk(6)).get('https://www.scouting.org/h0'), (e) => e instanceof RedirectError && /more than 5/.test(e.message));
});

test('sources.json: reject absolute paths, file:/http: URLs, .. segments, bad ids', async () => {
  const write = async (src) => { const f = path.join(await mkdtemp(path.join(tmpdir(), 'sbbad-')), 's.json'); await writeFile(f, JSON.stringify({ sources: [src] })); return f; };
  const base = { id: 'x', docTitle: 'D', type: 'html' };
  const bad = [
    { ...base, urls: ['/etc/passwd'] }, { ...base, urls: ['C:\\Windows\\x'] }, { ...base, urls: ['file:///etc/passwd'] }, { ...base, urls: ['http://www.scouting.org/x'] },
    { ...base, urls: ['https://www.scouting.org/a/../../b'] }, { ...base, urls: ['https://www.scouting.org/a/%2e%2e/b'] },
    { ...base, urls: [{ pattern: 'https://www.scouting.org/%2F{n}/', from: 1, to: 2 }] }, { ...base, urls: [{ url: '../x.html' }] },
    { ...base, urls: ['https://www.scouting.org/ok/'], toc: '/abs/toc.html' }, { ...base, type: 'pdf', probe: { pattern: '../gta-{n}.pdf' } },
    { ...base, id: '../evil', urls: ['https://www.scouting.org/ok/'] },
  ];
  for (const b of bad) await assert.rejects(loadSources(await write(b)), /must be an https|not allowed|must match|not a valid/, JSON.stringify(b));
  const ok = await loadSources(await write({ ...base, urls: ['https://www.scouting.org/ok/', { pattern: 'https://www.scouting.org/g{n}/', from: 1, to: 2 }] }));
  assert.equal(ok.length, 1);
  // the shipped sources.json must pass its own validation
  assert.ok((await loadSources(new URL('../sources.json', import.meta.url))).length >= 3);
});

test('--from-dir: derived file names cannot escape the directory', async () => {
  const dir = await fixtureDir();
  assert.throws(() => safeLocalPath(dir, '..'), /unsafe/);
  assert.throws(() => safeLocalPath(dir, '../x.html'), /unsafe/);
  assert.throws(() => safeLocalPath(dir, '/etc/passwd'), /unsafe/);
  assert.throws(() => safeLocalPath(dir, 'a\\b.html'), /unsafe/);
  assert.equal(path.dirname(safeLocalPath(dir, 'gss07.html')), path.resolve(dir));
  // a URL whose last segment decodes to something with a slash is refused by the loader
  const loader = makeLoader({ fromDir: dir });
  assert.equal(localName('https://www.scouting.org/a/..%2F..%2Fsecret/', 'html'), '../../secret.html');
  await assert.rejects(loader.get('https://www.scouting.org/a/..%2F..%2Fsecret/', 'html'), /unsafe/);
  assert.equal(await loader.get('https://www.scouting.org/health-and-safety/gss/gss07/', 'html') !== null, true);
});
