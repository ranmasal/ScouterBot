import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { existsSync, readFileSync } from 'node:fs';
import { createLibrary, classify } from '../src/library/db.js';

const H = 'BSA Member ID,First Name,Last Name,Advancement Type,Advancement,Version,Date Completed,Approved,Awarded';
const csv = [H,
  '1,Alex,Avery,Rank,Life Scout Rank,,01/02/2025,True,True',
  '1,Alex,Avery,Awards,Cub Scout World Conservation Award (Wolf),,05/06/2019,True,True',
  '1,Alex,Avery,Merit Badges,First Aid MB,,03/04/2026,True,False',
  '1,Alex,Avery,First Aid Merit Badge Requirements,1a,2024,03/01/2026,True,False',
  '2,Blake,Brown,Awards,Totin\' Chip (2024),,05/06/2026,False,False',
].join('\n');

test('classify: Cub Scout vs Scouts BSA by rank and award name', () => {
  assert.equal(classify('Rank', 'Wolf Rank').program, 'Cub Scouts');
  assert.equal(classify('Rank', 'Life Scout Rank').item, 'Life');
  assert.equal(classify('Awards', "Totin' Chip (2024)").program, 'Scouts BSA');
  assert.equal(classify('First Aid Merit Badge Requirements', '1a').is_requirement, 1);
});

