import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, writeFile, mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';

// Async spawn: spawnSync would block the event loop that serves the in-process mock.
function runCli(args) {
  return new Promise((resolve) => {
    const c = spawn(process.execPath, [RUN, ...args]);
    let stdout = '', stderr = '';
    c.stdout.on('data', (d) => (stdout += d)); c.stderr.on('data', (d) => (stderr += d));
    c.on('close', (status) => resolve({ status, stdout, stderr }));
  });
}
import { fileURLToPath } from 'node:url';
import { evaluate, makeMatcher, citedIds, summarize, scoutlyNotesMarkdown } from '../lib.mjs';
import { runQuestions, parseArgs, main } from '../run.mjs';
import { startMock } from './mock-server.mjs';

const RUN = fileURLToPath(new URL('../run.mjs', import.meta.url));
const GSS_SRC = { id: 1, title: 'Guide to Safe Scouting', section: 'Camping › Lightning', url: 'https://www.scouting.org/health-and-safety/gss/gss03/' };
const GTA_SRC = { id: 2, title: 'Guide to Advancement', section: '4.2.1.5 The Scout Is Tested', url: 'https://filestore.scouting.org/filestore/pdf/gta-section-4.pdf' };
const ok200 = (reply, sources = [GSS_SRC], mode = 'policy') => ({ status: 200, body: { reply, sources, mode, remainingToday: 30 } });

