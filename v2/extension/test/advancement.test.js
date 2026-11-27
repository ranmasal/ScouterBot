import test from 'node:test';
import assert from 'node:assert/strict';
import { parseCsv } from '../src/advancement/csv.js';
import { buildModel, ExportFormatError, rankRequirementStatus, rankStatus, meritBadgeStatus } from '../src/advancement/model.js';
import { parseAdvancementQuestion, answerAdvancement, resolveBadge } from '../src/advancement/query.js';
import { isAllowedExportUrl, looksLikeAdvancementExport } from '../src/advancement/pull.js';

// Same header as the real Scoutbook Plus "Advancements Export" (note the leading spaces). All people are made up.
const HEAD = 'BSA Member ID, First Name, Middle Name, Last Name, Advancement Type, Advancement, Version, Date Completed, Approved, Awarded, Marked Completed By, Marked Completed Date, Counselor Approved By, Counselor Approved Date, Leader Approved By, Leader Approved Date, Awarded By, Awarded Date ';
const row = (id, first, last, type, adv, { version = '2022', approved = 'True', date = '01/02/2026' } = {}) =>
  [id, first, '', last, type, adv, version, date, approved, 'False', '', '', '', '', '', '', '', ''].map((v) => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v)).join(',');
const CSV = [
  HEAD,
  row('1001', 'Alex', 'Avery', 'Tenderfoot Rank Requirements', '5a'),            // has 5a
  row('1002', 'Blake', 'Brooks', 'Tenderfoot Rank Requirements', '4a'),          // needs 5a
  row('1003', 'Casey', 'Cole', 'Rank', 'Star Scout Rank'),                       // above Tenderfoot: done via rank
  row('1003', 'Casey', 'Cole', 'Merit Badges', 'First Aid MB'),
  row('1004', 'Drew', 'Diaz', 'Tenderfoot Rank Requirements', '5a', { approved: 'False', date: '03/04/2026' }), // unapproved
  row('1005', 'Emery', "O'Neil, Jr", 'Scout Rank Requirements', '1a'),           // needs 5a; name has comma + quote
  row('1001', 'Alex', 'Avery', 'First Aid Merit Badge Requirements', '5a.', { version: '2021' }),
  '',
].join('\r\n');

test('CSV reader handles quotes, commas, CRLF and a trailing blank line', () => {
  const rows = parseCsv('a,"b, c","d ""e"""\r\n1,2,3\r\n');
  assert.deepEqual(rows, [['a', 'b, c', 'd "e"'], ['1', '2', '3']]);
});

test('model: one Scout per member id, highest rank, badges, requirement numbers normalised', () => {
  const m = buildModel(CSV);
  assert.equal(m.scouts.length, 5);
  assert.equal(m.scouts.find((s) => s.id === '1003').rankIndex, 4); // Star
  assert.equal(m.scouts.find((s) => s.id === '1005').last, "O'Neil, Jr");
  assert.equal(m.meritBadges.get('first aid'), 'First Aid');
  assert.ok(m.scouts.find((s) => s.id === '1001').items.some((i) => i.req === '5a' && i.type.startsWith('First Aid')));
});

test('model: a file that is not the advancement export is rejected', () => {
  assert.throws(() => buildModel('Name,Rank\nA,B\n'), ExportFormatError);
});

test('rank requirement: rank holders count as done, unapproved is separate, the rest need it', () => {
  const r = rankRequirementStatus(buildModel(CSV), 1, '5a');
  assert.deepEqual(r.need.map((e) => e.s.id).sort(), ['1002', '1005']);
  assert.deepEqual(r.unapproved.map((e) => e.s.id), ['1004']);
  assert.deepEqual(r.done.map((e) => e.s.id).sort(), ['1001', '1003']);
});

test('rank and merit badge status', () => {
  const m = buildModel(CSV);
  assert.deepEqual(rankStatus(m, 1).has.map((e) => e.s.id), ['1003']);
  assert.deepEqual(meritBadgeStatus(m, 'first aid').has.map((e) => e.s.id), ['1003']);
  assert.equal(resolveBadge(m, 'first aid MB'), 'first aid');
  assert.equal(resolveBadge(m, 'Basket Weaving'), null);
});

