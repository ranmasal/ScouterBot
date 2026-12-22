import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createLibrary } from '../src/library/db.js';
import { reportKind, parseMembers, parseActivities, badgeFor } from '../src/library/reports.js';
import { unitTools3 } from '../src/agent-loop.js';

// Made-up people and numbers; the layouts are Scoutbook's (docs/SCOUTBOOK-REPORTS.md).
const ADV_HEAD = 'BSA Member ID,First Name,Middle Name,Last Name,Advancement Type,Advancement,Version,Date Completed,Approved,Awarded,Marked Completed By,Marked Completed Date,Counselor Approved By,Counselor Approved Date,Leader Approved By,Leader Approved Date,Awarded By,Awarded Date';
const ADV = [ADV_HEAD, ...[['101', 'Alex', 'Avery'], ['102', 'Blake', 'Brown'], ['103', 'Casey', 'Clark']].map(([id, f, l]) => `${id},${f},,${l},Rank,Scout Rank,2022,1/5/2025,True,True,,,,,,1/6/2025,,2/1/2025`)].join('\n');
const MEM_HEAD = 'UserID,BSA Member ID,First Name,Last Name,Nickname,Suffix,School Grade,Swimming Classification,Swimming Classification Date,Unit Name,Unit Number,Date Joined,Den Type,Den Number,Patrol Name,OA Member,OA Election Date,OA Ordeal Date,OA Brotherhood Date,OA Vigil Date,OA Active';
const MEMBERS = [MEM_HEAD, '1,101,Alex,Avery,,,7,Swimmer,08/14/2026,Troop,1,03/01/2024,,,Fox Patrol,True,01/19/2026,03/07/2026,,,True', '1,101,Alex,Avery,,,7,Swimmer,08/14/2026,Troop,1,05/01/2025,,,Owl Patrol,True,,,,,True',
  '2,102,Blake,Brown,,,0,Nonswimmer,,Troop,1,,,,Owl Patrol,False,,,,,False', '9,999,Former,Scout,,,9,,,Troop,1,01/01/2020,,,Owl Patrol,False,,,,,False'].join('\n');
const act = (type, id, date, h = '', n = '', d = '', m = '', name = 'Trip') => `${type},${id},F,,L,${date},${date},${h},${n},${d},,${m},Troop 1,${name},Somewhere,A note about Dana Doe`;
const ACTIVITY = ['Activity Log Report', 'Log Type,BSA Member ID,First Name,Middle Name,Last Name,Start Date,End Date,Hours,Nights,Days,Frost Points,Miles,Unit,Name,Location,Notes',
  act('Camping Log', '101', '06/07/2025', '', '2', '3'), act('Camping Log', '101', '06/07/2025', '', '2', '3'), act('Camping Log', '101', '02/01/2026', '', '1', '2'), act('Service Log', '101', '03/01/2026', '4.5'), act('Conservation Service Log', '101', '04/01/2026', '3'),
  act('Hiking Log', '102', '05/01/2026', '', '', '', '6'), act('Service Log', '555', '03/01/2026', '99'), act('Rowing Log', '101', '03/01/2026', '1'), '* Some results may be incomplete.'].join('\n');
const MBIP = ['Generated: 12/17/2026', 'Merit Badge In-Progress Report', 'Member ID,Scout First,Scout Last,MBC,Rank,Location,Merit Badge,Requirements,', '101,Alex,Avery,Dana Doe,Scout,,Personal Mgmt. (2019),"No Requirements Complete,",', '102,Blake,Brown,,Scout,,Reptile and Amph. (2023),"1, 2,",', '102,Blake,Brown,,Scout,,Zzyzx (2023),"1,",'].join('\n');

const require = createRequire(import.meta.url);
async function library() {
  const mod = { exports: {} }, v = (n) => new URL(`../vendor/sqljs/${n}`, import.meta.url);
  new Function('module', 'exports', 'require', '__dirname', readFileSync(v('sql-wasm.js'), 'utf8'))(mod, mod.exports, require, '.');
  const lib = createLibrary(await mod.exports({ wasmBinary: readFileSync(v('sql-wasm.wasm')) }));
  lib.loadAdvancements(ADV);
  return lib;
}

test('each report is recognized by its header; others are not guessed', () => {
  assert.deepEqual([ADV, MEMBERS, ACTIVITY, MBIP, 'Payment Log Detail Report\nScout,Amount\n', 'UserID,BSA Member ID,Position\n'].map(reportKind), ['advancements', 'members', 'activities', 'in_progress', null, null]);
});