// sql.js is vendored for the browser; Node can load the same build when it is available next to the vendor copy.
const req = createRequire(import.meta.url);
const vendor = new URL('../vendor/sqljs/sql-wasm.js', import.meta.url);
test('library: codes only, items and requirements apart, read-only', { skip: !existsSync(vendor) }, async () => {
  const file = (n) => new URL('../vendor/sqljs/' + n, import.meta.url);
  const mod = { exports: {} };
  new Function('module', 'exports', 'require', '__dirname', readFileSync(file('sql-wasm.js'), 'utf8'))(mod, mod.exports, req, '.');
  const initSqlJs = mod.exports;
  const SQL = await initSqlJs({ wasmBinary: readFileSync(file('sql-wasm.wasm')) });
  const lib = createLibrary(SQL);
  lib.loadAdvancements(csv);
  const all = lib.query("SELECT * FROM earned");
  assert.ok(!/Alex|Avery|Blake|Brown/.test(all));
  assert.match(lib.query("SELECT status FROM earned WHERE item = 'First Aid'"), /to present/);
  assert.match(lib.query("SELECT COUNT(*) FROM requirements"), /\n1$/);
  assert.match(lib.query('DELETE FROM earned'), /Only one read-only/);
  // An unescaped apostrophe in a name gets a plain hint (the eval saw the model loop on this).
  assert.match(lib.query("SELECT scout FROM earned WHERE item = 'Totin' Chip (2024)'"), /SQL error: .*apostrophe must have it doubled/);
  assert.doesNotMatch(lib.query('SELECT nope FROM earned'), /apostrophe/);
  // One name per award in every table: the plain name finds every version; Scoutbook's own text stays in export_item.
  assert.match(lib.query("SELECT scout FROM earned WHERE item = 'Totin'' Chip'"), /row\(s\)/);
  assert.match(lib.query("SELECT export_item FROM earned WHERE item = 'Totin'' Chip'"), /Totin' Chip \(2024\)/);
  assert.match(lib.query("SELECT scout FROM earned WHERE export_item = 'Totin'' Chip (2024)'"), /row\(s\)/);
});

test('rank_progress: official requirements of ranks not yet held, with status; quoted ; is allowed', { skip: !existsSync(vendor) }, async () => {
  const file = (n) => new URL('../vendor/sqljs/' + n, import.meta.url);
  const mod = { exports: {} };
  new Function('module', 'exports', 'require', '__dirname', readFileSync(file('sql-wasm.js'), 'utf8'))(mod, mod.exports, req, '.');
  const SQL = await mod.exports({ wasmBinary: readFileSync(file('sql-wasm.wasm')) });
  const lib = createLibrary(SQL);
  lib.loadAdvancements([H,
    '1,Alex,Avery,Rank,Scout Rank,,01/02/2025,True,True',
    '1,Alex,Avery,Tenderfoot Rank Requirements,1a,2022,03/01/2025,True,False',
    '1,Alex,Avery,Tenderfoot Rank Requirements,1b,2022,03/01/2025,False,False',
  ].join('\n'));
  assert.match(lib.query("SELECT COUNT(*) FROM rank_progress WHERE rank = 'Scout'"), /\n0\n/); // held: no rows
  assert.match(lib.query("SELECT status FROM rank_progress WHERE rank = 'Tenderfoot' AND requirement = '1a'"), /\napproved$/);
  assert.match(lib.query("SELECT status FROM rank_progress WHERE rank = 'Tenderfoot' AND requirement = '1b'"), /\ncompleted$/);
  assert.match(lib.query("SELECT COUNT(*) FROM rank_progress WHERE rank = 'Tenderfoot' AND final_step = 1"), /\n2$/);
  assert.match(lib.query("SELECT GROUP_CONCAT(requirement, '; ') FROM rank_progress WHERE rank = 'Tenderfoot' AND final_step = 1"), /10; 11/);
  assert.match(lib.query('SELECT 1; DROP TABLE scouts'), /Only one read-only/);
});

test('item_progress: Scoutbook statuses per Scout for every badge and award; counselor approval kept', { skip: !existsSync(vendor) }, async () => {
  const file = (n) => new URL('../vendor/sqljs/' + n, import.meta.url);
  const mod = { exports: {} };
  new Function('module', 'exports', 'require', '__dirname', readFileSync(file('sql-wasm.js'), 'utf8'))(mod, mod.exports, req, '.');
  const SQL = await mod.exports({ wasmBinary: readFileSync(file('sql-wasm.wasm')) });
  const lib = createLibrary(SQL);
  const HC = 'BSA Member ID,First Name,Last Name,Advancement Type,Advancement,Version,Date Completed,Approved,Awarded,Counselor Approved Date,Leader Approved Date';
  lib.loadAdvancements([HC,
    '1,Alex,Avery,Merit Badges,Cooking MB,,03/04/2026,False,False,03/05/2026,',
    '1,Alex,Avery,Camping Merit Badge Requirements,1a,2024,03/01/2026,True,False,,03/02/2026',
    "1,Alex,Avery,Awards,Totin' Chip (2024),,05/06/2026,True,True,,05/07/2026",
    '2,Blake,Brown,Rank,Scout Rank,,01/02/2025,True,True,,01/02/2025',
  ].join('\n'));
  const st = (scout, item) => lib.query(`SELECT status FROM item_progress WHERE scout = '${scout}' AND item = '${item}'`).split('\n')[2];
  assert.equal(st('S1', 'Cooking'), 'counselor approved');
  assert.equal(st('S1', 'Camping'), 'started');
  assert.equal(st('S1', "Totin'' Chip"), 'approved');
  assert.equal(st('S1', 'Swimming'), 'not started');
  assert.equal(st('S2', 'Scout'), 'approved');
  assert.match(lib.query("SELECT counselor_approved_date FROM earned WHERE item = 'Cooking'"), /2026-03-05/);
  assert.match(lib.query("SELECT eagle_required FROM item_progress WHERE scout = 'S1' AND item = 'Camping'"), /\n1$/);
  assert.match(lib.query("SELECT COUNT(*) FROM (SELECT scout, item FROM item_progress GROUP BY 1, 2 HAVING COUNT(*) > 1)"), /\n0\n/);
});

test('rank_readiness: conference vs board readiness from approved requirements only', { skip: !existsSync(vendor) }, async () => {
  const file = (n) => new URL('../vendor/sqljs/' + n, import.meta.url);
  const mod = { exports: {} };
  new Function('module', 'exports', 'require', '__dirname', readFileSync(file('sql-wasm.js'), 'utf8'))(mod, mod.exports, req, '.');
  const SQL = await mod.exports({ wasmBinary: readFileSync(file('sql-wasm.wasm')) });
  const lib = createLibrary(SQL);
  const rows = [H, '1,Alex,Avery,Rank,Scout Rank,,01/02/2025,True,True'];
  const { RANK_REQS } = await import('../src/advancement/rank-reqs.js');
  for (const n of RANK_REQS['Tenderfoot Rank Requirements'].reqs.filter((q) => !/conference|board/i.test(q.short)).map((q) => q.n)) rows.push(`1,Alex,Avery,Tenderfoot Rank Requirements,${n},2022,03/01/2025,True,False`);
  lib.loadAdvancements(rows.join('\n'));
  const r = lib.query("SELECT open_before_final, conference, board, is_next_rank FROM rank_readiness WHERE scout = 'S1' AND rank = 'Tenderfoot'");
  assert.match(r, /\n0\tnot recorded\tnot recorded\t1$/, r);
  assert.match(lib.query("SELECT next_step FROM rank_readiness WHERE scout = 'S1' AND rank = 'Tenderfoot'"), /\nscoutmaster conference$/);
  // The tool says it too, so the model never has to claim it could not check the conference (live 2026-12-23).
  const { unitTools3 } = await import('../src/agent-loop.js');
  const reqs = RANK_REQS['Tenderfoot Rank Requirements'].reqs;
  const conf = reqs.find((q) => /conference/i.test(q.short)).n, board = reqs.find((q) => /board/i.test(q.short)).n;
  const ask = (extra) => { lib.loadAdvancements([...rows, ...extra].join('\n')); const t = unitTools3(lib); return [t.run('rank_progress', {}), t]; };
  const row = (n, ok) => `1,Alex,Avery,Tenderfoot Rank Requirements,${n},2022,03/05/2025,${ok},False`;
  const last = (text) => text.split('\n').find((l) => l.startsWith('S1\t')).split('\t').slice(-3);
  assert.deepEqual(last(ask([])[0]), ['scoutmaster conference', 'conference not done', 'board not done']);
  const [text, t] = ask([row(conf, 'True')]);
  assert.deepEqual(last(text), ['board of review', 'conference approved', 'board not done']);
  assert.match(text, /scoutmaster_conference\tboard_of_review/);
  assert.doesNotMatch(text, /council/, 'the council note is for Eagle only');
  const shown = t.place('[[result 1]]').split('\n').find((l) => /^\|-/.test(l));
  assert.equal((shown.match(/---\+/g) || []).length, 2, 'the two new columns open with "Show all columns"');
  // The leader's rule comes with every lookup that asks for or shows the Eagle rank, and with no other (2026-12-23).
  const says = (name, args) => /go through the council/.test(t.run(name, args));
  assert.ok(says('advancement_status', { item: 'Eagle Scout' }));
  assert.ok(says('advancement_status', { item: 'Eagle', status: 'earned' }), 'also when no row matches');
  assert.ok(says('requirement_status', { item: 'Eagle' }));
  assert.ok(says('eagle_progress', {}));
  assert.match(t.run('rank_progress', { order_by: 'percent approved' }), /"Closest to the next rank" means fewest steps left/);
  assert.doesNotMatch(t.run('rank_progress', { order_by: 'steps left' }), /Sorted by percent/);
  assert.doesNotMatch(t.run('rank_progress', { next_step: 'board of review' }), /council/, 'nobody is at the Eagle stage, so nothing is said about it');
  // A Life Scout with every Eagle requirement but the board approved is not on that list, and the result says who.
  const { reqs: eagleReqs } = RANK_REQS['Eagle Scout Rank Requirements'] || RANK_REQS[Object.keys(RANK_REQS).find((k) => /^Eagle/.test(k))];
  const eagleKey = Object.keys(RANK_REQS).find((k) => /^Eagle/.test(k));
  lib.loadAdvancements([H, '2,Blake,Brown,Rank,Life Scout Rank,,01/02/2025,True,True', ...eagleReqs.filter((q) => q.n && !/board/i.test(q.short)).map((q) => `2,Blake,Brown,${eagleKey},${q.n},${RANK_REQS[eagleKey].v || 2022},03/01/2025,True,False`)].join('\n'));
  assert.match(lib.query("SELECT next_step FROM rank_readiness WHERE is_next_rank = 1"), /eagle application to council/);
  assert.match(t.run('rank_progress', { next_step: 'board of review' }), /Not in this list: S1, whose next step is the Eagle Scout Application to the council/);
  ask([row(conf, 'True')]);
  assert.ok(says('query_unit_data', { sql: "SELECT scout, status FROM item_progress WHERE item = 'Eagle'" }));
  assert.ok(says('query_unit_data', { sql_a: "SELECT scout FROM earned WHERE LOWER(item) LIKE '%eagle scout%'", sql_b: "SELECT DISTINCT scout FROM earned WHERE item = 'Eagle'" }));
  // The four lookups of the live test of 2026-12-23: three of them missed the rule.
  const asked = t.run('advancement_status', { item: 'Eagle board of review', status: 'completed' });
  assert.match(asked, /go through the council/); assert.match(asked, /Nothing in the records is named "Eagle board of review"/); assert.match(asked, /do not fit what was asked/);
  assert.ok(says('query_unit_data', { sql: "SELECT scout, board FROM rank_readiness WHERE board = 'completed'" }));
  assert.doesNotMatch(t.run('advancement_status', { item: 'Camping merit badge' }), /Nothing in the records is named/);
  const twice = "SELECT scout FROM earned WHERE category = 'rank' AND item = 'Eagle Scout'";
  assert.match(t.run('query_unit_data', { sql_a: twice, sql_b: twice }), /the records call "Eagle Scout" "Eagle"/);
  assert.match(t.run('query_unit_data', { sql: twice }), /the records call "Eagle Scout" "Eagle"/);
  for (const [name, args] of [['advancement_status', { item: 'Star' }], ['advancement_status', { category: 'award' }], ['troop_roster', {}], ['rank_progress', {}], ['requirement_status', { item: 'Life' }],
    ['query_unit_data', { sql: "SELECT scout FROM scouts WHERE current_rank = 'Eagle'" }], ['query_unit_data', { sql: "SELECT scout FROM item_progress WHERE item = 'Camping' AND scout NOT IN (SELECT scout FROM scouts WHERE current_rank = 'Eagle')" }]]) assert.ok(!says(name, args), `${name} ${JSON.stringify(args)}`);
  // A rank by another name is still the rank, never "retired" (2026-12-23).
  for (const [as, name] of [['Life Scout', 'Life'], ['Tenderfoot rank', 'Tenderfoot'], ['Eagle Scout (award)', 'Eagle'], ['Second Class Scout', 'Second Class']]) {
    const x = t.run('requirement_status', { item: as });
    assert.doesNotMatch(x, /retired/, as);
    assert.equal(x.split('\n').filter((l) => /^S\d/.test(l)).length, t.run('requirement_status', { item: name }).split('\n').filter((l) => /^S\d/.test(l)).length, as);
  }
  const waiting = last(ask([row(conf, 'True'), row(board, 'False')])[0]);
  assert.equal(waiting[0], 'board of review'); assert.match(waiting[2], /awaiting approval/);
});

test('requirement_progress: official merit badge requirements for badges in progress, incl. not recorded', { skip: !existsSync(vendor) }, async () => {
  const file = (n) => new URL('../vendor/sqljs/' + n, import.meta.url);
  const mod = { exports: {} };
  new Function('module', 'exports', 'require', '__dirname', readFileSync(file('sql-wasm.js'), 'utf8'))(mod, mod.exports, req, '.');
  const SQL = await mod.exports({ wasmBinary: readFileSync(file('sql-wasm.wasm')) });
  const lib = createLibrary(SQL);
  lib.loadAdvancements([H,
    '1,Alex,Avery,Communication Merit Badge Requirements,3,2014,03/01/2026,True,False',
    '1,Alex,Avery,Communication Merit Badge Requirements,8,2014,03/02/2026,False,False',
    '2,Blake,Brown,Communication Merit Badge Requirements,3,2014,03/01/2026,True,False',
  ].join('\n'));
  const st = (s) => lib.query(`SELECT status FROM requirement_progress WHERE scout = '${s}' AND item = 'Communication' AND requirement = '8'`).split('\n')[2];
  assert.equal(st('S1'), 'completed');
  assert.equal(st('S2'), 'not recorded');
  assert.match(lib.query("SELECT options_needed FROM requirement_progress WHERE scout = 'S1' AND item = 'Communication' AND requirement = '1a'"), /\n1$/);
});
