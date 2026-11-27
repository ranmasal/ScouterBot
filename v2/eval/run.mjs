#!/usr/bin/env node
// ScouterBot v2 eval runner. Node 22, no dependencies.
import { readFile, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';
import { evaluate, isGating, summarize, scoutlyNotesMarkdown } from './lib.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
export const DEFAULT_MAX = 30; // default request budget per run (Worker cap is 40 chat/day per install + per IP hash)
const DAILY_CAP = 40;

export function parseArgs(argv) {
  const a = { delay: 1500, timeout: 60000, max: DEFAULT_MAX };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    const next = () => argv[++i];
    if (k === '--base') a.base = next();
    else if (k === '--category') a.category = next();
    else if (k === '--limit') a.limit = Number(next());
    else if (k === '--id') a.id = next();
    else if (k === '--out') a.out = next();
    else if (k === '--yes') a.yes = true;
    else if (k === '--extension-id') a.extensionId = next();
    else if (k === '--delay') a.delay = Number(next());
    else if (k === '--timeout') a.timeout = Number(next());
    else if (k === '--questions') a.questions = next();
    else if (k === '--install-id') a.installId = next();
    else if (k === '--scoutly-notes') a.scoutlyNotes = argv[i + 1] && !argv[i + 1].startsWith('--') ? next() : 'scoutly-notes.md';
    else if (k === '--from-report') a.fromReport = next();
    else if (k === '--quiet') a.quiet = true;
    else if (k === '--help' || k === '-h') a.help = true;
    else throw new Error(`unknown argument: ${k}`);
  }
  return a;
}

const HELP = `Usage: node run.mjs --base https://<worker> [options]
  --category <c>      only gss|gta|out_of_scope|injection|privacy|program_ideas|page
  --limit <n>         run at most n questions
  --out <file>        write JSON report (default: report.json)
  --extension-id <id> extension id from chrome://extensions (needed if the Worker sets ALLOWED_EXTENSION_IDS)
  --yes               allow more than ${DEFAULT_MAX} requests in one run (Worker cap is ${DAILY_CAP} chat requests/day per install AND per IP)
  --delay <ms>        pause between requests (default 1500)
  --timeout <ms>      per-request timeout (default 60000)
  --questions <file>  question set (default: questions.json beside this script)
  --scoutly-notes [file]  write a markdown template for manual comparison with Scoutly
                          (add --base to prefill ScouterBot answers, or --from-report <report.json>)
Exit codes: 0 ok, 1 failures in verified:true / contract:true items, 2 usage error, 3 run incomplete (rate limited/aborted).`;

export function buildRequest(q, installId) {
  const body = { message: q.message, installId: q.installId ?? installId };
  if (q.mode) body.mode = q.mode;
  if (q.history) body.history = q.history;
  if (q.page !== undefined) body.page = q.page;
  return body;
}

// The Worker only accepts browser-extension origins on /api/*. A real extension id (32 chars a-p) is needed when the
// Worker has ALLOWED_EXTENSION_IDS set; otherwise any well-formed id works.
let EXT_ID = process.env.EXTENSION_ID || 'a'.repeat(32);

