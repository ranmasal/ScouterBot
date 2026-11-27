import test from 'node:test';
import assert from 'node:assert/strict';
import { extractPdfRows, pdfToSections, parseDecimalHeading, isGarbled } from '../lib/pdf.mjs';
import { makePdf } from './helpers.mjs';

async function sample() {
  const mkPage = (n, lines, sidebar) => ({
    header: n % 2 ? `${n + 10} | GUIDE TO ADVANCEMENT` : `SECTION 4 | ${n + 10}`,
    footer: 'Boy Scouts of America 2025 - Official',
    lines,
    sidebar,
  });
  const pages = [
    mkPage(1, ['4.2.1.2 The Scout Is Tested', 'A Scout must be tested on every requirement by a', 'unit leader or other designated person.', { text: '4.2.1.3 Who May Test', gap: 15 }, 'Anyone approved by the unit leader may test.'], ['A Scout must be tested on', 'every requirement by a unit', 'leader or other designated', 'person.']),
    mkPage(2, ['Testing is meant to be a positive experience for', 'the Scout and the Scout should never be embarrassed.', '4.2.2.0 Not Tested Here', 'See the Scouts BSA Requirements book.', 'x # % @ ~ ^ ` | \\ / < > ::', '4.2.2.1 Table Of Contents Line ........ 25'], []),
    mkPage(3, ['More text about the Scout Is Tested topic continues here.'], []),
  ];
  return makePdf(pages);
}

test('extracts rows and removes running headers/footers (alternating) and page numbers', async () => {
  const sections = pdfToSections(await extractPdfRows(await sample()), { split: 'decimal', preambleLabel: 'Section 4' });
  const all = sections.map((s) => s.paras.join(' ')).join(' ');
  assert.ok(!/GUIDE TO ADVANCEMENT/i.test(all), 'header removed');
  assert.ok(!/SECTION 4 \|/.test(all));
  assert.ok(!all.includes('Official'), 'repeated footer removed');
});

test('splits on decimal section headings and keeps number+title as section', async () => {
  const sections = pdfToSections(await extractPdfRows(await sample()), { split: 'decimal' });
  assert.deepEqual(
    sections.map((s) => s.label),
    ['4.2.1.2 The Scout Is Tested', '4.2.1.3 Who May Test', '4.2.2.0 Not Tested Here']
  );
  assert.equal(sections[0].page, 1);
  assert.equal(sections[2].page, 2);
  // wrapped lines are re-joined; section continues across a page break
  assert.ok(sections[0].paras.join(' ').includes('on every requirement by a unit leader'));
  assert.ok(sections[1].paras.join(' ').includes('Testing is meant to be a positive experience for the Scout'));
});

test('duplicated sidebar text is dropped; garbled caption and TOC-leader line are dropped', async () => {
  const sections = pdfToSections(await extractPdfRows(await sample()), { split: 'decimal' });
  const first = sections[0].paras.join('\n');
  assert.equal((first.match(/must be tested on every requirement/g) || []).length, 1, first);
  const all = sections.map((s) => s.paras.join(' ')).join(' ');
  assert.ok(!all.includes('::'), 'garbled line dropped');
  assert.ok(!all.includes('Table Of Contents Line'));
});

test('heading regex and garble detector', () => {
  assert.equal(parseDecimalHeading('4.2.1.2 The Scout Is Tested').label, '4.2.1.2 The Scout Is Tested');
  assert.equal(parseDecimalHeading('11.1.0.0 Overview').number, '11.1.0.0');
  assert.equal(parseDecimalHeading('In 4.2.1.2 we see'), null);
  assert.equal(parseDecimalHeading('3.5 inches wide'), null);
  assert.equal(parseDecimalHeading('4.2.1.2 Heading ........ 12'), null);
  assert.ok(isGarbled('a b c d e f g h'));
  assert.ok(!isGarbled('Normal sentence about advancement.'));
});

test('flat split (appendix PDFs) yields one titled section', async () => {
  const buf = await makePdf([{ lines: ['Age appropriate guidelines for activities.', 'Scouts 11 and older may participate.'] }]);
  const sections = pdfToSections(await extractPdfRows(buf), { split: 'flat', title: 'Age Appropriate Guidelines' });
  assert.equal(sections.length, 1);
  assert.equal(sections[0].label, 'Age Appropriate Guidelines');
});
