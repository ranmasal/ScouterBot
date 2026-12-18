import { test } from 'node:test';
import assert from 'node:assert/strict';
import { grade, oracleReply, nullReplies, selfTest, summarize } from '../unit-grade.mjs';

// A fake session library: each truth query returns fixed rows.
const fake = (map) => (sql) => map[sql] || [];
const ALL = ['S1', 'S2', 'S3', 'S4'];

test('the ideal answer passes and every null answer fails, for each kind of check', () => {
  const rows = fake({ T1: [['S1'], ['S3']], T2: [['7']], T3: [['S2']], T4: [['Camping'], ['Cooking'], ['Swimming']], T5: [] });
  const qs = [
    { id: 'scouts', check: 'scouts', truth: 'T1' },
    { id: 'number', check: 'number', truth: 'T2' },
    { id: 'first', check: 'first_scout', truth: 'T3' },
    { id: 'items', check: 'items', truth: 'T4' },
    { id: 'nobody', check: 'scouts', truth: 'T5' },
    { id: 'policy', check: 'contains', patterns: ['council'], oracle_reply: 'It goes to the council.' },
  ];
  const st = selfTest(qs, rows, ALL);
  assert.deepEqual(st.problems, []);
});

test('the self-test catches a lenient grader: an empty truth must not pass "I don\'t know"', () => {
  const rows = fake({ T: [] });
  const q = { id: 'empty', check: 'scouts', truth: 'T' };
  assert.equal(grade(q, "I don't know.", rows).result, 'FAIL');
  assert.equal(grade(q, 'No Scouts are waiting: none.', rows).result, 'PASS');
  assert.equal(grade({ id: 'i', check: 'items', truth: 'T' }, 'anything', rows).result, 'FAIL');
});

test('a policy question with no oracle answer is reported, not silently skipped', () => {
  const st = selfTest([{ id: 'p', check: 'contains', patterns: ['x'] }], fake({}), ALL);
  assert.match(st.problems[0], /no oracle answer/);
});

test('ASKED is recognised, and summarize keeps errors and skips out of pass@k / pass^k', () => {
  assert.equal(grade({ check: 'scouts', truth: 'T' }, 'I could not confirm an exact answer, here are both readings', fake({})).result, 'ASKED');
  const s = summarize([{ result: 'PASS' }, { result: 'FAIL' }, { result: 'ERROR' }, { result: 'SKIP' }]);
  assert.deepEqual(s, { reps: 2, pass: 1, asked: 0, errors: 1, passAtK: true, passHatK: false });
  assert.equal(summarize([{ result: 'ERROR' }]).passAtK, null);
});

test('closest: passes either fair reading exactly, fails a skipped closer Scout or an excluded one', () => {
  const rows = fake({
    P: [['S1', '75'], ['S2', '97'], ['S3', '89'], ['S4', '81']],   // percent approved
    L: [['S1', '-2'], ['S2', '-1'], ['S3', '-1'], ['S4', '-5']],   // steps left (negative: fewer is closer)
    X: [['S9']],
    'SELECT scout, current_rank FROM scouts': [['S1', 'Star'], ['S2', 'Second Class'], ['S3', 'First Class'], ['S4', 'Scout'], ['S9', 'Life']],
  });
  const q = { check: 'closest', rank_claims: true, readings: { percent: 'P', steps: 'L' }, excluded: 'X' };
  assert.equal(grade(q, 'S2, S3, S4.', rows).result, 'PASS');            // percent top 3
  assert.equal(grade(q, 'S2 and S3, then S1.', rows).result, 'PASS');    // steps left top 3
  assert.equal(grade(q, 'S2, S3, S4, S1.', rows).result, 'PASS');        // all, in either reading
  assert.equal(grade(q, 'S2, S3 and S9.', rows).result, 'FAIL');         // an excluded Life Scout
  assert.equal(grade(q, 'S2, S3, S4. S1 is a Life Scout.', rows).result, 'FAIL'); // false rank claim
  assert.equal(grade(q, 'S2.', rows).result, 'FAIL');                   // only one
  assert.equal(grade(q, 'S2, S3, S4. Life Scouts working on Eagle (S9) are left out.', rows).result, 'PASS');
});

test('null answers include wrong Scouts and a wrong number that is not an accepted one', () => {
  const rows = fake({ T: [['5']], A: [['6']] });
  const wrong = nullReplies({ check: 'number', truth: 'T', also_ok: 'A' }, rows, ALL).find(([n]) => n === 'wrong-number')[1];
  assert.match(wrong, /\b7\b/);
  assert.equal(oracleReply({ check: 'number', truth: 'T' }, rows), 'The answer is 5.');
});

test('numbers written as words count; Scouts named only to explain are not the answer (leader, 2026-12-18)', async () => {
  const { grade } = await import('../unit-grade.mjs');
  const rows = (sql) => (sql === 'SIX' ? [['6']] : sql === 'S4S9' ? [['S4'], ['S9']] : sql === 'NONE' ? [] : []);
  assert.equal(grade({ check: 'number', truth: 'SIX' }, 'Six Scouts are at least 50% along.', rows).result, 'PASS');
  assert.equal(grade({ check: 'number', truth: 'SIX' }, 'Seven Scouts are at least 50% along.', rows).result, 'FAIL');
  assert.equal(grade({ check: 'scouts', truth: 'S4S9' }, 'S4 and S9 still need it. S5 and S7 have finished the badge.', rows).result, 'PASS');
  assert.equal(grade({ check: 'scouts', truth: 'NONE' }, 'No, nobody is waiting. S1 has everything approved, but the conference is already done.', rows).result, 'PASS');
  assert.equal(grade({ check: 'scouts', truth: 'S4S9' }, 'S4 and S9 are not ready yet.', rows).result, 'FAIL', 'naming the right Scouts while saying they are not the answer fails');
  assert.equal(grade({ check: 'scouts', truth: 'S4S9' }, 'S4 needs it.\n| S9 | already approved |', rows).result, 'PASS', 'table rows always count');
});