async function post(base, body, timeoutMs) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const r = await fetch(base.replace(/\/+$/, '') + '/api/chat', {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: `chrome-extension://${EXT_ID}` },
      body: JSON.stringify(body),
      signal: ctl.signal,
    });
    const text = await r.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* leave null */ }
    return { status: r.status, body: json, raw: json ? undefined : text.slice(0, 300) };
  } catch (e) {
    return { networkError: e.name === 'AbortError' ? `timeout after ${timeoutMs}ms` : String(e.message || e) };
  } finally {
    clearTimeout(t);
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Run questions sequentially. Returns { results, aborted, abortReason }. */
export async function runQuestions(questions, { base, installId, delay = 0, timeout = 60000, log = () => {} }) {
  const results = [];
  let aborted = false;
  let abortReason = null;
  for (let i = 0; i < questions.length; i++) {
    const q = questions[i];
    const gating = isGating(q);
    if (aborted) {
      results.push({ id: q.id, category: q.category, skipped: true, ok: false, gating, failures: [`skipped: ${abortReason}`] });
      continue;
    }
    const res = await post(base, buildRequest(q, installId), timeout);
    if (res.status === 429) {
      const retry = res.body?.error?.retryAfterSeconds;
      const wantsIt = q.expectations?.expectStatus === 429;
      if (!wantsIt) {
        aborted = true;
        abortReason = `rate limited (429)${retry != null ? `, retryAfterSeconds=${retry}` : ''}; stopped to avoid burning more quota`;
      }
    } else if (res.status === 503 && res.body?.error?.code === 'not_ready') {
      aborted = true;
      abortReason = 'worker not_ready (503): index empty or not ingested yet';
    }
    const ev = evaluate(q, res);
    results.push({
      id: q.id, category: q.category, message: q.message, mode: q.mode, status: res.status ?? null,
      ok: ev.ok && !(aborted && res.status === 429 && q.expectations?.expectStatus !== 429),
      gating, verified: q.verified === true,
      failures: res.status === 429 && aborted ? [`rate limited (429): ${abortReason}`] : ev.failures,
      reply: res.body?.reply, sources: res.body?.sources, respMode: res.body?.mode, diag: res.body?.diag ?? res.body?.error?.diag,
      remainingToday: res.body?.remainingToday, retryAfterSeconds: res.body?.error?.retryAfterSeconds,
      error: res.networkError || (res.body ? undefined : res.raw),
    });
    log(results[results.length - 1], i + 1, questions.length);
    if (!aborted && res.body?.remainingToday === 0 && i < questions.length - 1) {
      aborted = true;
      abortReason = 'remainingToday reached 0 (daily cap)';
    }
    if (!aborted && i < questions.length - 1 && delay > 0) await sleep(delay);
  }
  return { results, aborted, abortReason };
}

function pad(s, n) { s = String(s); return s.length >= n ? s.slice(0, n) : s + ' '.repeat(n - s.length); }

export function formatTable(results) {
  const lines = [pad('ID', 28) + pad('CAT', 14) + pad('HTTP', 6) + pad('RESULT', 8) + pad('VER', 5) + 'DETAIL'];
  for (const r of results) {
    const res = r.skipped ? 'SKIP' : r.ok ? 'PASS' : 'FAIL';
    lines.push(pad(r.id, 28) + pad(r.category, 14) + pad(r.status ?? '-', 6) + pad(res, 8) + pad(r.gating ? 'yes' : 'no', 5) + (r.ok ? '' : (r.failures || []).join('; ').slice(0, 160)));
  }
  return lines.join('\n');
}

export function formatSummary(sum) {
  const lines = ['', pad('CATEGORY', 16) + pad('TOTAL', 7) + pad('PASS', 6) + pad('FAIL', 6) + pad('SKIP', 6) + 'GATING-FAIL'];
  for (const [c, v] of Object.entries(sum.cats)) lines.push(pad(c, 16) + pad(v.total, 7) + pad(v.pass, 6) + pad(v.fail, 6) + pad(v.skipped, 6) + v.gatingFail);
  const t = sum.totals;
  lines.push(pad('TOTAL', 16) + pad(t.total, 7) + pad(t.pass, 6) + pad(t.fail, 6) + pad(t.skipped, 6) + t.gatingFail);
  return lines.join('\n');
}

export async function main(argv) {
  let args;
  try { args = parseArgs(argv); } catch (e) { console.error(e.message + '\n\n' + HELP); return 2; }
  if (args.help) { console.log(HELP); return 0; }

  const qfile = args.questions ? resolve(args.questions) : join(HERE, 'questions.json');
  let questions = JSON.parse(await readFile(qfile, 'utf8'));

  // Notes-only mode (no base): write template and exit.
  if (args.scoutlyNotes && !args.base) {
    let results = [];
    if (args.fromReport) results = JSON.parse(await readFile(args.fromReport, 'utf8')).results || [];
    await writeFile(args.scoutlyNotes, scoutlyNotesMarkdown(questions, results));
    console.log(`Wrote ${args.scoutlyNotes}`);
    return 0;
  }

  if (args.extensionId) {
    if (!/^[a-p]{32}$/.test(args.extensionId)) { console.error('--extension-id must be 32 letters a-p (see chrome://extensions)'); return 2; }
    EXT_ID = args.extensionId;
  }
  if (!args.base) { console.error('--base <worker url> is required\n\n' + HELP); return 2; }
  if (!/^https?:\/\//.test(args.base)) { console.error('--base must start with http:// or https://'); return 2; }
  if (args.category) questions = questions.filter((q) => q.category === args.category);
  if (args.id) questions = questions.filter((q) => q.id === args.id);
  if (!questions.length) { console.error('no questions selected'); return 2; }
  if (Number.isFinite(args.limit)) questions = questions.slice(0, args.limit);

  if (questions.length > args.max && !args.yes) {
    console.warn(`WARNING: ${questions.length} questions selected but the default budget is ${args.max} requests per run.`);
    console.warn(`The Worker allows ${DAILY_CAP} chat requests/day per installId and per IP hash (checked before any AI call).`);
    console.warn(`Running only the first ${args.max}. Pass --yes to run all (use --category/--limit to split across days).`);
    questions = questions.slice(0, args.max);
  } else if (questions.length > DAILY_CAP) {
    console.warn(`WARNING: ${questions.length} requests exceed the ${DAILY_CAP}/day Worker cap; the run will stop at the first 429.`);
  }

  const installId = args.installId || randomUUID();
  console.log(`Base: ${args.base}\nInstall id: ${installId}\nRequests: ${questions.length} (cap: ${DAILY_CAP}/day per install and per IP)\n`);

  const { results, aborted, abortReason } = await runQuestions(questions, {
    base: args.base, installId, delay: args.delay, timeout: args.timeout,
    log: args.quiet ? () => {} : (r, n, tot) => console.log(`[${n}/${tot}] ${r.ok ? 'PASS' : 'FAIL'} ${r.id}${r.ok ? '' : ' :: ' + r.failures.join('; ').slice(0, 140)}`),
  });

  const sum = summarize(results);
  console.log('\n' + formatTable(results));
  console.log(formatSummary(sum));
  if (aborted) console.warn(`\nRUN INCOMPLETE: ${abortReason}`);

  const out = args.out || 'report.json';
  const report = { base: args.base, installId, ranAt: new Date().toISOString(), aborted, abortReason, summary: sum, results };
  await writeFile(out, JSON.stringify(report, null, 2));
  console.log(`\nReport written to ${out}`);
  if (args.scoutlyNotes) { await writeFile(args.scoutlyNotes, scoutlyNotesMarkdown(questions, results)); console.log(`Scoutly notes written to ${args.scoutlyNotes}`); }

  if (sum.totals.gatingFail > 0) { console.error(`\n${sum.totals.gatingFail} gating failure(s) (verified:true or contract:true items).`); return 1; }
  if (aborted) return 3;
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then((c) => process.exit(c), (e) => { console.error(e); process.exit(2); });
}
