import { test } from 'node:test';
import assert from 'node:assert/strict';
import { colIndex, countRows, countBy, countContaining, countWhere, buildFacts, factsForQuestion } from '../src/privacy/index.js';

const T = { headers: ['Scout', 'Rank', 'Patrol'], rows: [['A', 'Star', 'Eagle'], ['B', 'Star', 'Owl'], ['C', 'Life', 'Owl'], ['D', '', 'Owl'], ['E', 'star ', 'Fox']] };

test('colIndex', () => {
  assert.equal(colIndex(T, 'rank'), 1); assert.equal(colIndex(T, 'pat'), 2); assert.equal(colIndex(T, /^sc/i), 0); assert.equal(colIndex(T, 2), 2); assert.equal(colIndex(T, 'zzz'), -1); assert.equal(colIndex(T, 9), -1);
});
test('countRows / countBy', () => {
  assert.equal(countRows(T), 5);
  assert.deepEqual(countBy(T, 'Patrol'), { Eagle: 1, Owl: 3, Fox: 1 });
  assert.equal(countBy(T, 'Rank')['(blank)'], 1);
  assert.deepEqual(countBy(T, 'nope'), {});
});
test('countContaining', () => {
  assert.equal(countContaining(T, 'owl'), 3);
  assert.equal(countContaining(T, 'eagle', { column: 'Rank' }), 0);
  assert.equal(countContaining(T, 'star', { column: 'Rank' }), 3);
  assert.equal(countContaining(T, ''), 0);
  assert.equal(countContaining(T, 'x', { column: 'nope' }), 0);
});
test('countWhere is exact, case/space-insensitive', () => {
  assert.equal(countWhere(T, 'Rank', 'STAR'), 3);
  assert.equal(countWhere(T, 'Rank', 'Sta'), 0);
  assert.equal(countWhere(T, 'nope', 'x'), 0);
});
test('accent-insensitive', () => {
  assert.equal(countWhere({ headers: ['City'], rows: [['São Paulo']] }, 'City', 'sao paulo'), 1);
});
test('buildFacts skips name/sensitive columns and high-cardinality columns', () => {
  const f = buildFacts([{ headers: ['Name', 'Email', 'Rank', 'Notes'], rows: [['a', 'a@x', 'Star', '1'], ['b', 'b@x', 'Star', '2'], ['c', 'c@x', 'Life', '3']] }]);
  assert.equal(f['table1: Rank = Star'], 2);
  assert.equal(f['table1: total rows'], 3);
  assert.ok(!Object.keys(f).some((k) => /Name|Email|Notes/.test(k)));
});
test('factsForQuestion: values mentioned in question', () => {
  const f = factsForQuestion('How many scouts are in Owl patrol?', [T]);
  assert.equal(f['table1: Patrol = Owl'], 3);
});
test('factsForQuestion: column named gives distribution; quoted terms count rows', () => {
  const f = factsForQuestion('Show rank breakdown and rows with "fox"', [T]);
  assert.equal(f['table1: Rank = Life'], 1);
  assert.equal(f['table1: rows containing "fox"'], 1);
});
test('buildFacts respects maxFacts', () => {
  const rows = Array.from({ length: 10 }, (_, i) => [String(i % 5), String(i % 3)]);
  assert.ok(Object.keys(buildFacts([{ headers: ['A', 'B'], rows }], { maxFacts: 4 })).length <= 4);
});
