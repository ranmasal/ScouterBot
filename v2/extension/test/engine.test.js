import test from 'node:test';
import assert from 'node:assert/strict';
import { buildModel } from '../src/advancement/model.js';
import { runPlan, rankIndexFromName, requirementFromTopic } from '../src/advancement/engine.js';
import { maskForInterpret, restorePlan } from '../src/advancement/mask.js';

const HEAD = 'BSA Member ID, First Name, Middle Name, Last Name, Advancement Type, Advancement, Version, Date Completed, Approved, Awarded, Marked Completed By, Marked Completed Date, Counselor Approved By, Counselor Approved Date, Leader Approved By, Leader Approved Date, Awarded By, Awarded Date ';
const row = (id, first, last, type, adv, { date = '01/02/2026', approved = 'True', awarded = 'False' } = {}) =>
  [id, first, '', last, type, adv, '2022', date, approved, awarded, '', '', '', '', '', '', '', ''].join(',');
const CSV = [HEAD,
  row('1', 'Ann', 'Alpha', 'Merit Badges', 'First Aid MB', { date: '06/15/2026', awarded: 'True' }),
  row('1', 'Ann', 'Alpha', 'Merit Badges', 'Cooking MB', { date: '07/20/2026' }),
  row('1', 'Ann', 'Alpha', 'Awards', 'Totin\' Chip (2024)', { date: '05/03/2026', awarded: 'True' }),
  row('2', 'Ben', 'Bravo', 'Merit Badges', 'First Aid MB', { date: '09/10/2026' }),
  row('2', 'Ben', 'Bravo', 'Rank', 'Tenderfoot Rank', { date: '10/05/2026' }),
  row('2', 'Ben', 'Bravo', 'Tenderfoot Rank Requirements', '5a', { date: '09/01/2026' }),
  row('3', 'Cal', 'Charlie', 'Tenderfoot Rank Requirements', '4a'),
  ''].join('\n');
const m = buildModel(CSV);

test('rank names and requirement topics resolve to the official list', () => {
  assert.equal(rankIndexFromName('Tenderfoot'), 1);
  assert.equal(rankIndexFromName('first class'), 3);
  assert.equal(rankIndexFromName('Star Scout'), 4);
  assert.equal(rankIndexFromName('Bobcat'), null);
  assert.equal(requirementFromTopic(1, 'buddy system').n, '5a');
});

test('earned_list: summer merit badges grouped by badge; one Scout in June with status', () => {
  const a = runPlan({ op: 'earned_list', of: 'merit_badge', scout: null, from: '2026-06-01', to: '2026-08-31' }, m);
  assert.match(a, /\*\*Your Scouts completed 2 merit badges from Jun 1, 2026 to Aug 31, 2026:\*\*/);
  assert.match(a, /- Cooking × 1: Ann Alpha/);
  assert.match(a, /- First Aid × 1: Ann Alpha/);
  assert.ok(!/Ben Bravo/.test(a), 'September badge is outside the range');
  const b = runPlan({ op: 'earned_list', of: null, scout: 'Ann', from: '2026-06-01', to: '2026-06-30' }, m);
  assert.match(b, /\*\*Ann Alpha completed 1 item from Jun 1, 2026 to Jun 30, 2026:\*\*\n\n- First Aid \(merit badge\): 06\/15\/2026, awarded/);
});

test('totals with a date range; needs_awarding filtered by kind; rankings by Scout', () => {
  assert.match(runPlan({ op: 'totals', of: 'merit_badge', from: '2026-01-01', to: null }, m), /\*\*3 merit badges earned since Jan 1, 2026\*\*, by 2 Scouts \(out of 3\), 2 different merit badges/);
  const aw = runPlan({ op: 'needs_awarding', of: 'merit_badge', from: null, to: null }, m);
  assert.match(aw, /2 merit badges are approved but not yet awarded/);
  assert.match(aw, /- Cooking × 1: Ann Alpha/);
  assert.ok(!/Tenderfoot/.test(aw), 'ranks excluded when asking about merit badges');
  assert.match(runPlan({ op: 'ranking', of: 'merit_badge', order: 'most', by: 'scout', limit: 5 }, m), /\*\*Ann Alpha has the most merit badges earned: 2\.\*\*/);
});