test('members: one row per Scout, two patrols both shown, earliest join date; grade 0 is "not entered"', () => {
  const m = parseMembers(MEMBERS);
  assert.equal(m.get('101').patrol, 'Fox Patrol / Owl Patrol');
  assert.equal(m.get('101').date_joined, '2024-03-01');
  assert.equal(m.get('102').grade, '');
});

test('activities: exact repeats are marked, not removed; unknown logs are named; no names, places or notes are kept', () => {
  const { rows, otherLogs } = parseActivities(ACTIVITY);
  assert.deepEqual(rows.map((r) => r.repeat), [0, 1, 0, 0, 0, 0, 0]);
  assert.deepEqual(otherLogs, ['Rowing Log']);
  assert.doesNotMatch(JSON.stringify(rows), /Dana|Somewhere|Trip/);
});

test('shortened badge names match the official list, or nothing', () => {
  assert.deepEqual(['Personal Mgmt. (2019)', 'Cit. in Comm. (2025)', 'Reptile and Amph. (2023)', 'Amer. Business (2019)', 'Emergency Prep. (2018)', 'Cit. (2025)', 'Zzyzx'].map(badgeFor),
    ['Personal Management', 'Citizenship in the Community', 'Reptile and Amphibian Study', 'American Business', 'Emergency Preparedness', null, null]);
});

test('the library joins every report on the member ID, counts who it left out, and starts badges Scoutbook calls Started', async () => {
  const lib = await library();
  const before = lib.select("SELECT status FROM item_progress WHERE scout = 'S1' AND item = 'Personal Management'").rows[0][0];
  assert.deepEqual(lib.loadReport('members', MEMBERS), { kind: 'members', used: 2, others: 1, problems: ['1 Scout(s) of the Advancements Export are not in this file'] });
  assert.deepEqual(lib.loadReport('activities', ACTIVITY), { kind: 'activities', used: 6, others: 1, problems: ['log types not read: Rowing Log'] });
  assert.deepEqual(lib.loadReport('in_progress', MBIP), { kind: 'in_progress', used: 2, others: 0, problems: ['badge not matched: Zzyzx (2023)'] });
  assert.deepEqual([before, lib.select("SELECT status FROM item_progress WHERE scout = 'S1' AND item = 'Personal Management'").rows[0][0]], ['not started', 'started']);
  lib.loadAdvancements(ADV);
  assert.ok(!lib.loaded.has('members'), 'a new export drops the others: codes may have moved');
});

