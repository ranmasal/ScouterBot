import test from 'node:test';
import assert from 'node:assert/strict';
import { routeQuestion } from '../src/route.js';

test('no mode picker: troop, page and server questions are told apart automatically', () => {
  const kind = (q) => routeQuestion(q).kind;
  for (const q of ['Who still needs Tenderfoot 5a?', 'What does Alex Avery still need?', 'Who is ready for a board of review?', 'What needs to be awarded?']) assert.equal(kind(q), 'troop', q);
  for (const q of ['How many Scouts on this page are First Class?', 'Summarize this report', 'What is shown on my screen?', 'Which events on this calendar page need a permit?']) assert.equal(kind(q), 'page', q);
  for (const q of ['What are the eight points of Safe Swim Defense?', 'Give me game ideas for a patrol meeting', 'What is Tenderfoot 5a?', 'Who can sign off Tenderfoot requirements?', 'What does a Scout need for Tenderfoot?']) assert.equal(kind(q), 'server', q);
});
