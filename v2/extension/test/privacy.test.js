import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSession, buildPagePayload, anonymizeMessage, redactPII, parseName, aliasLabel, isNameHeader, parseExtraNames } from '../src/privacy/index.js';

const tbl = (headers, rows, caption) => ({ headers, rows, ...(caption ? { caption } : {}) });
function run(raw, q = '', extra = []) {
  const s = createSession();
  const r = buildPagePayload({ url: 'https://advancements.scouting.org/x', title: 't', text: '', headings: [], tables: [], ...raw }, s, { question: q, extraNames: extra });
  return { s, ...r };
}
const blob = (r) => JSON.stringify(r);

test('aliasLabel runs A..Z, AA..', () => {
  assert.equal(aliasLabel(0), 'A'); assert.equal(aliasLabel(25), 'Z'); assert.equal(aliasLabel(26), 'AA'); assert.equal(aliasLabel(27), 'AB');
});

test('header detection', () => {
  for (const h of ['Name', 'Scout', 'Member Name', 'Participant', 'Youth', 'Adult Leader', 'Patrol Leader', 'First Name']) assert.ok(isNameHeader(h), h);
  for (const h of ['Scout Rank', 'Rank', 'Member ID', 'Patrol Name', 'Date', 'Troop', 'Email', 'Leader Position']) assert.ok(!isNameHeader(h), h);
});

test('parseName handles forms', () => {
  assert.deepEqual(parseName('Smith, John Jr.'), { first: 'John', middles: [], last: 'Smith', suffix: 'Jr' });
  assert.equal(parseName('John Q. Smith').last, 'Smith');
  assert.equal(parseName('Mr. John Smith').first, 'John');
  assert.equal(parseName('Ludwig van Beethoven').last, 'van Beethoven');
  assert.equal(parseName("Mary O'Brien").last, "O'Brien");
  assert.equal(parseName('Total'), null);
  assert.equal(parseName('12 Star'), null);
  assert.equal(parseName('Smith, John (Star)').first, 'John');
});

test('discovers names in table; replaces in text, tables, questions', () => {
  const r = run({
    text: 'John Smith finished. Smith, John needs one more. Ask john about it. SMITH said hi.',
    tables: [tbl(['Scout', 'Rank'], [['John Smith', 'Star'], ['Mary Jones', 'Life']])],
  }, 'What does John Smith need?');
  const b = blob(r.page);
  assert.ok(!/john|smith|mary|jones/i.test(b), b);
  assert.ok(!/john|smith/i.test(r.message));
  assert.match(r.page.text, /Scout A finished\. Scout A needs/);
  assert.equal(r.page.tables[0].rows[1][0], 'Scout B');
  assert.equal(r.page.anonymized, true);
});

test('name inside a sentence + possessive', () => {
  const r = run({ text: "Yesterday, Mary's patrol met. Jones's tent leaked.", tables: [tbl(['Name'], [['Mary Jones']])] });
  assert.ok(!/mary|jones/i.test(r.page.text), r.page.text);
});

test("O'Brien, curly apostrophe, McDonald, hyphenated, accents", () => {
  const r = run({
    text: "O’Brien and OBrien? o'brien; McDONALD; Smith-Jones; Jones; José Núñez; Jose Nunez; JOSÉ",
    tables: [tbl(['Name'], [["Pat O'Brien"], ['Ian McDonald'], ['Anna Smith-Jones'], ['José Núñez']])],
  });
  const t = r.page.text;
  assert.ok(!/brien|donald|smith|jones|jos[eé]|n[uú][nñ]ez/i.test(t.replace(/obrien\?/i, '')), t);
  assert.match(t, /OBrien\?/); // unrelated token spelled differently is untouched
});

test('Last, First Jr. / initials / middle initial', () => {
  const r = run({
    text: 'Smith, John Jr. and J. Smith and John S. and John Q. Smith and John Smith Jr',
    tables: [tbl(['Participant'], [['Smith, John Jr.']])],
  });
  assert.ok(!/smith|john/i.test(r.page.text), r.page.text);
});

test('names split across First/Last columns', () => {
  const r = run({
    text: 'Dana Whitfield was there, Whitfield, Dana too, and dana alone.',
    tables: [tbl(['First Name', 'Last Name', 'Rank'], [['Dana', 'Whitfield', 'Tenderfoot']])],
  });
  assert.ok(!/dana|whitfield/i.test(blob(r.page)), blob(r.page));
  assert.equal(r.page.tables[0].rows[0][2], 'Tenderfoot');
});

