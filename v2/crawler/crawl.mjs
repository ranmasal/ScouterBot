#!/usr/bin/env node
// ScouterBot crawler: fetch official guides -> clean -> chunk -> push to the Worker.
import { parseArgs } from 'node:util';
import { writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { Fetcher, BlockedError } from './lib/net.mjs';
import { loadSources, makeLoader, buildSource } from './lib/sources.mjs';
import { pushSource, previousCount, normalizeWorkerUrl, PushError } from './lib/push.mjs';

export const EXIT = { OK: 0, ERROR: 1, USAGE: 2, BLOCKED: 3, PUSH: 4, SANITY: 5 };

const HELP = `ScouterBot crawler (volunteer tool)

Usage:
  node crawl.mjs --worker https://YOUR-WORKER.workers.dev   (token from env ADMIN_TOKEN)
  node crawl.mjs --dry-run                                  (fetch + parse, print counts, write nothing)

Options:
  --worker <url>     Worker base URL (https). Pushes chunks to POST /admin/ingest
  --token <token>    Admin token. Prefer the ADMIN_TOKEN environment variable
  --only <ids>       Only these source ids, comma separated (e.g. gss or gss,gta)
  --dry-run          Print per-source chunk counts and samples; push nothing, write nothing
  --out <file>       Also write all chunks to this JSON file
  --from-dir <dir>   Parse saved files (gss01.html, gta-section-1.pdf ...) instead of fetching
  --sources <file>   Alternative sources file (default: sources.json next to crawl.mjs)
  --delay-ms <n>     Delay between web requests (default and minimum 1000)
  --force            Push even if a source shrank by more than half versus what the Worker holds
  --help
`;

export async function main(argv, opts = {}) {
  const env = opts.env ?? process.env;
  const out = opts.stdout ?? ((s) => process.stdout.write(s + '\n'));
  const err = opts.stderr ?? ((s) => process.stderr.write(s + '\n'));
  const here = path.dirname(fileURLToPath(import.meta.url));

  let v;
  try {
    ({ values: v } = parseArgs({
      args: argv,
      options: {
        worker: { type: 'string' },
        token: { type: 'string' },
        only: { type: 'string' },
        'dry-run': { type: 'boolean', default: false },
        out: { type: 'string' },
        'from-dir': { type: 'string' },
        sources: { type: 'string' },
        'delay-ms': { type: 'string' },
        force: { type: 'boolean', default: false },
        help: { type: 'boolean', default: false },
      },
    }));
  } catch (e) {
    err(`Error: ${e.message}\n\n${HELP}`);
    return EXIT.USAGE;
  }
  if (v.help) return out(HELP), EXIT.OK;

  const token = v.token || env.ADMIN_TOKEN;
  const dry = v['dry-run'];
  if (!dry && !v.out && !v.worker) {
    err('Error: nothing to do. Give --worker (to push), --out (to save a file) or --dry-run.\n\n' + HELP);
    return EXIT.USAGE;
  }
  let worker = null;
  if (v.worker && !dry) {
    try {
      worker = normalizeWorkerUrl(v.worker);
    } catch (e) {
      err(`Error: ${e.message}`);
      return EXIT.USAGE;
    }
    if (!token) {
      err('Error: no admin token. Set the ADMIN_TOKEN environment variable (preferred) or pass --token.');
      return EXIT.USAGE;
    }
  }
  const delayMs = Math.max(1000, Number(v['delay-ms'] ?? 1000) || 1000);

  let sources;
  try {
    sources = await loadSources(v.sources || path.join(here, 'sources.json'));
  } catch (e) {
    err(`Error reading sources: ${e.message}`);
    return EXIT.USAGE;
  }
  if (v.only) {
    const want = v.only.split(',').map((s) => s.trim()).filter(Boolean);
    const unknown = want.filter((w) => !sources.some((s) => s.id === w));
    if (unknown.length) {
      err(`Error: unknown source id(s) for --only: ${unknown.join(', ')}. Known: ${sources.map((s) => s.id).join(', ')}`);
      return EXIT.USAGE;
    }
    sources = sources.filter((s) => want.includes(s.id));
  }

  const log = (s) => err(s);
  const fetcher = new Fetcher({ fetchImpl: opts.fetchImpl ?? globalThis.fetch, sleep: opts.sleep, delayMs, log });
  const loader = makeLoader({ fromDir: v['from-dir'], fetcher });
  const fetchedAt = (opts.now ? opts.now() : new Date()).toISOString();

  // Phase 1: fetch + parse EVERYTHING first. Nothing is pushed unless all selected sources parse.
  const built = [];
  try {
    for (const src of sources) {
      err(`Source ${src.id}: ${src.docTitle}`);
      const r = await buildSource(src, { loader, fetchedAt, log });
      for (const w of r.warnings) err(`  warning: ${w}`);
      if (!r.chunks.length) throw new Error(`Source ${src.id} produced 0 chunks - refusing to continue (the site layout may have changed). Nothing was pushed.`);
      built.push({ src, ...r });
    }
  } catch (e) {
    if (e instanceof BlockedError) {
      err(`\nSTOPPED: ${e.message}\nNothing was pushed.`);
      return EXIT.BLOCKED;
    }
    err(`\nError: ${e.message}\nNothing was pushed.`);
    return EXIT.ERROR;
  }

  if (dry) {
    out('DRY RUN - nothing pushed, nothing written.');
    for (const b of built) {
      const lens = b.chunks.map((c) => c.text.length);
      out(`\n[${b.src.id}] ${b.chunks.length} chunks from ${b.pages} file(s); chunk size min/avg/max = ${Math.min(...lens)}/${Math.round(lens.reduce((a, c) => a + c, 0) / lens.length)}/${Math.max(...lens)}`);
      const picks = [0, Math.floor(b.chunks.length / 2), b.chunks.length - 1].filter((x, i, a) => a.indexOf(x) === i);
      for (const i of picks) {
        const c = b.chunks[i];
        out(`  - ${c.section}\n    ${c.url}\n    ${c.text.slice(0, 300).replace(/\n/g, '\n    ')}${c.text.length > 300 ? '...' : ''}`);
      }
    }
    return EXIT.OK;
  }

  if (v.out) {
    try {
      await writeFile(v.out, JSON.stringify(built.flatMap((b) => b.chunks), null, 2));
      err(`Wrote ${built.reduce((a, b) => a + b.chunks.length, 0)} chunks to ${v.out}`);
    } catch (e) {
      err(`Error writing ${v.out}: ${e.message}`);
      return EXIT.ERROR;
    }
  }

  if (worker) {
    try {
      // safety net: refuse a final:true run that would wipe most of a source
      if (!v.force) {
        for (const b of built) {
          const prev = await previousCount(worker, b.src.id, { fetchImpl: opts.fetchImpl ?? globalThis.fetch });
          if (prev && b.chunks.length < prev * 0.5) {
            err(`Error: source ${b.src.id} now has ${b.chunks.length} chunks but the Worker holds ${prev}. Looks like a bad parse; nothing was pushed. Use --force if this is intended.`);
            return EXIT.SANITY;
          }
        }
      }
      for (const b of built) {
        const runId = opts.runId ? opts.runId() : randomUUID();
        const r = await pushSource({ worker, token, source: b.src.id, chunks: b.chunks, fetchImpl: opts.fetchImpl ?? globalThis.fetch, sleep: opts.sleep, runId, log });
        out(`${b.src.id}: ${b.chunks.length} chunks pushed (upserted ${r.upserted}, skipped ${r.skipped}, deleted ${r.deleted})`);
      }
    } catch (e) {
      err(`\nPush failed: ${e.message}`);
      return e instanceof PushError ? EXIT.PUSH : EXIT.ERROR;
    }
  }
  return EXIT.OK;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then((code) => process.exit(code));
}
