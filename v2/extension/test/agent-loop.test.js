import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runAgentLoop, describeRound, unitLibraryTool, unitTools3 } from '../src/agent-loop.js';

const toolRound = (id, name, args, neurons = 10) => ({
  added: [{ role: 'assistant', content: '', tool_calls: [{ id, function: { name, arguments: JSON.stringify(args) } }] }],
  toolCalls: [{ id, name, arguments: JSON.stringify(args) }], sources: [], neurons,
});

test('runs browser tools between rounds and returns the reply, the trace and the neurons', async () => {
  const posted = [];
  const answers = [toolRound('c1', 'query_unit_data_checked', { interpretation: 'who', sql_a: 'x', sql_b: 'y' }), { reply: 'S1 and S2.', added: [{ role: 'assistant', content: 'S1 and S2.' }], sources: [{ id: 1 }], neurons: 25 }];
  const out = await runAgentLoop({
    post: async (body) => { posted.push(body); return answers.shift(); },
    messages: [{ role: 'user', content: 'who?' }],
    runTool: async (call, args) => `CHECK: AGREE for ${call.name} ${args.interpretation}`,
  });
  assert.equal(out.reply, 'S1 and S2.');
  assert.equal(out.neurons, 35);
  assert.equal(out.rounds, 2);
  assert.deepEqual(out.sources, [{ id: 1 }]);
  assert.equal(out.trace[0].results[0].content, 'CHECK: AGREE for query_unit_data_checked who');
  const last = posted[1].messages.at(-1);
  assert.deepEqual([last.role, last.tool_call_id, last.content], ['tool', 'c1', 'CHECK: AGREE for query_unit_data_checked who']);
});

test('stops after the round limit instead of looping forever, and says neurons are unknown if not reported', async () => {
  const out = await runAgentLoop({ post: async () => ({ ...toolRound('c', 'query_unit_data', { sql: 'SELECT 1' }), neurons: undefined }), messages: [{ role: 'user', content: 'q' }], runTool: async () => 'r', rounds: 3 });
  assert.equal(out.exhausted, true);
  assert.equal(out.reply, null);
  assert.equal(out.neurons, null);
  assert.equal(out.trace.length, 3);
});

test('beforeRound can stop the question or replace the conversation (leader chose to leave out old turns)', async () => {
  const stopped = await runAgentLoop({ post: async () => assert.fail('must not post'), messages: [], runTool: async () => '', beforeRound: async () => ({ stop: 'new chat' }) });
  assert.equal(stopped.stopped, 'new chat');
  let seen;
  await runAgentLoop({ post: async (b) => { seen = b.messages; return { reply: 'ok' }; }, messages: [{ role: 'user', content: 'old' }, { role: 'user', content: 'new' }], runTool: async () => '', beforeRound: async (m) => ({ messages: m.slice(1) }) });
  assert.deepEqual(seen.map((m) => m.content), ['new']);
});

