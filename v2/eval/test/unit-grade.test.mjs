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

test('null answers include wrong Scouts and a wrong number that is not an accepted one', () => {
  const rows = fake({ T: [['5']], A: [['6']] });
  const wrong = nullReplies({ check: 'number', truth: 'T', also_ok: 'A' }, rows, ALL).find(([n]) => n === 'wrong-number')[1];
  assert.match(wrong, /\b7\b/);
  assert.equal(oracleReply({ check: 'number', truth: 'T' }, rows), 'The answer is 5.');
});
