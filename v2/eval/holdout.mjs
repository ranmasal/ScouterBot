// Reads the leader's held-out file (kept outside the project; Claude never opens it, only counts come out of the tools):
//   NEW BANK / OLD BANK            a line of its own starts a bank (a file without them is one bank)
//   What these test                 any other line on its own before a question is that section's heading
//   Q: Who still needs their Firem'n Chit?
//   A: Alex Avery, Blake Brown     the answer may run over several lines, until a blank line or the next Q
const BANK = /^\W*(NEW|OLD)\s+BANK\W*$/i;

export function parseHoldout(text) {
  const items = [];
  let bank = null, section = 0, heading = '', cur = null, open = null;
  for (const line of String(text).split(/\r?\n/)) {
    const b = line.match(BANK);
    if (b) { bank = b[1].toLowerCase(); section = 0; heading = ''; cur = open = null; continue; }
    if (!line.trim()) { if (open === 'a') open = null; continue; }
    const m = line.match(/^\s*(Q|A)\s*\d*\s*[:.)-]\s*(.*)$/i);
    if (m && m[1].toUpperCase() === 'Q') { cur = { bank, section, heading, q: m[2].trim(), a: '' }; items.push(cur); open = 'q'; continue; }
    if (m && cur) { cur.a = cur.a ? `${cur.a} ${m[2].trim()}` : m[2].trim(); open = 'a'; continue; }
    if (open && cur) { cur[open] = `${cur[open]} ${line.trim()}`.trim(); continue; } // a long question or answer goes on
    if (bank || !cur) { section++; heading = line.trim(); } else cur.a = `${cur.a} ${line.trim()}`.trim();
  }
  return items.filter((x) => x.q);
}

/** The questions of one bank, with ids that never clash: H1.. for the old bank or a file without banks, H101.. for the new. */
export function bankOf(items, bank) {
  const banks = [...new Set(items.map((x) => x.bank).filter(Boolean))];
  if (banks.length && !bank) throw new Error(`the file has ${banks.join(' and ')} banks: say which with --bank new or --bank old`);
  const mine = items.filter((x) => !bank || x.bank === bank);
  if (!mine.length) throw new Error(`no questions in the ${bank} bank`);
  return mine.map((x, i) => ({ ...x, id: `H${(bank === 'new' ? 100 : 0) + i + 1}` }));
}
