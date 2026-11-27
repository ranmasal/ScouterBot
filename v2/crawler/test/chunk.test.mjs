import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { ChunkBuilder, chunkId, splitBody, TARGET, HARD_MAX } from '../lib/chunk.mjs';
import { longText } from './helpers.mjs';

const mk = () => new ChunkBuilder({ source: 'gss', docTitle: 'Guide to Safe Scouting', fetchedAt: '2026-01-01T00:00:00.000Z' });

test('id and hash follow API.md exactly', () => {
  const b = mk();
  b.add({ section: 'Camping › Tents', url: 'https://x/y', paras: ['Hello world.'] });
  const c = b.chunks[0];
  const id = createHash('sha256').update('gss|Camping › Tents|0').digest('hex').slice(0, 32);
  assert.equal(c.id, id);
  assert.equal(c.id, chunkId('gss', 'Camping › Tents', 0));
  assert.equal(c.contentHash, createHash('sha256').update(c.text).digest('hex'));
  assert.equal(c.text, 'Guide to Safe Scouting › Camping › Tents\nHello world.');
  assert.match(c.fetchedAt, /^\d{4}-\d\d-\d\dT/);
});

test('small section = one chunk, text begins with breadcrumb', () => {
  const b = mk();
  b.add({ section: 'A › B', url: 'u', paras: ['one', 'two'] });
  assert.equal(b.chunks.length, 1);
  assert.ok(b.chunks[0].text.startsWith('Guide to Safe Scouting › A › B\n'));
});

test('long section split: <=1500 target, <=1800 hard, overlap ~150, every chunk has breadcrumb', () => {
  const b = mk();
  const paras = Array.from({ length: 12 }, (_, i) => longText(12, 'p' + i));
  b.add({ section: 'Long › Section', url: 'u', paras });
  assert.ok(b.chunks.length > 3);
  for (const c of b.chunks) {
    assert.ok(c.text.length <= HARD_MAX, 'hard max');
    assert.ok(c.text.length <= TARGET + 2, `target ${c.text.length}`);
    assert.ok(c.text.startsWith('Guide to Safe Scouting › Long › Section\n'));
  }
  // overlap: the start of chunk 2 body repeats the end of chunk 1
  const body = (c) => c.text.split('\n').slice(1).join('\n');
  const first = body(b.chunks[0]);
  const second = body(b.chunks[1]);
  const lead = second.split('\n')[0];
  assert.ok(lead.length <= 150);
  assert.ok(first.endsWith(lead) || first.includes(lead), 'overlap text present at end of previous chunk');
  // ids are sequential indices
  assert.equal(b.chunks[1].id, chunkId('gss', 'Long › Section', 1));
});

test('a single huge unbroken paragraph still respects limits', () => {
  const parts = splitBody(['x'.repeat(5000)], 1400);
  assert.ok(parts.every((p) => p.length <= 1400));
  assert.ok(parts.length >= 4);
});

test('no overlap when a section fits in one chunk; sections never merged', () => {
  const b = mk();
  b.add({ section: 'S1', url: 'u', paras: ['alpha'] });
  b.add({ section: 'S2', url: 'u', paras: ['beta'] });
  assert.equal(b.chunks.length, 2);
  assert.ok(!b.chunks[1].text.includes('alpha'));
});

test('identical chunks are deduped; repeated breadcrumb keeps unique ids', () => {
  const b = mk();
  b.add({ section: 'Dup', url: 'u', paras: ['same text'] });
  b.add({ section: 'Dup', url: 'u', paras: ['same text'] });
  b.add({ section: 'Dup', url: 'u', paras: ['different text'] });
  assert.equal(b.chunks.length, 2);
  assert.equal(new Set(b.chunks.map((c) => c.id)).size, 2);
});

test('ids stable across runs; hash changes when text changes', () => {
  const run = (t) => {
    const b = mk();
    b.add({ section: 'S', url: 'u', paras: [t] });
    return b.chunks[0];
  };
  const a1 = run('rule one'), a2 = run('rule one'), c = run('rule two');
  assert.equal(a1.id, a2.id);
  assert.equal(a1.contentHash, a2.contentHash);
  assert.equal(a1.id, c.id);
  assert.notEqual(a1.contentHash, c.contentHash);
});