test('routing: questions about which Scouts have/need something are troop questions', () => {
  const cases = {
    'Who still needs Tenderfoot 5a?': { kind: 'rankReq', want: 'need', rankIdx: 1, req: '5a' },
    'How many Scouts need Tenderfoot requirement 5a': { kind: 'rankReq', want: 'need', rankIdx: 1, req: '5a' },
    'Which Scouts have not earned First Class?': { kind: 'rank', want: 'need', rankIdx: 3 },
    'Who has earned the First Aid merit badge?': { kind: 'mb', want: 'has', mbName: 'First Aid' },
    'list scouts who need 2nd class': { kind: 'rank', want: 'need', rankIdx: 2 },
    'Who has Scout rank 1a done?': { kind: 'rankReq', want: 'has', rankIdx: 0, req: '1a' },
  };
  for (const [q, want] of Object.entries(cases)) assert.deepEqual(parseAdvancementQuestion(q), want, q);
});

test('routing: policy questions stay with the server', () => {
  for (const q of ['What are the requirements for Tenderfoot?', 'What is Tenderfoot 5a?', 'Can a Scout earn Star without Life?',
    'How many hours of service for Star?', 'Who can sign off Tenderfoot requirements?', 'Who may approve merit badge requirements?',
    'Who needs to be present at a board of review for Eagle?', 'What are the eight points of Safe Swim Defense?']) {
    assert.equal(parseAdvancementQuestion(q), null, q);
  }
  // In "My troop" mode the people check is skipped, but something to look up is still required.
  assert.deepEqual(parseAdvancementQuestion('Tenderfoot 5a', { force: true }), { kind: 'rankReq', want: 'need', rankIdx: 1, req: '5a' });
  assert.equal(parseAdvancementQuestion('hello there', { force: true }), null);
});

test('answer: counts, names, current rank, unapproved group, and the local-only note', () => {
  const m = buildModel(CSV);
  const a = answerAdvancement(parseAdvancementQuestion('Who still needs Tenderfoot 5a?'), m, { unit: 'Troop 9999', pulledAt: new Date('2026-11-27T15:00:00Z') });
  assert.equal(typeof a, 'string');
  assert.match(a, /\*\*2 Scouts still need Tenderfoot 5a\*\* \(out of 5\)/);
  assert.match(a, /- Blake Brooks \(no Scouts BSA rank yet\)/);
  assert.match(a, /- Emery O'Neil, Jr/);
  assert.match(a, /Drew Diaz .*not yet leader-approved/);
  assert.match(a, /nothing was sent to the ScouterBot server/);
  assert.match(a, /Troop 9999/);
  assert.ok(!a.includes('\\'), 'no backslash escapes (the renderer does not support them)');
});

test('answer: unknown requirement or badge says so instead of listing everyone', () => {
  const m = buildModel(CSV);
  assert.ok(answerAdvancement({ kind: 'rankReq', want: 'need', rankIdx: 1, req: '9z' }, m).notFound);
  assert.ok(answerAdvancement({ kind: 'mb', want: 'need', mbName: 'Basket Weaving' }, m).notFound);
});

test('export address allow-list and CSV sniffing', () => {
  assert.ok(isAllowedExportUrl('https://reportspd.scouting.org/advancements/webscript/output/sbreports.aspx?method=ExecuteContainerAPI&container=SBReportBuilderOutput&api=x&OrganizationGUID=y&ApplicationType=SBL'));
  for (const bad of ['http://reportspd.scouting.org/advancements/webscript/output/sbreports.aspx?method=ExecuteContainerAPI',
    'https://evil.example/sbreports.aspx?method=ExecuteContainerAPI', 'https://reportspd.scouting.org.evil.example/x/sbreports.aspx?method=ExecuteContainerAPI',
    'https://reportspd.scouting.org/advancements/other.aspx?method=ExecuteContainerAPI', 'javascript:alert(1)', '', null]) {
    assert.equal(isAllowedExportUrl(bad), false, String(bad));
  }
  assert.ok(looksLikeAdvancementExport(CSV));
  assert.ok(!looksLikeAdvancementExport('<!DOCTYPE html><html>Login</html>'));
});
