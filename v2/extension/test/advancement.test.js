import test from 'node:test';
import assert from 'node:assert/strict';
import { parseCsv } from '../src/advancement/csv.js';
import { buildModel, ExportFormatError, rankRequirementStatus, rankStatus, meritBadgeStatus } from '../src/advancement/model.js';
import { parseAdvancementQuestion, answerAdvancement, resolveBadge } from '../src/advancement/query.js';
import { isAllowedExportUrl, looksLikeAdvancementExport } from '../src/advancement/pull.js';

// Same header as the real Scoutbook Plus "Advancements Export" (note the leading spaces). All people are made up.
const HEAD = 'BSA Member ID, First Name, Middle Name, Last Name, Advancement Type, Advancement, Version, Date Completed, Approved, Awarded, Marked Completed By, Marked Completed Date, Counselor Approved By, Counselor Approved Date, Leader Approved By, Leader Approved Date, Awarded By, Awarded Date ';
const row = (id, first, last, type, adv, { version = '2022', approved = 'True', date = '01/02/2026', awarded = 'False' } = {}) =>
  [id, first, '', last, type, adv, version, date, approved, awarded, '', '', '', '', '', '', '', ''].map((v) => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v)).join(',');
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

// ---- Court of Honor list, one Scout's view, review readiness ----
import { RANK_REQS } from '../src/advancement/rank-reqs.js';
const TF = RANK_REQS['Tenderfoot Rank Requirements'].reqs;
const ready = TF.filter((q) => !/scoutmaster conference|board of review/i.test(q.short)).map((q) => row('2001', 'Riley', 'Ready', 'Tenderfoot Rank Requirements', q.n));
const close = TF.filter((q) => !/scoutmaster conference|board of review/i.test(q.short)).slice(1).map((q) => row('2002', 'Corey', 'Close', 'Tenderfoot Rank Requirements', q.n));
const CSV2 = [HEAD,
  row('2001', 'Riley', 'Ready', 'Rank', 'Scout Rank', { awarded: 'True' }), ...ready,
  row('2002', 'Corey', 'Close', 'Rank', 'Scout Rank'), ...close,
  row('2003', 'Avery', 'Badge', 'Merit Badges', 'Camping MB'),
  row('2003', 'Avery', 'Badge', 'Merit Badges', 'Cooking MB', { awarded: 'True' }),
  row('2004', 'Jordan', 'Lee', 'Merit Badges', 'Camping MB', { approved: 'False' }),
  ''].join('\r\n');

test('needs awarding: approved and not awarded, grouped by item; unapproved and awarded items excluded', () => {
  const a = answerAdvancement({ kind: 'awarding' }, buildModel(CSV2));
  assert.match(a, /\*\*2 items are approved but not yet awarded\*\*/);
  assert.match(a, /\*\*Ranks\*\*\n- Scout Rank × 1: Corey Close/);
  assert.match(a, /\*\*Merit badges\*\*\n- Camping × 1: Avery Badge/);
  assert.ok(!/Cooking|Jordan Lee/.test(a));
});

test('review readiness: only SMC/BOR left is "ready"; one other requirement left is "close"', () => {
  const a = answerAdvancement({ kind: 'ready' }, buildModel(CSV2));
  assert.match(a, /- Riley Ready: Tenderfoot \(needs Scoutmaster conference and Board of review\)/);
  assert.match(a, /Close \(1–2 other requirements left\):\*\*\n- Corey Close: Tenderfoot, needs 1a /);
});

test("one Scout's view: remaining requirements for the next rank (or a named rank); unknown and ambiguous names", () => {
  const m = buildModel(CSV2);
  const a = answerAdvancement(parseAdvancementQuestion('What does Corey Close still need?'), m);
  assert.match(a, /\*\*Corey Close \(current rank: Scout\) has 3 requirements left for Tenderfoot\*\* \(2022 requirements\)/);
  assert.match(a, /- 1a: /);
  assert.match(answerAdvancement(parseAdvancementQuestion('What does Riley need for Second Class?'), m), /left for Second Class/);
  assert.ok(answerAdvancement(parseAdvancementQuestion('What does Pat Nobody still need?'), m).notFound);
});

test('routing for the new kinds, and lookalike policy questions are left alone', () => {
  assert.deepEqual(parseAdvancementQuestion('What needs to be awarded at the next court of honor?'), { kind: 'awarding' });
  assert.deepEqual(parseAdvancementQuestion('What do we need to buy for the court of honor?'), { kind: 'awarding' });
  assert.deepEqual(parseAdvancementQuestion('Who is ready for a board of review?'), { kind: 'ready' });
  assert.deepEqual(parseAdvancementQuestion('What does Corey Close still need for First Class?'), { kind: 'scout', nameText: 'Corey Close', rankIdx: 3 });
  for (const q of ['What does a Scout need for Tenderfoot?', 'What is a court of honor?', 'What does the Scoutmaster need to sign?',
    'What does my troop need for a campout?', 'How is a board of review conducted?']) assert.equal(parseAdvancementQuestion(q), null, q);
});