test('v3 tools: results are numbered and kept whole; the reply marker becomes the table, unknown markers stay', () => {
  const rows = [['S1', 'Star', 'Life', 6, 0, 2, 75, 'scoutmaster conference'], ['S3', 'First Class', 'Star', 8, 0, 1, 89, 'board of review']];
  const lib = {
    select: () => ({ columns: ['scout', 'current_rank', 'working_on', 'approved', 'awaiting_approval', 'steps_left', 'percent_approved', 'next_step'], rows }),
    query: () => '1 row(s)\nn\n7',
  };
  const t = unitTools3(lib);
  const text = t.run('rank_progress', { order_by: 'steps left' });
  assert.match(text, /^RESULT 1: Progress toward next rank; Scouts of every rank, Eagle included \(2 row\(s\)\)/, 'the title says who the result covers');
  assert.match(text, /put \[\[result 1\]\]/);
  assert.match(t.run('query_unit_data', { sql: 'SELECT 7 AS n' }), /Looked around only/, 'one raw query is not a fact the leader is shown');
  assert.match(t.run('query_unit_data', { sql_a: 'SELECT 7 AS n', sql_b: 'select  7 as n;' }), /sql_b is the same query as sql_a/, 'the same query twice checks nothing');
  assert.match(t.run('query_unit_data', { sql_a: 'SELECT 7 AS n', sql_b: 'SELECT 3 + 4 AS n' }), /^RESULT 2: worked out from the raw records \(checked two ways\)/);
  const split = unitTools3({ select: lib.select, query: (sql) => (/seven/.test(sql) ? '1 row(s)\nn\n7' : '1 row(s)\nn\n8') });
  const dis = split.run('query_unit_data', { sql_a: 'SELECT 7 AS seven', sql_b: 'SELECT 8 AS eight' });
  assert.match(dis, /CHECK: DISAGREE/);
  assert.doesNotMatch(dis, /RESULT \d/, 'two queries that disagree give nothing to place');
  assert.equal(split.results.size, 0);
  assert.equal(t.run('read_current_page', {}), null);
  const placed = t.place('How I read it.\n[[result 1]]\nAlso [[result 9]].');
  assert.match(placed, /\| scout \| current rank \| working on \|/);
  assert.match(placed, /\| S1 \| Star \| Life \| 6 \| 0 \| 2 \| 75 \| scoutmaster conference \|/);
  assert.match(placed, /\[\[result 9\]\]/, 'a marker with no result is left visible, not silently dropped');
});

