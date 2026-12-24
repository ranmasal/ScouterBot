// PreToolUse hook (Bash, PowerShell, Read, Grep, Edit, Write), for the main session and for helper agents alike.
// Refuses what the project rules forbid instead of relying on anyone remembering them (leader, 2026-12-24).
// Exit 0 = allowed. Exit 2 = refused; stderr goes back to Claude. guard-installs-and-ai.mjs keeps its own two rules.
import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, readFileSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { ROOT, DEPLOYS, LIVE_KINDS, approvalProblems, readApprovals, readDeploys, validApproval } from './rules-lib.mjs';

const input = await new Promise((ok) => { let s = ''; process.stdin.on('data', (d) => (s += d)); process.stdin.on('end', () => ok(s)); });
let j;
try { j = JSON.parse(input || '{}'); } catch { process.stderr.write('Blocked: the rules check could not read this call.\n'); process.exit(2); }
const tool = String(j.tool_name || ''), a = j.tool_input || {};
const refuse = (msg) => { process.stderr.write(`Blocked by a project rule: ${msg}\n`); process.exit(2); };
const git = (...args) => { const r = spawnSync('git', ['-C', ROOT, ...args], { encoding: 'utf8', maxBuffer: 1 << 28 }); return r.status === 0 ? r.stdout : null; };

const GRADERS = /(^|[\\/])eval[\\/](unit-grade\.mjs|unit-questions[\w-]*\.json|v3-tool-oracle\.json)$/i;
const RULE_FILES = /(^|[\\/])(CLAUDE\.md|\.claude[\\/](settings(\.local)?\.json|hooks[\\/][\w.-]+)|eval[\\/]approve\.mjs)$/i;
const SECRET = /\.scouterbot-secrets/i;
const HELD_OUT = /(hold-?out|held-?out)[\w .-]*\.(txt|md|json)$|[\\/]trajectories[\\/]H\d+/i;

// ---- files ----
const path = String(a.file_path || a.path || '');
if (tool === 'Read' || tool === 'Grep') {
  if (SECRET.test(path)) refuse('the admin token file is never read into the conversation. Pass its path to a script that does not print it.');
  if (HELD_OUT.test(path)) refuse('held-out questions and their answers are never read by Claude.');
  process.exit(0);
}
if (/^(Edit|Write|MultiEdit|NotebookEdit)$/.test(tool)) {
  if (GRADERS.test(path) && !validApproval('grader')) refuse('graders, expected answers and question files change only with the leader\'s yes. Record it: node eval/approve.mjs add <id> --kind grader');
  if (RULE_FILES.test(path) && existsSync(path) && !validApproval('rules')) refuse('the rules and the checks that enforce them change only with the leader\'s yes. Record it: node eval/approve.mjs add <id> --kind rules');
  if (/[\\/]eval[\\/](approvals\.json|deploys\.jsonl)$/i.test(path)) refuse('the approval and deploy records are written only by eval/approve.mjs and this check.');
  process.exit(0);
}
if (tool !== 'Bash' && tool !== 'PowerShell') process.exit(0);

