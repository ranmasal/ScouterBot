// Shared by the guard hook, the reminder hook, eval/approve.mjs and eval/run-unit.mjs: what the leader approved, checked
// against the leader's own messages in the session transcripts, and what each approval has spent.
// Why (leader, 2026-12-24): "I need you to follow all of the rules, and your agents to follow all the rules, every time."
// The rules that held were the ones with a check behind them.
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..'); // v2/
export const APPROVALS = join(ROOT, 'eval', 'approvals.json');
export const DEPLOYS = join(ROOT, 'eval', 'deploys.jsonl');
const RUNS = join(ROOT, 'eval', 'runs.jsonl');
const DAY = 86400000;

/** What a yes can be for. Live runs: held-out, breakage-check, real-miss. The others allow an edit, never a live run. */
export const KINDS = {
  'held-out': 'questions Claude has never seen (--holdout)',
  'breakage-check': 'the whole known set, to see that nothing broke (no --only)',
  'real-miss': 'a wrong answer the leader reported; known questions may be run one by one',
  grader: 'a change to the graders, expected answers or question files',
  rules: 'a change to CLAUDE.md, the hooks or the settings that enforce the rules',
};
export const LIVE_KINDS = ['held-out', 'breakage-check', 'real-miss'];

const jsonl = (file) => (existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean) : []);
export const readApprovals = () => { try { return JSON.parse(readFileSync(APPROVALS, 'utf8')); } catch { return []; } };
export const readDeploys = () => jsonl(DEPLOYS);

const textOf = (message) => {
  const c = message && message.content;
  if (typeof c === 'string') return c;
  if (!Array.isArray(c)) return '';
  return c.map((b) => (b.type === 'text' ? b.text : b.type === 'tool_use' ? JSON.stringify(b.input) : '')).join('\n');
};

/** The session's messages from the last days, oldest first: { who: 'leader' | 'claude', at, text }. A message counts as the
 *  leader's only when the app marked it as typed by a person; tool results, notices and helper agents never do. */
export function conversation(days = 3, base = join(homedir(), '.claude', 'projects')) {
  const since = Date.now() - days * DAY, out = [];
  if (!existsSync(base)) return out;
  for (const dir of readdirSync(base).filter((d) => /ScouterBot/i.test(d))) {
    for (const f of readdirSync(join(base, dir)).filter((x) => x.endsWith('.jsonl'))) {
      const file = join(base, dir, f);
      if (statSync(file).mtimeMs < since) continue;
      for (const line of readFileSync(file, 'utf8').split('\n')) {
        if (!line.includes('"kind":"human"') && !line.includes('"type":"assistant"')) continue;
        let x;
        try { x = JSON.parse(line); } catch { continue; }
        if (x.isSidechain || x.isMeta || !(Date.parse(x.timestamp) >= since)) continue;
        if (x.type === 'user' && x.origin && x.origin.kind === 'human') out.push({ who: 'leader', at: x.timestamp, text: textOf(x.message).trim() });
        else if (x.type === 'assistant') out.push({ who: 'claude', at: x.timestamp, text: textOf(x.message) });
      }
    }
  }
  return out.sort((a, b) => a.at.localeCompare(b.at));
}

/** Neurons already spent under an approval, from the run history (a resumed run is counted once, by its last line). */
export function spentUnder(id, runs = jsonl(RUNS)) {
  const last = new Map(runs.filter((r) => r.approval === id).map((r) => [r.runId, r]));
  return [...last.values()].reduce((n, r) => n + (Number.isFinite(r.neurons) ? r.neurons : Number(r.budget) || 0), 0);
}

/** Neurons set aside by runs that have not reported yet: running now, or ended without a report (then all of it counts). */
export const reservedUnder = (id, dir = join(ROOT, 'eval', 'runs')) => (existsSync(dir) ? readdirSync(dir) : [])
  .filter((f) => /^active-.*\.json$/.test(f)).map((f) => { try { return JSON.parse(readFileSync(join(dir, f), 'utf8')); } catch { return {}; } })
  .filter((r) => r.approval === id).reduce((n, r) => n + (Number(r.budget) || 0), 0);

const numbersIn =(text) => (String(text).match(/\d[\d,]*/g) || []).map((n) => Number(n.replace(/,/g, '')));

