// Records the leader's yes, and how a test went. The yes is the leader's latest message, read from the session transcript:
// it cannot be typed in here. The hooks and run-unit.mjs check it again every time it is used.
//   node eval/approve.mjs add <id> --kind held-out|breakage-check|real-miss --neurons 1200 --idea "short name" [--miss "words from the leader's report"]
//   node eval/approve.mjs add <id> --kind grader|rules
//   node eval/approve.mjs outcome <id> helped|not-helped "why, in one line"
//   node eval/approve.mjs status
import { writeFileSync } from 'node:fs';
import { APPROVALS, KINDS, LIVE_KINDS, approvalProblems, conversation, readApprovals, spentUnder } from '../.claude/hooks/rules-lib.mjs';

const [what, id, ...rest] = process.argv.slice(2);
const opt = (k) => { const i = rest.indexOf(k); return i >= 0 ? rest[i + 1] : undefined; };
const stop = (m) => { console.error(m); process.exit(2); };
const list = readApprovals();
const save = () => writeFileSync(APPROVALS, JSON.stringify(list, null, 1) + '\n');

if (what === 'status') {
  for (const a of list) console.log(`${a.id}  ${a.kind}  ${LIVE_KINDS.includes(a.kind) ? `${spentUnder(a.id)}/${a.neurons} neurons  idea: ${a.idea}  ` : ''}${a.outcome || 'open'}`);
  if (!list.length) console.log('No approvals recorded.');
} else if (what === 'add') {
  if (!id || !KINDS[opt('--kind')]) stop(`usage: add <id> --kind <kind> ...\n${Object.entries(KINDS).map(([k, v]) => `  ${k}: ${v}`).join('\n')}`);
  if (list.some((a) => a.id === id)) stop(`"${id}" exists already.`);
  const talk = conversation();
  const yes = [...talk].reverse().find((m) => m.who === 'leader');
  if (!yes) stop('No message from the leader was found.');
  const entry = { id, kind: opt('--kind'), at: yes.at, said: yes.text };
  if (LIVE_KINDS.includes(entry.kind)) Object.assign(entry, { neurons: Number(opt('--neurons')), idea: opt('--idea') || '' });
  if (entry.kind === 'real-miss') {
    const words = String(opt('--miss') || '').toLowerCase();
    const miss = words.length >= 10 && [...talk].reverse().find((m) => m.who === 'leader' && m.text.toLowerCase().includes(words));
    if (!miss) stop('--miss needs words from the leader\'s own message that reported the wrong answer.');
    entry.missAt = miss.at;
  }
  const why = approvalProblems(id, { approvals: [...list, entry], talk });
  if (why.length) stop(`Not recorded:\n- ${why.join('\n- ')}`);
  list.push(entry); save();
  console.log(`Recorded "${id}" (${entry.kind}).`);
} else if (what === 'outcome') {
  const a = list.find((x) => x.id === id);
  if (!a) stop(`No approval "${id}".`);
  if (!['helped', 'not-helped'].includes(rest[0]) || !rest[1]) stop('usage: outcome <id> helped|not-helped "why, in one line"');
  if (a.outcome) stop('The outcome is already recorded and is not changed afterwards.');
  a.outcome = rest[0]; a.why = rest[1]; save();
  console.log(`"${id}": ${a.outcome}.`);
} else stop('usage: add | outcome | status');
