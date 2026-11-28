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
});