/** Every reason this approval does not count (empty = it does). */
export function approvalProblems(id, { approvals = readApprovals(), talk = conversation(), runs = jsonl(RUNS), now = Date.now() } = {}) {
  const a = approvals.find((x) => x.id === id);
  if (!a) return [`there is no approval "${id}" (record the leader's yes with: node eval/approve.mjs add ...)`];
  const out = [];
  if (!KINDS[a.kind]) out.push(`unknown kind "${a.kind}"; use one of: ${Object.keys(KINDS).join(', ')}`);
  const i = talk.findIndex((m) => m.who === 'leader' && m.at === a.at);
  if (i < 0) out.push('no message from the leader at that time was found: only the leader\'s own words are a yes');
  else {
    if (talk[i].text !== a.said) out.push('the recorded words are not what the leader wrote');
    if (/\b(no|not now|not yet|don'?t|do not|stop|wait)\b/i.test(talk[i].text)) out.push('the leader\'s message does not read as a yes; ask');
    if (LIVE_KINDS.includes(a.kind)) {
      // The cost must have been said before the yes: the same number, followed by "neurons", in what Claude wrote just before.
      const before = [];
      for (let k = i - 1; k >= 0 && talk[k].who === 'claude'; k--) before.push(talk[k].text);
      const stated = before.join('\n').match(/\d[\d,]*(?=\s+neurons)/g) || [];
      if (!stated.flatMap(numbersIn).includes(a.neurons)) out.push(`the cost (${a.neurons} neurons) was not stated to the leader before that yes`);
    }
  }
  if (approvals.some((x) => x !== a && x.at === a.at && x.kind === a.kind)) out.push('that yes was already used for another approval; one yes, one approval');
  if (now - Date.parse(a.at) > 2 * DAY) out.push('that yes is more than two days old; ask again');
  if (LIVE_KINDS.includes(a.kind)) {
    if (!(Number.isInteger(a.neurons) && a.neurons > 0)) out.push('it has no neuron limit');
    if (!a.idea) out.push('it does not name the idea being tested');
    const failed = approvals.filter((x) => x !== a && x.idea === a.idea && x.outcome === 'not-helped').length;
    if (failed >= 2) out.push(`the idea "${a.idea}" already failed ${failed} times: try something fundamentally different`);
    const open = approvals.filter((x) => x !== a && LIVE_KINDS.includes(x.kind) && !x.outcome && spentUnder(x.id, runs) > 0).map((x) => x.id);
    if (open.length) out.push(`record how the earlier test went first (node eval/approve.mjs outcome <id> helped|not-helped "why"): ${open.join(', ')}`);
    if (a.outcome) out.push('this test already has a recorded outcome; a new test needs a new yes');
  }
  if (a.kind === 'real-miss') {
    const miss = talk.find((m) => m.who === 'leader' && m.at === a.missAt);
    if (!miss) out.push('a real miss must point to the leader\'s message that reported it');
    else if (miss.text.length < 25) out.push('the message given as the report of a miss does not describe one');
  }
  return out;
}

/** An approval of this kind that counts today, or null. */
export const validApproval = (kind, opts) => (opts && opts.approvals || readApprovals()).filter((a) => a.kind === kind).reverse().find((a) => !approvalProblems(a.id, opts).length) || null;

/** The rules, short, for the start of every turn and every helper agent. The full text is in CLAUDE.md. */
export function reminder() {
  const open = readApprovals().filter((a) => LIVE_KINDS.includes(a.kind) && !a.outcome).map((a) => `${a.id} (${a.kind}, ${spentUnder(a.id)} of ${a.neurons} neurons used)`);
  return `ScouterBot rules, checked before acting this turn (full text: v2/CLAUDE.md):
1. A rule the leader already gave is applied, not asked about again. Look in CLAUDE.md, HANDOFF.md and memory before asking anything.
2. The score that counts is on questions Claude has never seen. The 15 known questions are only for checking that nothing broke, or for a miss the leader reported.
3. Two failures with one idea: stop, tell the leader, try something fundamentally different. Do not offer one more patch.
4. No live AI call without the leader's yes to a stated cost; that cost is the total for the test.
5. One change per deploy and per measurement. Free checks first.
6. Fix missing data, tools and whole classes; never script the AI's answers. Never edit graders or expected answers to move a number.
7. Never drop rows, history or data silently. Say what was not checked. Small samples are noise: say so, do not call them progress.
8. No Scout or leader names in files, commits or output. Never read held-out questions or print the token.
9. Code is changed with the Edit and Write tools, never through shell scripts. Nothing is installed into OneDrive.
Open approvals: ${open.length ? open.join('; ') : 'none, so no live AI run is allowed'}.`;
}
