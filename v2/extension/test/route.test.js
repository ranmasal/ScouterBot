import test from 'node:test';
import assert from 'node:assert/strict';
import { routeQuestion } from '../src/route.js';

test('no mode picker: troop, page and server questions are told apart automatically', () => {
  const kind = (q) => routeQuestion(q).kind;
  for (const q of ['Who still needs Tenderfoot 5a?', 'What does Alex Avery still need?', 'Who is ready for a board of review?', 'What needs to be awarded?']) assert.equal(kind(q), 'troop', q);
  for (const q of ['How many Scouts on this page are First Class?', 'Summarize this report', 'What is shown on my screen?', 'Which events on this calendar page need a permit?']) assert.equal(kind(q), 'page', q);
  for (const q of ['What are the eight points of Safe Swim Defense?', 'Give me game ideas for a patrol meeting', 'What is Tenderfoot 5a?', 'Who can sign off Tenderfoot requirements?', 'What does a Scout need for Tenderfoot?']) assert.equal(kind(q), 'server', q);
});

test('whole-troop questions route to the troop even without the interpreter', async () => {
  const { routeQuestion } = await import('../src/route.js');
  for (const q of ['Can you give me a progress report of the Troop and suggestions on how we can get the Scouts moving in Rank?', 'How are we doing for advancements?', "What's pending?", 'Who is close to their next rank?'])
    assert.equal(routeQuestion(q).kind, 'troop', q);
  for (const q of ['Can a 17-year-old drive to the campout?', 'What is Tenderfoot requirement 5a?']) assert.equal(routeQuestion(q).kind, 'server', q);
});

test("the leader's own I'm / I'll / I've are not masked as names", async () => {
  const { maskForInterpret } = await import('../src/advancement/mask.js');
  assert.equal(maskForInterpret("ensure I'm compliant", {}).masked, "ensure I'm compliant");
  assert.match(maskForInterpret("I'll ask Mr. Jones", {}).masked, /^I'll ask Mr\. Person 1$/);
});

test("award and badge words are not flagged as names by the typed-message check", async () => {
  const { createChatContext, checkTypedMessage } = await import('../src/privacy/index.js');
  const c = checkTypedMessage(createChatContext(), "Is the Totin Chip or Firem'n Chit required? Ask Mrs Garcia", []).candidates;
  assert.ok(!c.some((x) => /totin|chip|chit/i.test(x)), JSON.stringify(c));
  assert.ok(c.includes('Garcia'));
});