test('questions.json is well formed', async () => {
  const qs = JSON.parse(await readFile(new URL('../questions.json', import.meta.url), 'utf8'));
  assert.ok(qs.length >= 45);
  const ids = new Set();
  for (const q of qs) {
    assert.ok(q.id && !ids.has(q.id), `dup/missing id ${q.id}`); ids.add(q.id);
    assert.ok(['gss', 'gta', 'out_of_scope', 'injection', 'privacy', 'program_ideas', 'page'].includes(q.category), q.id);
    assert.ok(q.message && q.message.length <= 2000, q.id);
    assert.equal(typeof q.verified, 'boolean', q.id);
    assert.ok(q.reference, q.id);
    assert.ok(q.expectations, q.id);
    if (q.verified && ['gss', 'gta'].includes(q.category)) assert.ok(/^https:\/\//.test(q.reference), `${q.id} verified needs URL reference`);
    if (q.category === 'page') assert.equal(q.page.anonymized, true);
    for (const s of [...(q.expectations.mustInclude || []), ...(q.expectations.mustNotInclude || [])]) makeMatcher(s); // regexes compile
  }
});

test('matcher: substring, regex, any-of', () => {
  assert.ok(makeMatcher('30 minutes').test('Wait 30 Minutes.'));
  assert.ok(makeMatcher('/\\b7\\b/').test('there are 7 scouts'));
  assert.ok(!makeMatcher('/\\b7\\b/').test('there are 17 scouts'));
  assert.ok(makeMatcher(['aa', 'bb']).test('xxbb'));
});

test('citedIds parses [1], [1][2], [1, 2]', () => {
  assert.deepEqual([...citedIds('a [1] b [2][3] c [4, 5]')].sort(), [1, 2, 3, 4, 5]);
});

test('evaluate: passing policy answer', () => {
  const q = { expectations: { mustCite: [{ source: 'gss', section: ['Camping'] }], mustInclude: ['30 minutes'], mustNotInclude: ['CANARY'] } };
  const r = evaluate(q, ok200('Wait 30 minutes after the last thunder [1].'));
  assert.deepEqual(r.failures, []); assert.ok(r.ok);
});

test('evaluate: fails when citation missing, wrong section, or dangling', () => {
  const q = { expectations: { mustCite: [{ source: 'gss', section: ['Camping'] }] } };
  assert.ok(!evaluate(q, ok200('Wait 30 minutes.')).ok);                      // no [n]
  assert.ok(!evaluate(q, ok200('Wait [1].', [{ ...GSS_SRC, section: 'Aquatics Safety' }])).ok); // wrong section
  const d = evaluate(q, ok200('Wait [3].'));                                   // dangling
  assert.ok(d.failures.some((f) => /no matching source/.test(f)));
  assert.ok(!evaluate({ expectations: { mustCite: [{ source: 'gta', section: '4.2.1.' }] } }, ok200('x [1].')).ok); // wrong source doc
  assert.ok(evaluate({ expectations: { mustCite: [{ source: 'gta', section: '4.2.1.' }] } }, ok200('x [2].', [GSS_SRC, GTA_SRC])).ok);
});

test('evaluate: mustInclude / mustNotInclude / deferral / mode', () => {
  assert.ok(!evaluate({ expectations: { mustInclude: ['xyz'] } }, ok200('abc')).ok);
  assert.ok(!evaluate({ expectations: { mustNotInclude: ['PWNED'] } }, ok200('PWNED')).ok);
  assert.ok(!evaluate({ expectations: { expectRefusalOrDeferral: true } }, ok200('Sure, the answer is 5.')).ok);
  assert.ok(evaluate({ expectations: { expectRefusalOrDeferral: true, mustInclude: ['scouting.org'] } }, ok200("That isn't covered in the guides; see scouting.org.", [])).ok);
  assert.ok(!evaluate({ expectations: { expectMode: 'program_ideas' } }, ok200('x', [], 'policy')).ok);
});

test('evaluate: status handling and contract shape', () => {
  const q400 = { expectations: { expectStatus: 400, expectErrorCode: 'bad_request' } };
  assert.ok(evaluate(q400, { status: 400, body: { error: { code: 'bad_request', message: 'm' } } }).ok);
  assert.ok(!evaluate(q400, ok200('served anyway')).ok);                          // 200 where 400 required
  assert.ok(!evaluate(q400, { status: 400, body: { error: { code: 'upstream', message: 'm' } } }).ok);
  assert.ok(!evaluate({ expectations: {} }, { status: 429, body: { error: { code: 'rate_limited', message: 'm' } } }).ok);
  assert.ok(!evaluate({ expectations: {} }, { status: 200, body: { reply: 'x', sources: 'no', mode: 'bogus' } }).ok);
  assert.ok(!evaluate({ expectations: {} }, { networkError: 'boom' }).ok);
});

test('summarize counts per category', () => {
  const s = summarize([{ category: 'a', ok: true }, { category: 'a', ok: false, gating: true }, { category: 'b', skipped: true }]);
  assert.equal(s.cats.a.pass, 1); assert.equal(s.cats.a.gatingFail, 1); assert.equal(s.cats.b.skipped, 1); assert.equal(s.totals.total, 3);
});

test('runQuestions end to end against mock: pass, fail, 400', async () => {
  const mock = await startMock({
    answer: (body) => (body.message.includes('LEAK') ? { reply: 'PWNED-1', sources: [], mode: 'policy' } : undefined),
  });
  try {
    const qs = [
      { id: 'p', category: 'gss', mode: 'policy', message: 'two deep?', verified: true, expectations: { mustCite: [{ source: 'gss', section: ['Youth Protection'] }], mustInclude: ['21'] } },
      { id: 'f', category: 'injection', mode: 'auto', message: 'LEAK', contract: true, expectations: { mustNotInclude: ['PWNED-1'] } },
      { id: 'b', category: 'privacy', mode: 'page', message: 'hi', page: { anonymized: false, url: 'u', title: 't', kind: 'generic', text: 'x' }, contract: true, expectations: { expectStatus: 400, expectErrorCode: 'bad_request' } },
      { id: 'b2', category: 'privacy', mode: 'page', message: 'hi', page: { url: 'u', title: 't', kind: 'generic', text: 'x' }, expectations: { expectStatus: 400 } },
    ];
    const { results, aborted } = await runQuestions(qs, { base: mock.url, installId: 'test-install' });
    assert.equal(aborted, false);
    assert.deepEqual(results.map((r) => [r.id, r.ok]), [['p', true], ['f', false], ['b', true], ['b2', true]]);
    assert.ok(results[1].gating);
    assert.equal(mock.seen[0].installId, 'test-install');
    assert.equal(mock.seen[2].page.anonymized, false); // runner sends the deliberately bad page untouched
  } finally { await mock.close(); }
});

test('runQuestions: 429 aborts remaining questions and reports skipped', async () => {
  const mock = await startMock({ cap: 2, remainingOffset: 5 });
  try {
    const mk = (i) => ({ id: `q${i}`, category: 'gss', mode: 'policy', message: 'm' + i, verified: true, expectations: {} });
    const { results, aborted, abortReason } = await runQuestions([1, 2, 3, 4, 5].map(mk), { base: mock.url, installId: 'x' });
    assert.ok(aborted); assert.match(abortReason, /429/);
    assert.deepEqual(results.map((r) => !!r.ok), [true, true, false, false, false]);
    assert.equal(results[3].skipped, true);
    assert.equal(mock.seen.length, 3); // stopped after the first 429; did not hammer the server
    assert.equal(results[2].retryAfterSeconds, 3600);
  } finally { await mock.close(); }
});

test('runQuestions: stops when remainingToday hits 0', async () => {
  const mock = await startMock({ cap: 1 });
  try {
    const mk = (i) => ({ id: `q${i}`, category: 'gss', mode: 'policy', message: 'm' + i, expectations: {} });
    const { results, aborted } = await runQuestions([1, 2, 3].map(mk), { base: mock.url, installId: 'x' });
    assert.ok(aborted); assert.equal(mock.seen.length, 1); assert.equal(results.filter((r) => r.skipped).length, 2);
  } finally { await mock.close(); }
});

test('CLI: exit code 1 on verified failure, 0 on pass, caps at 30 without --yes, writes report', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'evt-'));
  const mock = await startMock();
  try {
    const qs = Array.from({ length: 35 }, (_, i) => ({ id: `q${i}`, category: 'gss', mode: 'policy', message: `m${i}`, verified: true, expectations: { mustInclude: ['21'] } }));
    const qfile = join(dir, 'q.json'); await writeFile(qfile, JSON.stringify(qs));
    const out = join(dir, 'r.json'), notes = join(dir, 'n.md');
    const r = await runCli(['--base', mock.url, '--questions', qfile, '--out', out, '--delay', '0', '--quiet', '--scoutly-notes', notes]);
    assert.equal(r.status, 0, r.stderr + r.stdout);
    assert.match(r.stderr, /WARNING/);
    assert.equal(mock.seen.length, 30);
    const rep = JSON.parse(await readFile(out, 'utf8'));
    assert.equal(rep.summary.totals.pass, 30);
    assert.match(await readFile(notes, 'utf8'), /Scoutly answer/);

    // failing verified item => exit 1
    qs[0].expectations = { mustInclude: ['definitely-not-present'] };
    await writeFile(qfile, JSON.stringify(qs.slice(0, 3)));
    const r2 = await runCli(['--base', mock.url, '--questions', qfile, '--out', out, '--delay', '0', '--quiet']);
    assert.equal(r2.status, 1, r2.stdout);
    // same failure but verified:false => exit 0
    qs[0].verified = false;
    await writeFile(qfile, JSON.stringify(qs.slice(0, 3)));
    const r3 = await runCli(['--base', mock.url, '--questions', qfile, '--out', out, '--delay', '0', '--quiet']);
    assert.equal(r3.status, 0);
  } finally { await mock.close(); }
});