test('v3 tools: an empty result says which setting emptied it; long results are capped for the model, never for the leader', () => {
  const cols = ['scout', 'current_rank', 'working_on', 'approved', 'awaiting_approval', 'steps_left', 'percent_approved', 'next_step'];
  const one = [['S1', 'Star', 'Life', 6, 0, 1, 90, 'scoutmaster conference']];
  const lib = { select: (sql) => ({ columns: cols, rows: /NOT IN/.test(sql) ? [] : one }) };
  const t = unitTools3(lib);
  const text = t.run('rank_progress', { next_step: 'scoutmaster conference', exclude_current_rank: 'Star' });
  assert.match(text, /^RESULT 1: .*every rank except Star \(0 row\(s\)\)/);
  assert.match(text, /without exclude_current_rank \("Star"\): 1 row\(s\)/);
  assert.match(text, /without next_step \("scoutmaster conference"\): 0 row\(s\)/);
  // Leaving out every rank can match no Scout: refused, with no result number to place (core run 2026-12-11).
  const all = t.run('rank_progress', { next_step: 'scoutmaster conference', exclude_current_rank: 'Scout, Tenderfoot, Second Class, First Class, Star, Life, Eagle' });
  assert.match(all, /^Not run: exclude_current_rank lists every rank/);
  assert.equal(t.results.size, 1);
  assert.match(t.run('troop_roster', {}), /^RESULT 2:/, 'the refused call used no result number');
  // Several statuses at once are their union; an unknown one in the list is still refused.
  const seen = [];
  const multi = unitTools3({ select: (sql, params) => { seen.push(params); return /DISTINCT category, item/.test(sql) ? { columns: ['category', 'item'], rows: [['award', "Totin' Chip"]] } : { columns: ['scout'], rows: [['S1']] }; } });
  assert.doesNotMatch(multi.run('advancement_status', { item: "Totin' Chip", status: 'not started, awaiting approval' }), /Unknown status/);
  assert.deepEqual(seen.at(-1).slice(1), ['not started', 'completed', 'counselor approved']);
  multi.run('advancement_status', { item: "Totin' Chip", status: 'started or completed' });
  assert.deepEqual(seen.at(-1).slice(1), ['started', 'completed']);
  assert.match(multi.run('advancement_status', { item: "Totin' Chip", status: 'not started, almost' }), /Unknown status "not started, almost"/);
  const wide = Array.from({ length: 40 }, (_, i) => [`S${i + 1}`, 'Scout', 'x'.repeat(1000)]);
  const big = unitTools3({ select: () => ({ columns: ['scout', 'current_rank', 'which'], rows: wide }) });
  const out = big.run('advancement_status', { category: 'merit badge' });
  assert.ok(out.length < 14000, `model text capped (${out.length} chars)`);
  assert.match(out, /more row\(s\) are in the leader's table/);
  assert.equal(big.results.get(1).rows.length, 40, 'the leader\'s table keeps every row');
});

test('v3 tools: the roster narrows by rank; advancement_status takes several items, every category and "at least N of them" (held-out run, 2026-12-08)', () => {
  const seen = [];
  const lib = { select: (sql, params) => { seen.push([sql, params]); return /DISTINCT category, item/.test(sql) ? { columns: ['category', 'item'], rows: [['merit_badge', 'Swimming'], ['merit_badge', 'Hiking']] } : /eagle_required IS NULL/.test(sql) ? { columns: ['item'], rows: [['Citizenship in Society']] } : { columns: ['scout', 'current_rank', 'items', 'which'], rows: [['S1', 'Star', 2, 'x']] }; } };
  const t = unitTools3(lib);
  assert.match(t.run('troop_roster', { current_rank: 'First Class' }), /only Scouts holding First Class/);
  assert.match(seen.at(-1)[0], /s\.current_rank IN \(\?\)/);
  assert.deepEqual(seen.at(-1)[1], ['First Class']);
  t.run('advancement_status', { items: 'Swimming, Hiking', status: 'earned', min_items: 2 });
  assert.match(seen.at(-1)[0], /HAVING COUNT\(\*\) >= 2/);
  assert.deepEqual(seen.at(-1)[1].slice(0, 2), ['merit_badge|Swimming', 'merit_badge|Hiking']);
  const all = t.run('advancement_status', { category: 'all', status: 'awaiting approval', group_by: 'none' });
  assert.doesNotMatch(seen.at(-1)[0], /i\.category = \?/);
  assert.match(seen.at(-1)[0], /AS category/);
  assert.match(all, /requirement_status \(category rank\)/, 'rank requirements awaiting approval are pointed to');
  assert.match(t.run('advancement_status', { category: 'merit badge', eagle_required: true }), /\(discontinued\), so not Eagle-required; a Scout who already earned one keeps it as an elective toward the 21: Citizenship in Society/);
});

test('v3 tools: rows too long are cut short, never all hidden; Scoutbook\'s own status words work; versions of one item are used together (held-out H4, H5, 2026-12-11)', () => {
  // H4: every Scout's row of every award ran ~15,000 characters, so the model was shown none of the 26 rows.
  const wide = Array.from({ length: 26 }, (_, i) => [`S${i + 1}`, 'Scout', 180, 'Award (not started); '.repeat(700)]);
  const big = unitTools3({ select: () => ({ columns: ['scout', 'current_rank', 'items', 'which'], rows: wide }) });
  const out = big.run('advancement_status', { category: 'award' });
  for (let i = 1; i <= 26; i++) assert.match(out, new RegExp(`^S${i}\\tScout\\t180\\t`, 'm'), `S${i} is shown`);
  assert.match(out, /26 row\(s\) cut short here/);
  assert.doesNotMatch(out, /more row\(s\) are in the leader's table/);
  assert.ok(out.length < 14000, `model text capped (${out.length} chars)`);
  assert.equal(big.results.get(1).rows[0][3].length, 'Award (not started); '.length * 700, 'the leader\'s table keeps whole rows');

  // H5: "approved" (Scoutbook's word) was refused as an unknown status; "completed" means waiting for approval.
  const seen = [];
  const versions = [['award', 'Cyber Chip Award (Grades 1-3) Retired(12/31/2023)'], ['award', 'Cyber Chip Award (Grades 4-5) Retired(12/31/2023)'], ['award', 'Cyber Chip Award (Grades 6-8) Retired(12/31/2023)'], ['merit_badge', 'Cybersecurity'], ['merit_badge', 'Swimming']];
  const lib = { select: (sql, params) => { seen.push([sql, params]); return /DISTINCT category, item/.test(sql) ? { columns: ['category', 'item'], rows: versions.filter(([c]) => !params || !params.length || c === params[0]) } : /eagle_required IS NULL/.test(sql) ? { columns: ['item'], rows: [] } : /COUNT\(\*\) FROM item_progress/.test(sql) ? { columns: ['n'], rows: [[0]] } : { columns: ['scout', 'item', 'status'], rows: [['S1', 'x', 'y']] }; } };
  const t = unitTools3(lib);
  assert.doesNotMatch(t.run('advancement_status', { category: 'merit badge', status: 'approved' }), /Unknown status/);
  assert.deepEqual(seen.at(-1)[1].slice(-1), ['approved'], 'approved = earned');
  t.run('advancement_status', { category: 'all', status: 'completed' });
  assert.deepEqual(seen.at(-1)[1].slice(-1), ['completed'], 'completed = done by the Scout, waiting for approval');
  t.run('requirement_status', { item: 'Swimming', status: 'completed' });
  assert.ok(seen.some(([sql, p]) => /p\.status IN \(\?\)/.test(sql) && p[0] === 'completed'));
  assert.match(t.run('advancement_status', { item: 'Swimming', status: 'done-ish' }), /Unknown status "done-ish"/);

  // H4: "Cyber Chip" matched three retired versions and was refused; they are one item to the leader.
  const cyber = t.run('advancement_status', { item: 'Cyber Chip', category: 'award' });
  assert.doesNotMatch(cyber, /matches more than one item/);
  assert.match(cyber, /"Cyber Chip" has 3 versions in the records, all included/);
  assert.deepEqual(seen.at(-1)[1].slice(0, 3), versions.slice(0, 3).map(([c, i]) => `${c}|${i}`));
  assert.match(t.run('requirement_status', { item: 'Cyber Chip' }), /has 3 versions/);
  // Different items that share a word are still asked about, not merged.
  assert.match(t.run('advancement_status', { item: 'Cyber' }), /matches more than one item/);
  // H4, 2026-12-12: an award asked for as a merit badge is looked up as what it is, and said so.
  const wrongCat = t.run('advancement_status', { item: 'Cyber Chip', category: 'merit badge' });
  assert.doesNotMatch(wrongCat, /No item named/);
  assert.match(wrongCat, /"Cyber Chip" is an award, not a merit badge; looked it up as an award/);
  // Several items: the ones found are used, the missing one is named, not the whole lookup refused.
  const some = t.run('advancement_status', { items: 'Swimming, Personal Safety Awareness', status: 'not earned' });
  assert.match(some, /^RESULT \d+:/);
  assert.match(some, /No item named "Personal Safety Awareness"/);
  assert.deepEqual(seen.at(-1)[1].slice(0, 1), ['merit_badge|Swimming']);
});

test('network errors are thrown to the caller, not turned into answers', async () => {
  await assert.rejects(runAgentLoop({ post: async () => { throw new Error('boom'); }, messages: [], runTool: async () => '' }), /boom/);
});

test('describeRound lists what the agent tried; unitLibraryTool only handles the two library tools', () => {
  const lines = describeRound([...toolRound('c', 'search_official_guides', { query: 'texting' }).added, { role: 'user', content: '(ScouterBot check: cite the guide)' }]);
  assert.match(lines[0], /Searched the official guides for "texting"/);
  assert.match(lines[1], /ScouterBot sent an answer back: cite the guide/);
  const lib = { query: (sql) => `ran ${sql}` };
  assert.equal(unitLibraryTool(lib, 'query_unit_data', { sql: 'SELECT 1' }), 'ran SELECT 1');
  assert.equal(unitLibraryTool(lib, 'read_current_page', {}), null);
});