// Badge status: unfinished work, plus every completed Scout by status (awarded / approved not awarded / waiting approval).
const BADGE_CSV = [HEAD,
  row('3001', 'Sam', 'Started', 'American Heritage Merit Badge Requirements', '1(a)'),
  row('3001', 'Sam', 'Started', 'American Heritage Merit Badge Requirements', '2(b)', { approved: 'False', date: '05/06/2026' }),
  row('3001', 'Sam', 'Started', 'American Heritage Merit Badge Requirements', '3'),
  row('3001', 'Sam', 'Started', 'American Heritage Merit Badge Requirements', '5a.'),
  row('3002', 'Ann', 'Awarded', 'Merit Badges', 'American Heritage MB', { awarded: 'True' }),
  row('3003', 'Abe', 'Approved', 'Merit Badges', 'American Heritage MB'),
  row('3004', 'Wes', 'Waiting', 'Merit Badges', 'American Heritage MB', { approved: 'False', date: '09/01/2026' }),
  row('3005', 'Nora', 'None', 'Scout Rank Requirements', '1a'),
  ''].join('\r\n');

test('merit badge "unfinished/outstanding requirements": unfinished work first, then completed Scouts by status; no "not started" count', () => {
  const i = parseAdvancementQuestion('How many Scouts have outstanding requirements for the American Heritage Merit Badge?');
  assert.deepEqual(i, { kind: 'mb', want: 'partial', mbName: 'American Heritage' });
  const a = answerAdvancement(i, buildModel(BADGE_CSV));
  assert.match(a, /\*\*1 Scout has unfinished requirements for the American Heritage merit badge:\*\*\n- Sam Started: work recorded on requirements 1–3, 5 \(last 05\/06\/2026; 1 of 4 parts waiting for leader approval\)/);
  assert.match(a, /\*\*3 Scouts have completed it:\*\*/);
  assert.match(a, /- \*\*Awarded\*\* \(1\): Ann Awarded/);
  assert.match(a, /- \*\*Approved, not yet awarded\*\* \(1\): Abe Approved/);
  assert.match(a, /- \*\*Marked complete, waiting for leader approval\*\* \(1\): Wes Waiting \(marked 09\/01\/2026\)/);
  assert.ok(!/not started/i.test(a), 'does not pad the answer with a not-started count');
});

test('merit badge "who has earned": completed Scouts by status, then who is still working on it', () => {
  const a = answerAdvancement(parseAdvancementQuestion('Who has earned the American Heritage merit badge?'), buildModel(BADGE_CSV));
  assert.match(a, /^\*\*3 Scouts have completed the American Heritage merit badge:\*\*/);
  assert.match(a, /\*\*Still working on it \(1\):\*\*\n- Sam Started/);
  const none = answerAdvancement(parseAdvancementQuestion('How many Scouts have unfinished requirements for the American Heritage Merit Badge?'),
    buildModel([HEAD, row('3002', 'Ann', 'Awarded', 'Merit Badges', 'American Heritage MB', { awarded: 'True' }), ''].join('\r\n')));
  assert.match(none, /^\*\*No Scout has unfinished requirements for the American Heritage merit badge\.\*\*\n\n\*\*1 Scout has completed it:\*\*\n- \*\*Awarded\*\* \(1\): Ann Awarded/);
});

test('troop-wide merit badge summaries: most popular (with ties), top Scouts, totals; national questions are not troop questions', () => {
  const csv = [HEAD,
    row('4001', 'Ann', 'A', 'Merit Badges', 'First Aid MB'), row('4001', 'Ann', 'A', 'Merit Badges', 'Camping MB'), row('4001', 'Ann', 'A', 'Merit Badges', 'Cooking MB'),
    row('4002', 'Ben', 'B', 'Merit Badges', 'First Aid MB'), row('4002', 'Ben', 'B', 'Merit Badges', 'Camping MB'),
    row('4003', 'Cal', 'C', 'Merit Badges', 'First Aid MB', { approved: 'False' }),
    row('4004', 'Dee', 'D', 'Scout Rank Requirements', '1a'),
    ''].join('\r\n');
  const m = buildModel(csv);
  const q = (t) => parseAdvancementQuestion(t);
  assert.deepEqual(q('What is the most popular merit badge earned for the Troop?'), { kind: 'mbSummary', view: 'badges' });
  assert.deepEqual(q('Which Scout has the most merit badges?'), { kind: 'mbSummary', view: 'scouts' });
  assert.deepEqual(q('How many merit badges has the troop earned?'), { kind: 'mbSummary', view: 'total' });
  assert.deepEqual(q('What are the least popular merit badges?'), { kind: 'mbSummary', view: 'least' });
  assert.equal(q('What is the most popular merit badge nationwide?'), null);
  assert.equal(q('How many merit badges are required for Eagle?'), null);
  assert.match(answerAdvancement(q('What is the most popular merit badge earned for the Troop?'), m), /\*\*Most popular merit badge: First Aid\*\*, earned by 3 Scouts \(out of 4\)/);
  assert.match(answerAdvancement(q('Which Scout has the most merit badges?'), m), /\*\*Ann A has the most merit badges: 3\.\*\*/);
  assert.match(answerAdvancement(q('How many merit badges has the troop earned?'), m), /\*\*The unit has 6 merit badges earned\*\*, across 3 different badges, by 3 Scouts \(out of 4\)/);
  assert.match(answerAdvancement(q('What are the least popular merit badges?'), m), /\*\*Least-earned merit badge: Cooking\*\* \(1 Scout\)/);
});
