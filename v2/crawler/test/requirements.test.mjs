import test from 'node:test';
import assert from 'node:assert/strict';
import { parseBadgePage, groupRankRequirements, newestVersion, badgeSlug, badgeSlugCandidates, topNumber } from '../lib/requirements.mjs';

// Same markup shape as scouting.org/merit-badges/<badge>/ (text made up).
const PAGE = `<div class="mb-requirement-container">
 <div class="mb-requirement-item"><div class="mb-requirement-parent mb-requirement-id-1"><span class='mb-requirement-listnumber'> </span><b>NOTE: </b> Pamphlets are free <a href="#">HERE</a></div></div>
 <div class="mb-requirement-item"><div class="mb-requirement-parent mb-requirement-id-2"><span class='mb-requirement-listnumber'> 1. </span><b>Safety.</b> Do the following: </div>
  <ul class='mb-requirement-children-list'>
   <li class='mb-requirement-child'>(a)
     Explain hazards. <br><i>Resources:</i> <a href="#">A video</a></li>
   <li class='mb-requirement-child'>(b) Show first aid for:
     <ul><li>(1) Cuts</li><li>(2) Burns</li></ul></li>
  </ul></div>
 <div class="mb-requirement-item"><div class="mb-requirement-parent mb-requirement-id-3"><span class='mb-requirement-listnumber'> 2. </span>Visit a workshop. Resource: <a href="#">Site</a></div></div>
</div>`;

test('badge page: numbered requirements with lettered parts; NOTE block and Resources dropped; lines joined', () => {
  const r = parseBadgePage(PAGE);
  assert.deepEqual(r.map((x) => x.number), ['1', '2']);
  assert.deepEqual(r[0].paras, ['1. Safety. Do the following:', '1(a) Explain hazards.', '1(b) Show first aid for:', '  1(1) Cuts', '  1(2) Burns']);
  assert.deepEqual(r[1].paras, ['2. Visit a workshop.']);
});

test('badge page addresses: plain, without brackets, without "and"', () => {
  assert.equal(badgeSlug('Citizenship in the Nation'), 'citizenship-in-the-nation');
  assert.equal(badgeSlug("Fingerprinting & Scouts' Stuff"), 'fingerprinting-and-scouts-stuff');
  assert.deepEqual(badgeSlugCandidates('Artificial Intelligence (AI)'), ['artificial-intelligence-ai', 'artificial-intelligence']);
  assert.deepEqual(badgeSlugCandidates('Fish and Wildlife Management'), ['fish-and-wildlife-management', 'fish-wildlife-management']);
});

test('rank requirements grouped by top number in sort order; newest version chosen', () => {
  const g = groupRankRequirements([
    { requirementNumber: '5b', sortOrder: '5.2', name: 'Describe what to do if lost.' },
    { requirementNumber: '1a', sortOrder: '1.1', name: 'Present yourself.' },
    { requirementNumber: '5a', sortOrder: '5.1', name: 'Explain the buddy system.' },
    { requirementNumber: '10', sortOrder: '10', name: 'Board of review.' },
  ]);
  assert.deepEqual(g, [
    { number: '1', paras: ['1a. Present yourself.'] },
    { number: '5', paras: ['5a. Explain the buddy system.', '5b. Describe what to do if lost.'] },
    { number: '10', paras: ['10. Board of review.'] },
  ]);
  assert.equal(topNumber('11b'), '11');
  assert.equal(newestVersion([{ versionId: 37, version: '2016' }, { versionId: 83, version: '2022' }, { versionId: 8, version: '2012' }]).versionId, 83);
});

import { isJunkChunk } from '../lib/sources.mjs';
test('junk filters: back-of-book index and check-mark grids are dropped; normal text is kept', () => {
  const idx = { text: 'Guide › 11.4.0.0 X\n' + Array.from({ length: 30 }, (_, i) => `term ${i % 9 + 1}.0.${i % 4}.${i % 7}`).join(', ') };
  const grid = { text: 'Appendix › Age\nZip Lines ' + '√ '.repeat(60) + 'council use only' };
  const prose = { text: 'Guide › 4.2.1.2 The Scout Is Tested\nThe Scout is tested by the unit leader, see 4.2.1.3 and 4.2.1.4 for details on how it works in practice.' };
  assert.ok(isJunkChunk(idx, ['sectionIndex']));
  assert.ok(isJunkChunk(grid, ['checkGrid']));
  assert.ok(!isJunkChunk(prose, ['sectionIndex', 'checkGrid']));
  assert.ok(!isJunkChunk(idx, []), 'rules are opt-in per source');
});