test('item_status: topic requirement, merit badge focus, award status', () => {
  const t = runPlan({ op: 'item_status', item: { kind: 'rank_requirement', name: 'Tenderfoot', requirement: null, topic: 'buddy system' }, focus: 'not_completed' }, m);
  assert.match(t, /^Tenderfoot 5a is "Buddy system/);
  assert.match(t, /2 Scouts still need Tenderfoot 5a\*\* \(out of 3\)/); // Ann and Cal; Ben holds Tenderfoot
  assert.match(runPlan({ op: 'item_status', item: { kind: 'merit_badge', name: 'First Aid', requirement: null }, focus: 'completed' }, m), /2 Scouts have completed the First Aid merit badge/);
  assert.match(runPlan({ op: 'item_status', item: { kind: 'award', name: "Totin' Chip", requirement: null }, focus: 'all' }, m), /1 Scout has completed Totin' Chip \(2024\)[\s\S]*\*\*Awarded\*\* \(1\): Ann Alpha/);
  assert.ok(runPlan({ op: 'item_status', item: { kind: 'rank', name: 'Bobcat', requirement: null }, focus: 'all' }, m).notFound);
});

test('mask: roster names (any case) and name-like words hidden; months, ranks and badge names kept; restore works', () => {
  const r = maskForInterpret('What did ann alpha and Riley earn in June toward the American Heritage merit badge?', { scouts: m.scouts });
  assert.equal(r.masked, 'What did Person 1 and Person 2 earn in June toward the American Heritage merit badge?');
  assert.equal(r.restore('Person 1'), 'ann alpha');
  assert.deepEqual(restorePlan({ op: 'earned_list', scout: 'Person 2', from: '2026-06-01' }, r.restore), { op: 'earned_list', scout: 'Riley', from: '2026-06-01' });
  assert.equal(maskForInterpret('Who still needs Tenderfoot 5a?').masked, 'Who still needs Tenderfoot 5a?');
});

test('mask: Scoutbook terms, item names from the records and group names stay; what was hidden is reported (held-out run, 2026-12-08)', () => {
  for (const q of ['Who needs to finish their Cyber Chip?', 'Who has no service hours in Scoutbook Plus this year?', 'Who is in the Flaming Arrows patrol?', 'Who is in the Bobcat Den?'])
    assert.equal(maskForInterpret(q).masked, q);
  assert.equal(maskForInterpret('Who has the Quokka Medal?', { badgeNames: ['Quokka Medal'] }).masked, 'Who has the Quokka Medal?', 'an item name in the records is kept');
  const r = maskForInterpret('Did Jordan Quist finish?');
  assert.equal(r.masked, 'Did Person 1 finish?');
  assert.deepEqual(r.hidden, [{ placeholder: 'Person 1', original: 'Jordan Quist' }]);
});

test('ranking/totals honour the status filter: awarded only vs all completed', () => {
  const all = runPlan({ op: 'ranking', of: 'merit_badge', order: 'most', by: 'item', limit: 5, status: 'completed' }, m);
  assert.match(all, /\*\*Most popular merit badge \(earned\): First Aid\*\*, 2 Scouts \(out of 3\)/);
  const aw = runPlan({ op: 'ranking', of: 'merit_badge', order: 'most', by: 'item', limit: 5, status: 'awarded' }, m);
  assert.match(aw, /\*\*Most popular merit badge \(awarded\): First Aid\*\*, 1 Scout \(out of 3\)/);
  assert.match(aw, /Counts only items that have been awarded/);
  assert.match(runPlan({ op: 'totals', of: 'merit_badge', from: null, to: null, status: 'awarded' }, m), /\*\*1 merit badge awarded\*\*/);
});

test('in_progress_list: awards by Scout skip finished and retired items; unsupported answers without troop data', () => {
  const csv = [HEAD,
    row('1', 'Ann', 'Alpha', 'Kayaking Award Award Requirements', '1', { date: '07/01/2026' }),
    row('1', 'Ann', 'Alpha', 'Kayaking Award Award Requirements', '2', { date: '07/02/2026', approved: 'False' }),
    row('1', 'Ann', 'Alpha', 'Snorkeling Award Award Requirements', '1'),
    row('1', 'Ann', 'Alpha', 'Awards', 'Snorkeling Award'),
    row('2', 'Ben', 'Bravo', 'Old Thing (Retired 6/1/2024) Award Requirements', '1'),
    row('2', 'Ben', 'Bravo', 'Cooking Merit Badge Requirements', '3a.', { date: '05/05/2026' }),
    ''].join('\n');
  const mm = buildModel(csv);
  const a = runPlan({ op: 'in_progress_list', of: 'award', scout: null, by: 'scout' }, mm);
  assert.match(a, /\*\*1 Scout has awards in progress \(1 in all\):\*\*/);
  assert.match(a, /\*\*Ann Alpha\*\* \(no Scouts BSA rank yet\):\n- Kayaking Award: req 1, 2, last 07\/02\/2026, 1 waiting for approval/);
  assert.ok(!/Snorkeling|Old Thing|Cooking/.test(a));
  const b = runPlan({ op: 'in_progress_list', of: null, scout: 'Ben', by: 'item' }, mm);
  assert.match(b, /- Cooking \(merit badge\): req 3, last 05\/05\/2026/);
  assert.match(runPlan({ op: 'unsupported', need: 'camping nights per Scout' }, null), /can't answer that kind of question yet/);
});