test("unit check: a report in which nobody is this unit's Scout is refused and what was loaded stays (2026-12-18: the unit switch failed once)", async () => {
  const lib = await library();
  lib.loadReport('members', MEMBERS);
  const other = (csv) => csv.replace(/\b10([123])\b/g, '80$1'); // same layout, another unit's member IDs
  for (const [kind, csv] of [['members', MEMBERS], ['activities', ACTIVITY], ['in_progress', MBIP]]) {
    const r = lib.loadReport(kind, other(csv));
    assert.equal(r.wrongUnit, true, kind);
    assert.equal(r.used, 0, kind);
    assert.match(r.problems[0], /another unit's report; it was not used/, kind);
  }
  assert.equal(lib.select("SELECT COUNT(*) FROM members").rows[0][0], 2, 'the right file loaded earlier is kept');
  assert.equal(lib.select("SELECT COUNT(*) FROM item_progress WHERE status = 'started'").rows[0][0], 0, 'no badge started from the wrong file');
});

test('v3 tools: activity totals and roster details; without the report they say which one is needed and claim nothing', async () => {
  const lib = await library(), t = unitTools3(lib);
  assert.match(t.run('activity_totals', { measure: 'camping nights' }), /^Not run: this needs Scoutbook's Activity Log Export/);
  assert.match(t.run('troop_roster', { patrol: 'Fox' }), /^Not run: this needs Scoutbook's Scout\/Members Export/);
  assert.match(t.run('advancement_status', { item: 'Personal Management', status: 'not started' }), /unless the leader adds the Merit Badge In-Progress Report/);
  assert.equal(t.results.size, 1);
  lib.loadReport('activities', ACTIVITY);
  assert.match(t.run('activity_totals', { group_by: 'patrol' }), /needs Scoutbook's Scout\/Members Export/);
  lib.loadReport('members', MEMBERS);
  const rows = (n, a) => { t.run(n, a); return [...t.results.values()].pop().rows; };
  assert.deepEqual(rows('activity_totals', { measure: 'camping nights' }), [['S1', 'Scout', 5, 1], ['S2', 'Scout', 0, 0], ['S3', 'Scout', 0, 0]], 'repeats are counted, as Scoutbook does, and flagged; a Scout with nothing logged is shown');
  assert.deepEqual(rows('activity_totals', { measure: 'camping nights', from_date: '2026', at_least: 1 }), [['S1', 'Scout', 1, 0]]);
  assert.deepEqual(rows('activity_totals', { measure: 'service hours', scouts: 'S1' }), [['S1', 'Scout', 4.5, 0]], 'conservation hours are not added in');
  assert.deepEqual(rows('activity_totals', { measure: 'hiking miles', group_by: 'patrol', limit: 1 }), [['Owl Patrol', 1, 6, 0]]);
  assert.match(t.run('activity_totals', { measure: 'camping nights', from_date: 'last year' }), /^Not run: "last year" is not a date/);
  assert.deepEqual(rows('troop_roster', { patrol: 'owl' }).map((r) => r[0]), ['S1', 'S2']);
  assert.deepEqual(rows('troop_roster', { joined_to: '2024' }).map((r) => r[0]), ['S1']);
  assert.match(t.run('troop_roster', { show: 'swim' }), /Nonswimmer \(no test date\)/);
  // 2026-12-22 (leader: a pointed question gets a pointed answer): code and rank by default; filters bring their own column; the others are named, not dropped silently.
  const plain = t.run('troop_roster', {});
  assert.match(plain, /scout\tcurrent_rank\n/);
  assert.match(plain, /Columns not in this table \(add them with show\): working on, patrol, grade, date joined, swim, order of the arrow\./);
  assert.doesNotMatch(plain, /swim_level is what Scoutbook holds/, 'the swim caution only comes with the swim column');
  assert.match(t.run('troop_roster', { patrol: 'owl' }), /scout\tcurrent_rank\tpatrol\n/);
  assert.match(t.run('troop_roster', { missing: 'swim test' }), /\tswim_level\tswim_date\n/);
  assert.match(t.run('troop_roster', { show: 'grade, OA' }), /current_rank\tgrade\torder_of_the_arrow\toa_ordeal/);
  assert.doesNotMatch(t.run('troop_roster', { show: 'all' }), /Columns not in this table/);
  assert.match(t.run('troop_roster', { show: 'next rank' }), /scout\tcurrent_rank\tworking_on\n/);
  assert.match(t.run('troop_roster', { show: 'shoe size' }), /"shoe size" is not a column of this tool/);
  assert.match(t.run('troop_roster', { joined_to: '2024' }), /No Date Joined is entered in Scoutbook for S2, so they cannot be placed by date and are left out/);
  assert.match(t.run('troop_roster', { patrol: 'Bear' }), /no patrol matches "Bear"\. The patrols are: /);
});

test('v3 tools: "at most" and "missing" keep only the Scouts asked about (2026-12-18: whole roster placed for "none logged" and "no join date")', async () => {
  const lib = await library(), t = unitTools3(lib);
  lib.loadReport('members', MEMBERS); lib.loadReport('activities', ACTIVITY);
  const rows = (n, a) => { t.run(n, a); return [...t.results.values()].pop().rows.map((r) => r[0]); };
  assert.deepEqual(rows('activity_totals', { measure: 'service hours', at_most: 0 }), ['S2', 'S3']);
  assert.match(t.run('activity_totals', { measure: 'service hours', from_date: '2026', at_most: 0 }), /\(none logged\)/);
  assert.deepEqual(rows('activity_totals', { measure: 'camping nights', at_least: 1, at_most: 5 }), ['S1']);
  assert.match(t.run('activity_totals', { at_most: 0 }), /^Not run: at_least and at_most need a measure/);
  assert.deepEqual(rows('troop_roster', { missing: 'date joined' }), ['S2']);
  assert.deepEqual(rows('troop_roster', { missing: 'swim test' }), ['S2']);
  assert.match(t.run('troop_roster', { missing: 'shoe size' }), /^Not run: "shoe size" is not a field/);
});