// ---- shell commands ----
const cmd = String(a.command || '');
// What is run, without quoted text and heredoc bodies (a commit message that names a command does not run it).
const bare = cmd.replace(/<<-?\s*(['"]?)(\w+)\1[\s\S]*?\n\s*\2(?=\n|$)/g, ' ').replace(/"(?:[^"\\]|\\.)*"|'[^']*'/g, '""');
const envOf = (name) => (cmd.match(new RegExp(`\\b${name}\\s*=\\s*["']?([\\w.-]+)`)) || [])[1];

if (SECRET.test(cmd) && /\b(cat|head|tail|less|more|sed|awk|grep|rg|type|strings|xxd|od|Get-Content|gc|Select-String)\b[^;&|\n]*scouterbot-secrets/i.test(cmd)) refuse('the admin token file is never printed.');
if (/\b(cat|head|tail|less|more|sed|awk|grep|rg|type|Get-Content|gc|Select-String)\b[^;&|\n]*(hold-?out|held-?out)[\w.-]*\.(txt|md|json)/i.test(cmd)) refuse('held-out questions and their answers are never read by Claude.');

// Code through a shell script: backslashes get lost and the tests do not run after the change.
const CODE = String.raw`[^\s"'\`;|&<>()]*(?:worker|extension|eval|\.claude)[\\/][^\s"'\`;|&<>()]*\.(?:m|c)?js(?!\w)`;
const code = new RegExp(CODE, 'i');
const writes = [
  new RegExp(String.raw`\bsed\s+(?:-\w+\s+)*-i[^\n]*${CODE}`, 'i'),
  new RegExp(String.raw`(?:^|[^=\-<>0-9&])>{1,2}\s*["']?${CODE}`, 'i'),
  new RegExp(String.raw`\btee\s+(?:-a\s+)?["']?${CODE}`, 'i'),
  new RegExp(String.raw`\b(?:Set-Content|Add-Content|Out-File)\b[^\n]*${CODE}`, 'i'),
];
const scripted = /open\([^)]*['"][wa]\+?b?['"]|\bwriteFileSync\(|\bappendFileSync\(|\.write_text\(/.test(cmd) && code.test(cmd.replace(/\bfrom\s+['"][^'"]*['"]|\bimport\(['"][^'"]*['"]\)/g, ' '));
if (writes.some((re) => re.test(cmd)) || scripted) refuse('code is changed with the Edit and Write tools, not through shell scripts (backslashes get lost, and the tests do not run after the change).');
if (/(approvals\.json|deploys\.jsonl)/.test(cmd) && (/>{1,2}\s*["']?[^\s"']*(approvals\.json|deploys\.jsonl)/.test(cmd) || /open\([^)]*['"][wa]|writeFileSync\(|\bsed\s+(?:-\w+\s+)*-i/.test(cmd))) refuse('the approval and deploy records are written only by eval/approve.mjs and this check.');

// Live AI: only the runner, because only the runner holds a test to its approved total and scope.
const FREE = /--(truth|selftest|estimate|history|regrade|tools-check|check)\b/;
const runs = bare.split(/[;&|\n]+/).filter((s) => /\bnode\b[^\n]*\brun-unit\.mjs\b/i.test(s) && !/--check\s+\S*run-unit/.test(s) && !FREE.test(s));
if (/\bnode\b[^;&|\n]*\b(run|run-interpret|stump|speed|agentlive[\w-]*)\.mjs\b/i.test(bare) || /scouterbot[\w.-]*\.workers\.dev\/api\/(agent|chat|troop|interpret)/i.test(cmd) && /\b(curl|fetch|Invoke-WebRequest|Invoke-RestMethod|iwr|irm)\b/i.test(cmd) || /\bwrangler\s+ai\s+run\b/i.test(bare))
  refuse('live AI is called only through eval/run-unit.mjs, which holds a test to its approved total.');
if (runs.length) {
  const id = envOf('APPROVAL');
  if (!id) refuse('a live run names the leader\'s yes: APPROVAL=<id> (record it with node eval/approve.mjs add).');
  const a0 = readApprovals().find((x) => x.id === id);
  const why = approvalProblems(id);
  if (a0 && !LIVE_KINDS.includes(a0.kind)) why.push(`a "${a0.kind}" approval does not cover a live run`);
  if (why.length) refuse(`approval "${id}" does not count:\n- ${why.join('\n- ')}`);
}

// Deploys: committed, tested, one change per approval; or going back to code that was live or committed before.
if (/(^|[;&|(\n])\s*(?:\w+=\S+\s+)*(?:npx\s+)?wrangler\s+(?:deploy|publish|rollback)\b/i.test(bare) || /\bdeploy\.ps1\b|RUN-ME-deploy/i.test(bare)) {
  if ((git('status', '--porcelain', '--', 'worker/src', 'worker/wrangler.toml') || '').trim()) refuse('commit the Worker first: what is live must be in git.');
  const tree = (git('rev-parse', 'HEAD:./worker/src') || '').trim();
  const undo = envOf('UNDO_TO'), id = envOf('APPROVAL');
  if (undo) {
    if ((git('rev-parse', `${undo}:./worker/src`) || '').trim() !== tree) refuse(`this is not the Worker of ${undo}. Going back means exactly that code; anything else is a new change and needs its own yes.`);
  } else {
    if (!id) refuse('a deploy names the leader\'s yes (APPROVAL=<id>), or the commit it goes back to (UNDO_TO=<commit>).');
    const why = approvalProblems(id);
    if (why.length) refuse(`approval "${id}" does not count:\n- ${why.join('\n- ')}`);
    if (readDeploys().some((d) => d.approval === id && d.tree !== tree)) refuse(`approval "${id}" already put a different change live. One change per yes.`);
  }
  const t = spawnSync(process.execPath, ['--test', ...readdirSync(join(ROOT, 'worker', 'test')).filter((f) => f.endsWith('.test.js')).map((f) => join('test', f))], { cwd: join(ROOT, 'worker'), encoding: 'utf8', timeout: 90000 });
  if (t.status !== 0) refuse('the Worker tests do not pass.');
  appendFileSync(DEPLOYS, JSON.stringify({ at: new Date().toISOString(), approval: id || null, undoTo: undo || null, tree }) + '\n');
}

// Pushes: on their own, so what goes up can be read first. The repository is public.
if (/\bgit\b[^;&|\n]*\spush\b/.test(bare)) {
  if (/\bgit\b[^;&|\n]*\s(commit|merge|rebase|cherry-pick|am)\b/.test(bare)) refuse('push in a separate command, after the commit, so what goes up can be checked for names.');
  if (/\s(--force\b|-f\b|--no-verify\b|--force-with-lease\b)/.test(bare)) refuse('no forced or unchecked pushes.');
  const range = '@{u}..HEAD';
  const diff = git('diff', '-U0', range, '--', '..'), log = git('log', '--format=%B', range);
  if (diff === null || log === null) refuse('could not read what would be pushed, so it cannot be checked for names.');
  // Name words from the leader's own report files. Only counts and places are printed, never the names.
  const down = join(homedir(), 'Downloads');
  const files = existsSync(down) ? readdirSync(down).filter((f) => /^Troop[ _]?\d*.*\.csv$/i.test(f)) : [];
  const names = new Set(), people = new Set();
  for (const f of files) {
    const rows = readFileSync(join(down, f), 'utf8').split(/\r?\n/).map((l) => (l.match(/("([^"]|"")*"|[^,]*)(,|$)/g) || []).map((c) => c.replace(/,$/, '').replace(/^"|"$/g, '').trim()));
    const h = rows.findIndex((r) => r.some((c) => /first ?name|last ?name/i.test(c)));
    if (h < 0) continue;
    const cols = rows[h].map((c, i) => (/first ?name|last ?name|nick ?name|approved by|completed by|counselor/i.test(c) && !/date|approved$/i.test(c) ? i : -1)).filter((i) => i >= 0);
    const fi = rows[h].findIndex((c) => /first ?name/i.test(c)), li = rows[h].findIndex((c) => /last ?name/i.test(c));
    if (fi >= 0 && li >= 0) for (const r of rows.slice(h + 1)) if (r[fi] && r[li]) people.add(`${r[fi]}|${r[li]}`.toLowerCase());
    for (const r of rows.slice(h + 1)) for (const i of cols) for (const w of String(r[i] || '').match(/[A-Za-z][A-Za-z'-]{3,}/g) || []) names.add(w.toLowerCase());
  }
  for (const w of ['true', 'false', 'none', 'null', 'troop', 'scout', 'council', 'leader', 'unit']) names.delete(w);
  if (names.size < 20) refuse('the troop\'s report files were not found in Downloads, so the push cannot be checked for names.');
  const added = [...diff.split('\n').filter((l) => /^\+(?!\+\+)/.test(l)), ...log.split('\n').filter((l) => !/^Co-Authored-By:/i.test(l))];
  const hits = new Set();
  for (const l of added) for (const w of l.toLowerCase().match(/[a-z][a-z'-]{3,}/g) || []) if (names.has(w)) hits.add(w);
  // An ordinary word that is also someone's name ("grant", "young") is already all over the public files; a new one is not.
  const fresh = [...hits].filter((w) => !(git('grep', '-liw', '-e', w, '@{u}', '--', '..') || '').trim());
  // A first and last name side by side is a person, however ordinary the words are ("Will Young").
  const flat = ` ${added.join(' ').toLowerCase().replace(/[^a-z'-]+/g, ' ')} `;
  const whole = [...people].filter((p) => { const [f, l] = p.split('|').map((x) => x.replace(/[^a-z'-]+/g, ' ').trim()); return f && l && (flat.includes(` ${f} ${l} `) || flat.includes(` ${l} ${f} `)); }).length;
  if (whole) refuse(`${whole} full name(s) from the troop's reports are in what would be pushed (not shown here). Replace them with Scout codes or made-up names.`);
  if (fresh.length) refuse(`${fresh.length} word(s) in what would be pushed match a name in the troop's reports (not shown here). Replace them with Scout codes or made-up names.`);
  const token = existsSync(join(ROOT, 'worker', '.scouterbot-secrets.txt')) ? (readFileSync(join(ROOT, 'worker', '.scouterbot-secrets.txt'), 'utf8').match(/=\s*(\S{12,})/g) || []).map((x) => x.replace(/^=\s*/, '')) : [];
  if (token.some((k) => diff.includes(k))) refuse('the admin token is in what would be pushed.');
  const touched = (git('diff', '--name-only', range, '--', '..') || '').split('\n').filter(Boolean);
  if (touched.some((f) => GRADERS.test(f)) && !readApprovals().some((x) => x.kind === 'grader' && x.at > (git('log', '-1', '--format=%cI', '@{u}') || ''))) refuse('graders or expected answers changed without a recorded yes from the leader.');
  if (!/bge-base-en-v1\.5/.test(git('show', 'HEAD:./worker/wrangler.toml') || '')) refuse('the embed model must stay @cf/baai/bge-base-en-v1.5.');
}
process.exit(0);