test('rank words are protected: Scout named Star / Life / Eagle', () => {
  const r = run({
    text: 'Star Rivera earned Star Scout. Life Scout Life Walker is a Life Scout. Eagle Nguyen is an Eagle Scout.',
    tables: [tbl(['Scout', 'Rank'], [['Star Rivera', 'Star'], ['Life Walker', 'Life'], ['Eagle Nguyen', 'Eagle']])],
  });
  const t = r.page.text;
  assert.match(t, /Scout A earned Star Scout/);
  assert.match(t, /Scout B is a Life Scout/);
  assert.match(t, /Scout C is an Eagle Scout/);
  assert.deepEqual(r.page.tables[0].rows.map((x) => x[1]), ['Star', 'Life', 'Eagle']); // rank column untouched
  assert.deepEqual(r.page.tables[0].rows.map((x) => x[0]), ['Scout A', 'Scout B', 'Scout C']);
  assert.ok(!/rivera|walker|nguyen/i.test(blob(r.page)));
});

test('single-token name in a name column is replaced there, not in rank column', () => {
  const r = run({ text: '', tables: [tbl(['Scout', 'Rank'], [['Star', 'Star'], ['Pat Lee', 'Life']])] });
  assert.equal(r.page.tables[0].rows[0][0], 'Scout A');
  assert.equal(r.page.tables[0].rows[0][1], 'Star');
});

test('"Scout Rank" column is not treated as names', () => {
  const r = run({ text: 'Star and Life', tables: [tbl(['Name', 'Scout Rank'], [['Pat Lee', 'Star'], ['Kim Doe', 'Life']])] });
  assert.deepEqual(r.page.tables[0].rows.map((x) => x[1]), ['Star', 'Life']);
  assert.equal(r.page.text, 'Star and Life');
});

test('common words are not replaced as single tokens', () => {
  const r = run({ text: 'Will Young will go. Young people grow.', tables: [tbl(['Name'], [['Will Young']])] });
  assert.match(r.page.text, /^Scout A will go\. Young people grow\./);
});

test('short tokens (2 letters) are replaced everywhere when capitalised', () => {
  // Round-2: the old behaviour (2-letter tokens only in full-name forms) leaked names like 'Li'; now every
  // capitalised >=2-letter token of a discovered name is replaced.
  const r = run({ text: 'Al Li and Al spoke to Li. Li, Al too.', tables: [tbl(['Name'], [['Al Li']])] });
  assert.equal(r.page.text, 'Scout A and Scout A spoke to Scout A. Scout A too.');
});

test('adults get Adult aliases; mixed tables', () => {
  const r = run({ text: 'Bob Stone called Tim Reed.', tables: [tbl(['Adult Leader'], [['Bob Stone']]), tbl(['Scout'], [['Tim Reed']])] });
  assert.equal(r.page.text, 'Adult A called Scout A.');
});

test('shared last name: single-token last-name gets neutral placeholder, full names keep alias', () => {
  const r = run({ text: 'John Smith and Mary Smith. The Smith family.', tables: [tbl(['Name'], [['John Smith'], ['Mary Smith']])] });
  assert.equal(r.page.text, 'Scout A and Scout B. The [name] family.');
});

test('alias map is deterministic and stable across reads in a session', () => {
  const s = createSession();
  const a = buildPagePayload({ url: 'https://x.scouting.org/', text: 'Ann Bee', tables: [tbl(['Name'], [['Ann Bee'], ['Cy Dee']])] }, s, {});
  const b = buildPagePayload({ url: 'https://x.scouting.org/', text: 'Cy Dee Ann Bee', tables: [tbl(['Name'], [['Cy Dee']])] }, s, {});
  assert.equal(a.page.text, 'Scout A');
  assert.equal(b.page.text, 'Scout B Scout A');
  const s2 = createSession();
  assert.equal(buildPagePayload({ url: 'https://x.scouting.org/', text: 'Ann Bee', tables: [tbl(['Name'], [['Ann Bee'], ['Cy Dee']])] }, s2, {}).page.text, 'Scout A');
});

test('extra names list (incl. Adult: prefix, single nickname)', () => {
  const r = run({ text: 'Pat Quinn and Bubba came; also Jamie Rivera.', tables: [] }, '', ['Jamie Rivera', 'Adult: Pat Quinn', 'Bubba']);
  assert.ok(!/pat|quinn|bubba|jamie|rivera/i.test(r.page.text), r.page.text);
  assert.match(r.page.text, /Adult/);
  assert.equal(parseExtraNames('Adult: Pat Quinn\nBubba')[0].kind, 'Adult');
});

