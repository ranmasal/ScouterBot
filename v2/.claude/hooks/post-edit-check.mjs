// PostToolUse hook (Edit / Write / MultiEdit): after a JavaScript file changes, check its syntax and run the
// matching test suite, and hand any failure straight back so it is fixed now, not found days later.
// Why: scripted edits repeatedly broke regexes (\s -> s, \d -> d) and the damage was found much later.
// Exit 0 = fine or nothing to check. Exit 2 = problem; stderr goes back to Claude.
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..'); // v2/
const input = await new Promise((ok) => { let s = ''; process.stdin.on('data', (d) => (s += d)); process.stdin.on('end', () => ok(s)); });
let file = '';
try { const j = JSON.parse(input || '{}'); file = (j.tool_input && j.tool_input.file_path) || (j.tool_response && j.tool_response.filePath) || ''; } catch { process.exit(0); }
if (!file || !/\.(m|c)?js$/i.test(file)) process.exit(0);
file = resolve(file);
const rel = relative(root, file);
if (rel.startsWith('..') || /(^|[\\/])(node_modules|vendor|\.dryrun|\.wrangler)[\\/]/.test(rel) || !existsSync(file)) process.exit(0);

const problems = [];
const check = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' });
if (check.status !== 0) problems.push(`Syntax check failed for ${rel}:\n${(check.stderr || check.stdout).trim()}`);

// Which suite: the top folder decides. Extension tests that need jsdom (not installed) are left out on purpose.
const top = rel.split(sep)[0];
const JSDOM = new Set(['markdown.test.js', 'privacy-review.test.js', 'privacy-round3.test.js', 'reader.test.js']);
let suite = null;
if (top === 'worker') suite = { cwd: join(root, 'worker'), files: readdirSync(join(root, 'worker', 'test')).filter((f) => f.endsWith('.test.js')) };
if (top === 'extension') suite = { cwd: join(root, 'extension'), files: readdirSync(join(root, 'extension', 'test')).filter((f) => f.endsWith('.test.js') && !JSDOM.has(f)) };
// eval.test.mjs (the older chat eval's CLI test) crashes Node on Windows at child exit (libuv UV_HANDLE_CLOSING),
// failing before any change of ours (checked 2026-12-07); left out here until it is fixed, so it doesn't block every edit.
if (top === 'eval') suite = { cwd: join(root, 'eval'), files: readdirSync(join(root, 'eval', 'test')).filter((f) => f.endsWith('.test.mjs') && f !== 'eval.test.mjs') };
if (suite && !problems.length) {
  const t = spawnSync(process.execPath, ['--test', '--no-warnings', ...suite.files.map((f) => join('test', f))], { cwd: suite.cwd, encoding: 'utf8', timeout: 120000 });
  if (t.status !== 0) {
    const out = (t.stdout || '') + (t.stderr || '');
    const failing = out.split('\n').filter((l) => /✖|not ok|error:|expected|actual/i.test(l)).slice(0, 40).join('\n');
    problems.push(`${top} tests failed after editing ${rel}:\n${failing || out.slice(-3000)}`);
  }
}
if (problems.length) { process.stderr.write(problems.join('\n\n') + '\n'); process.exit(2); }
process.exit(0);
