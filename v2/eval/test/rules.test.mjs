// The rule checks, tried the way they would be broken. Nothing here runs the AI, deploys or pushes: the guard only reads
// the command it is given. Times and messages are made up.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { approvalProblems, spentUnder } from '../../.claude/hooks/rules-lib.mjs';

const guard = fileURLToPath(new URL('../../.claude/hooks/guard-rules.mjs', import.meta.url));
const ask = (tool_name, tool_input) => { const r = spawnSync(process.execPath, [guard], { input: JSON.stringify({ tool_name, tool_input }), encoding: 'utf8' }); return { ok: r.status === 0, why: r.stderr }; };
const sh = (command) => ask('Bash', { command });

const now = Date.parse('2026-12-24T18:00:00Z'), at = (m) => new Date(now - m * 60000).toISOString();
const talk = [
  { who: 'leader', at: at(90), text: 'It told me nobody is ready for a board of review, but two Scouts are' },
  { who: 'claude', at: at(61), text: 'Testing this would cost about 1,200 neurons. Shall I?' },
  { who: 'leader', at: at(60), text: 'Run it' },
  { who: 'claude', at: at(31), text: 'It is built and the free checks pass.' },
  { who: 'leader', at: at(30), text: 'Good' },
  { who: 'claude', at: at(11), text: 'This would use 500 neurons.' },
  { who: 'leader', at: at(10), text: 'Not now' },
];
const good = { id: 'a', kind: 'held-out', at: at(60), said: 'Run it', neurons: 1200, idea: 'x' };
const why = (a, others = [], runs = []) => approvalProblems(a.id, { approvals: [...others, a], talk, runs, now }).join(' | ');

test('an approval counts only when the leader said yes to that cost', () => {
  assert.equal(why(good), '');
  assert.match(why({ ...good, at: at(59) }), /no message from the leader/);
  assert.match(why({ ...good, said: 'Run it twice' }), /not what the leader wrote/);
  assert.match(why({ ...good, neurons: 2500 }), /was not stated/, 'a higher limit than the one said');
  assert.match(why({ ...good, at: at(30), said: 'Good' }), /was not stated/, 'a yes to something else');
  assert.match(why({ ...good, at: at(10), said: 'Not now', neurons: 500 }), /does not read as a yes/);
  assert.match(why(good, [{ ...good, id: 'b' }]), /already used/);
  assert.match(approvalProblems('a', { approvals: [good], talk, runs: [], now: now + 3 * 86400000 }).join(), /more than two days old/);
  assert.match(approvalProblems('zzz', { approvals: [good], talk, runs: [], now }).join(), /no approval "zzz"/);
});

test('two failures end an idea; a test without a recorded outcome blocks the next', () => {
  const failed = (id) => ({ ...good, id, at: at(500 + id.length), outcome: 'not-helped' });
  assert.equal(why(good, [failed('f1')]), '');
  assert.match(why(good, [failed('f1'), failed('f22')]), /already failed 2 times/);
  assert.equal(why({ ...good, idea: 'something else' }, [failed('f1'), failed('f22')]), '');
  assert.match(why(good, [{ ...good, id: 'old', at: at(400) }], [{ approval: 'old', runId: 'r1', neurons: 50 }]), /record how the earlier test went/);
  assert.match(why({ ...good, outcome: 'helped' }), /needs a new yes/);
});

test('a real miss points to the leader\'s report', () => {
  const miss = { ...good, kind: 'real-miss' };
  assert.match(why(miss), /must point to the leader/);
  assert.equal(why({ ...miss, missAt: at(90) }), '');
  assert.match(why({ ...miss, missAt: at(60) }), /does not describe one/);
});

test('every run of a test counts toward its one total', () => {
  const runs = [{ approval: 'a', runId: '1', neurons: 400 }, { approval: 'a', runId: '2', neurons: 100 }, { approval: 'a', runId: '2', neurons: 250 }, { approval: 'b', runId: '3', neurons: 900 }, { approval: 'a', runId: '4', neurons: null, budget: 300 }];
  assert.equal(spentUnder('a', runs), 950);
});

test('live AI, deploys and pushes are refused without what the rules ask for', () => {
  assert.match(sh('cd eval && AI_BUDGET_OK=500 node run-unit.mjs x.csv --agent v3 --only totin_not').why, /names the leader's yes/);
  assert.match(sh('AI_BUDGET_OK=500 APPROVAL=made-up node eval/run-unit.mjs x.csv').why, /no approval "made-up"/);
  assert.match(sh('AI_BUDGET_OK=5 node run.mjs --base x').why, /only through eval\/run-unit/);
  assert.match(sh('curl -X POST https://scouterbot.scouterbot.workers.dev/api/agent3 -d @b.json').why, /only through eval\/run-unit/);
  for (const free of ['--selftest', '--truth', '--estimate', '--tools-check', '--regrade 1']) assert.ok(sh(`node eval/run-unit.mjs x.csv ${free}`).ok, free);
  assert.ok(!sh('cd worker && npx wrangler deploy 2>&1 | tail -1').ok);
  assert.ok(!sh('npx wrangler rollback abc').ok);
  assert.match(sh('git commit -m "x" && git push origin HEAD').why, /separate command/);
  assert.match(sh('git push --force').why, /no forced/);
  assert.ok(sh('git commit -m "then git push and wrangler deploy"').ok, 'naming a command is not running it');
  assert.ok(sh('git log --oneline -3 && ls').ok);
});

test('code goes through Edit and Write; graders and rules need a yes; secrets and held-out answers stay unread', () => {
  for (const c of ["sed -i 's/a/b/' worker/src/agent-v3.js", 'echo x >> extension/src/agent/tools.js', "cat > fix.py <<'E'\nopen('worker/src/agent-v3.js','w').write(s)\nE", "node -e \"require('fs').writeFileSync('eval/run-unit.mjs', s)\"", "'x' | Set-Content worker/src/index.js"])
    assert.match(sh(c).why, /Edit and Write tools/, c);
  for (const c of ['grep -n foo worker/src/agent-v3.js > out.txt', 'node --check worker/src/index.js 2>&1', "cat > look.mjs <<'E'\nimport { grade } from '../eval/unit-grade.mjs';\nconsole.log(1)\nE", 'git checkout abc -- worker/src/agent-v3.js']) assert.ok(sh(c).ok, `${c}: ${sh(c).why}`);
  assert.match(ask('Edit', { file_path: 'C:\\p\\v2\\eval\\unit-grade.mjs' }).why, /only with the leader's yes|^$/);
  assert.match(ask('Write', { file_path: 'C:\\p\\v2\\eval\\approvals.json' }).why, /written only by/);
  assert.match(sh('echo "[]" > eval/approvals.json').why, /written only by/);
  assert.match(ask('Read', { file_path: 'C:\\p\\worker\\.scouterbot-secrets.txt' }).why, /token/);
  assert.match(sh('cat worker/.scouterbot-secrets.txt').why, /never printed/);
  assert.match(ask('Read', { file_path: 'C:\\Users\\me\\holdout-questions.txt' }).why, /held-out/);
  assert.match(ask('Read', { file_path: 'C:\\p\\eval\\runs\\1\\trajectories\\H4-r1.json' }).why, /held-out/);
  assert.ok(ask('Read', { file_path: 'C:\\p\\worker\\src\\index.js' }).ok);
});
