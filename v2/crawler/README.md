# ScouterBot crawler

A small command-line tool you run on your own Windows PC. It downloads the official
Guide to Safe Scouting (web pages) and Guide to Advancement (PDFs) from scouting.org,
cleans and cuts them into small labelled pieces ("chunks"), and sends them to your
ScouterBot Worker so the assistant can quote them.

It is polite: it identifies itself as "ScouterBot crawler (volunteer tool)", waits 1 second
between requests, and retries on temporary errors. **If scouting.org blocks it (error 403 or
429, or a "verify you are human" page) it stops and tells you. It never tries to get around a block.**
If that happens, wait a day and try again; do not run it repeatedly.

## 1. Install (once)

1. Install Node.js 22 or newer (the "LTS" or "Current" download from https://nodejs.org). Accept the defaults.
2. Open **PowerShell**, then go to this folder, for example:
   `cd "$HOME\Documents\ScouterBot\v2\crawler"`
3. Run `npm install` (downloads the two helper libraries; takes a minute).
4. Optional check that everything works offline: `npm test`

## 2. Dry run (safe; changes nothing)

```powershell
node crawl.mjs --dry-run
```

This downloads the guides and prints how many chunks each source produced, with a few samples.
Nothing is sent anywhere and no files are written. Look at the samples: they should be clean
text beginning with a line like `Guide to Safe Scouting › Camping › Lightning Risk Reduction`,
with no menu or footer text.

Add `--only gss` or `--only gta` to do just one guide.

## 3. Real run

Your admin token is the secret you set up with the Worker. Put it in an environment variable
for this PowerShell window (it is not saved anywhere and never printed):

```powershell
$env:ADMIN_TOKEN = "paste-your-token-here"
node crawl.mjs --worker https://scouterbot.YOURNAME.workers.dev
```

The tool downloads and checks *everything first*; only if all of it works does it send anything.
It sends in groups of 50 chunks (the Worker rejects larger requests). The last group of each source tells the Worker to remove old
chunks that no longer exist on the site, so the index never keeps outdated rules.
A safety check refuses to continue if a source suddenly has less than half the chunks the Worker
already holds (usually a sign the website layout changed); use `--force` only if you are sure.

Other options: `--out chunks.json` also saves the chunks to a file; `--from-dir folder`
reads saved files instead of downloading (files named like the last part of the URL, e.g.
`gss07.html`, `gta-section-1.pdf`, `toc.html`).

Safety rules built into the downloader: if a page redirects, the tool follows it only within
`scouting.org` / `*.scouting.org` (including `filestore.scouting.org`), only over https, for at most
5 hops; anything else stops with a clear message and nothing is pushed. `sources.json` is also checked
before anything runs: every address must be an `https://` URL with no `..` segments (absolute or local
file paths are refused) and ids must be 1-32 letters, digits, `_` or `-`. With `--from-dir`, file names
are derived from the last part of each URL and anything that would leave that folder is refused.

Exit codes: 0 success, 1 error, 2 wrong command, 3 blocked by the website, 4 the Worker refused
the push (wrong token?), 5 safety check stopped it.

## 4. Adding another source (no code needed)

Open `sources.json` in Notepad and copy one of the entries. Fields:

- `id` – short name (becomes the chunk `source`, e.g. `merit-badges`). Use it with `--only`.
- `docTitle` – shown to users in citations.
- `type` – `html` (web pages with headings) or `pdf`.
- `urls` – a list. Each item is a plain address, `{ "url": "...", "title": "..." }`, or a numbered
  range: `{ "pattern": "https://site/page{n}/", "from": 1, "to": 14, "pad": 2, "skip": [9] }`.
- `probe` (pdf) – `{ "pattern": "...{n}.pdf", "start": 1, "min": 1, "max": 40 }` keeps trying
  the next number until the site says "not found".
- `toc` (html) – a table-of-contents page, used to add `#anchor` links to citations.
- `parser` – hints. HTML: `h1Strip` (regex removed from the page title), `removeSelectors`
  (extra CSS selectors to delete), `noiseLines` (regexes for junk lines). PDF: `split`
  (`decimal` = split on numbers like 4.2.1.2, `flat` = whole file is one titled section),
  `preambleLabel`, `headerPatterns` (regexes for running page headers).

Then run `node crawl.mjs --dry-run --only your-id` and check the samples.

## 5. Run it monthly (Windows Task Scheduler)

1. Create `run-crawler.ps1` next to `crawl.mjs`:
   ```powershell
   Set-Location $PSScriptRoot
   $env:ADMIN_TOKEN = "paste-your-token-here"
   node crawl.mjs --worker https://scouterbot.YOURNAME.workers.dev *>> crawl-log.txt
   ```
   (The token is stored in this file, so keep the folder private.)
2. Open **Task Scheduler** > **Create Basic Task...**. Name: `ScouterBot crawl`.
3. Trigger: **Monthly**, pick a day (say the 2nd) and a time when the PC is on.
4. Action: **Start a program**. Program: `powershell.exe`. Arguments:
   `-NoProfile -ExecutionPolicy Bypass -File "C:\full\path\to\crawler\run-crawler.ps1"`
5. Finish. Open the task's Properties and tick **Run task as soon as possible after a scheduled
   start is missed**, so a PC that was off still runs it.
6. Check `crawl-log.txt` now and then. A "STOPPED: Blocked" line means wait and retry later.

## Notes for maintainers

- Chunks: at most 1500 characters (hard limit 1800), never crossing a heading, 150-character
  overlap only when one section has to be split. Each chunk text begins with
  `<docTitle> › <breadcrumb>`. Ids and hashes follow `docs/API.md`.
- The real scouting.org page markup could not be tested from the build environment; see the
  tool's report for which parts are most likely to need `sources.json` hints.
