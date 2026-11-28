import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildModel } from '../src/advancement/model.js';
import { buildDigest, maskForTroop, restoreCodes } from '../src/advancement/digest.js';

const H = 'BSA Member ID,First Name,Last Name,Advancement Type,Advancement,Version,Date Completed,Approved,Awarded';
const csv = [H,
  '1,Alex,Avery,Rank,Scout Rank,,01/02/2025,True,True',
  '1,Alex,Avery,Merit Badges,First Aid MB,,03/04/2026,True,False',
  '2,Blake,Brown,Awards,Totin\' Chip (2024),,05/06/2026,False,False',
  '2,Blake,Brown,Camping Merit Badge Requirements,1a,2024,05/06/2026,True,False',
  '3,Alex,Cole,Rank,Scout Rank,,01/02/2025,True,True',
].join('\n');

test('digest: codes only, exact facts, no names or member ids', () => {
  const m = buildModel(csv);
  const d = buildDigest(m, { unit: 'Troop 1', pulledAt: new Date('2026-11-27T00:00:00Z') });
  for (const w of ['Alex', 'Avery', 'Blake', 'Brown', 'Cole', 'Troop 1']) assert.ok(!d.digest.includes(w), w);
  assert.match(d.digest, /^S1 \| rank Scout/m);
  assert.ok(d.digest.includes('First Aid 2026-03-04 (TO PRESENT)'));
  assert.match(d.digest, /Awards: 0 awarded, 0 approved but not yet presented, 1 waiting/);
  assert.ok(d.digest.includes("Awards completed, waiting for leader approval (1): S2 Totin' Chip (2024)."));
  assert.ok(d.digest.includes('merit badges started: Camping [1a]'));
});

test('maskForTroop: roster names to codes, shared first names to a choice, others to Person N; restore', () => {
  const m = buildModel(csv);
  const d = buildDigest(m);
  const r = maskForTroop('What does Blake need? And Alex? Ask Mrs. Garcia', m, d.codeOf);
  assert.ok(!/Blake|Alex|Garcia/.test(r.masked), r.masked);
  assert.match(r.masked, /\(S\d or S\d\)/);
  assert.equal(restoreCodes('S2 needs Camping', d.nameOf), `${m.scouts[1].name} needs Camping`);
  assert.equal(restoreCodes('S99 and S1', d.nameOf), `S99 and ${m.scouts[0].name}`);
});