test('PII patterns', () => {
  const s = redactPII('Mail kid@example.com or (555) 123-4567, 555.123.4567, +1 555 123 4567. Lives at 123 Main Street, Springfield, IL 62704 and 45 N. Oak Ave Apt 3. DOB: 03/14/2010; born on March 14, 2010; Date of birth 2010-03-14. BSA ID 12345678, Member # 99887766, PID: 1234567 and 123456789012.');
  assert.ok(!/example\.com|555|Main Street|Oak Ave|2010|12345678|99887766|1234567|123456789012/.test(s), s);
  for (const tag of ['[email]', '[phone]', '[address]', '[dob]', '[id]']) assert.ok(s.includes(tag), tag + ' in ' + s);
});

test('PII leaves advancement dates and requirement numbers alone', () => {
  const s = 'Completed 3/14/2024, requirement 4.2.1.2, 12 nights, 5 miles.';
  assert.equal(redactPII(s), s);
});

test('birth / id columns redacted whole', () => {
  const r = run({ text: '', tables: [tbl(['Name', 'Birth Date', 'BSA ID', 'Rank'], [['Pat Lee', '3/4/2011', '123456', 'Star']])] });
  assert.deepEqual(r.page.tables[0].rows[0], ['Scout A', '[dob]', '[id]', 'Star']);
});

test('url: query string stripped, kind detection, size caps', () => {
  const big = Array.from({ length: 100 }, (_, i) => ['Name' + i, 'x']);
  const r = run({ url: 'https://scoutbook.scouting.org/a/b?token=abc#h', text: 'x'.repeat(20000), tables: Array.from({ length: 8 }, () => tbl(['A', 'B'], big)) });
  assert.equal(r.page.url, 'https://scoutbook.scouting.org/a/b');
  assert.equal(r.page.kind, 'scoutbook');
  assert.equal(r.page.text.length, 12000);
  assert.equal(r.page.tables.length, 5);
  assert.equal(r.page.tables[0].rows.length, 60);
  assert.equal(run({ url: 'https://www.scouting.org/x', text: '' }).page.kind, 'generic');
});

test('de-aliasing is local, reverses aliases, leaves unknown aliases', () => {
  const r = run({ text: '', tables: [tbl(['Name'], [['Mary O’Brien'], ['Tom Hill']])] });
  assert.equal(r.s.dealias('Scout A needs Scout B’s form; Scout Z unknown; Scout AA.'), 'Mary O’Brien needs Tom Hill’s form; Scout Z unknown; Scout AA.');
  r.s.reset();
  assert.equal(r.s.dealias('Scout A'), 'Scout A');
  assert.equal(r.s.size, 0);
});

test('alias map is never persisted: session code does not touch storage', async () => {
  const fs = await import('node:fs');
  for (const f of ['session.js', 'payload.js', 'redact.js', 'names.js', 'aggregate.js']) {
    const src = fs.readFileSync(new URL('../src/privacy/' + f, import.meta.url), 'utf8');
    assert.ok(!/chrome\.storage|localStorage|sessionStorage|indexedDB|fetch\(/.test(src), f);
  }
});

test('chat message anonymization uses known names and PII patterns', () => {
  const s = createSession();
  buildPagePayload({ url: 'https://scoutbook.scouting.org/', text: '', tables: [tbl(['Name'], [['Rae Park']])] }, s, {});
  assert.equal(anonymizeMessage('Is Rae Park ok? email rae@x.org', s), 'Is Scout A ok? email [email]');
});

test('facts are computed locally and contain no names', () => {
  const r = run({ text: '', tables: [tbl(['Name', 'Rank'], [['A Bee', 'Star'], ['C Dee', 'Star'], ['E Fee', 'Life']])] }, 'How many are Star?');
  assert.equal(r.page.facts['table1: Rank = Star'], 2);
  assert.equal(r.page.facts['table1: total rows'], 3);
  assert.ok(!Object.keys(r.page.facts).some((k) => /name/i.test(k)));
});

test('regex-special characters in names do not break matching', () => {
  const r = run({ text: 'Ask (J.R.) Smith+Co?', tables: [tbl(['Name'], [['Pat Smith+Co']])] });
  assert.ok(typeof r.page.text === 'string');
});

test('names are not matched inside longer words', () => {
  const r = run({ text: 'Anderson and Andersonville; Ann Lee', tables: [tbl(['Name'], [['Ann Lee'], ['Bob Anders']])] });
  assert.match(r.page.text, /Anderson and Andersonville/);
});