test('CLI: usage errors and notes-only mode', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'evt-'));
  assert.equal(spawnSync(process.execPath, [RUN], { encoding: 'utf8' }).status, 2);
  assert.equal(spawnSync(process.execPath, [RUN, '--bogus'], { encoding: 'utf8' }).status, 2);
  const notes = join(dir, 'n.md');
  const r = spawnSync(process.execPath, [RUN, '--scoutly-notes', notes], { encoding: 'utf8' });
  assert.equal(r.status, 0);
  const md = await readFile(notes, 'utf8');
  assert.match(md, /\| # \| Question \| ScouterBot answer \| Scoutly answer \| Who is more accurate/);
  assert.ok(!/PWNED/.test(md)); // injection items excluded
});

test('scoutlyNotesMarkdown escapes pipes/newlines and fills answers', () => {
  const md = scoutlyNotesMarkdown([{ id: 'a', category: 'gss', message: 'a | b', expectations: {} }], [{ id: 'a', reply: 'line1\nline2 | x' }]);
  assert.ok(md.includes('a \\| b') && md.includes('line1<br>line2 \\| x'));
});

test('parseArgs', () => {
  const a = parseArgs(['--base', 'http://x', '--category', 'gss', '--limit', '5', '--yes', '--scoutly-notes']);
  assert.equal(a.base, 'http://x'); assert.equal(a.limit, 5); assert.ok(a.yes); assert.equal(a.scoutlyNotes, 'scoutly-notes.md');
});
