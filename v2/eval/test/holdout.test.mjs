// Made-up questions and people; the layout is the leader's (2026-12-24).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bankOf, parseHoldout } from '../holdout.mjs';

const file = `OLD BANK
Q: Old one?
A: Alex Avery

Q: Old two?
A: 3

NEW BANK
Counting things
Q: How many?

A: Four of them,
and here is why.

Q: Which ones
came late?

A: nobody

Trick questions - part 2
Q: Is it so?

A: No.
`;

test('banks, sections and answers over several lines are kept apart', () => {
  const items = parseHoldout(file);
  assert.deepEqual(items.map((x) => [x.bank, x.section, x.heading, x.q, x.a]), [
    ['old', 0, '', 'Old one?', 'Alex Avery'],
    ['old', 0, '', 'Old two?', '3'],
    ['new', 1, 'Counting things', 'How many?', 'Four of them, and here is why.'],
    ['new', 1, 'Counting things', 'Which ones came late?', 'nobody'],
    ['new', 2, 'Trick questions - part 2', 'Is it so?', 'No.'],
  ]);
  assert.deepEqual(bankOf(items, 'new').map((x) => x.id), ['H101', 'H102', 'H103']);
  assert.deepEqual(bankOf(items, 'old').map((x) => x.id), ['H1', 'H2']);
  assert.throws(() => bankOf(items), /say which/);
});

test('a file without banks still works', () => {
  const items = parseHoldout('Q: One?\nA: Blake Brown\n\nQ: Two?\nA: 7\n');
  assert.deepEqual(bankOf(items).map((x) => [x.id, x.q, x.a]), [['H1', 'One?', 'Blake Brown'], ['H2', 'Two?', '7']]);
});
