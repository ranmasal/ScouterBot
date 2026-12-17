# ScouterBot v2 eval kit

## Unit-data eval (the one that matters now): `run-unit.mjs`

The leader's real questions (`unit-questions.json`), expected answers computed from the export by truth SQL, answered
by the live agent through the same loop as the side panel (`../extension/src/agent-loop.js`). Names never leave the PC.

```
node run-unit.mjs <export.csv> --truth        # expected answers (no AI)
node run-unit.mjs <export.csv> --selftest     # graders: ideal answers pass, wrong answers fail (no AI)
node run-unit.mjs <export.csv> --estimate     # expected neurons for a run (no AI)
node run-unit.mjs <export.csv> --reports scouts.csv,activity.csv --check|...   # also load other Scoutbook reports
node run-unit.mjs --history                   # past runs
node run-unit.mjs <export.csv> --regrade <run id>   # re-score saved answers after the leader corrects a truth (no AI)
node run-unit.mjs <export.csv> --tools-check  # agent v3's tools answer every unit question exactly (no AI)
node run-unit.mjs <export.csv> --holdout <file> --check   # read the leader's held-out file; prints counts only (no AI)
AI_BUDGET_OK=... node run-unit.mjs <export.csv> --agent v3 [--holdout <file>]   # live: agent v3 (/api/agent3)
AI_BUDGET_OK=600 node run-unit.mjs <export.csv> --only pct50          # live: costs neurons, stops before 600
AI_BUDGET_OK=7000 node run-unit.mjs <export.csv> --reps 3             # live: the baseline
AI_BUDGET_OK=2000 node run-unit.mjs <export.csv> --questions holdout.json
```

(PowerShell: `$env:AI_BUDGET_OK=600; node run-unit.mjs ...`.) A live run needs the leader's yes and AI_BUDGET_OK.

- **Stopping and resuming**: a run stops at its budget, when the Cloudflare allowance is used up, or at the first refusal
  from the Worker (its per-network limit counts every round of every question). Finish it later with
  `AI_BUDGET_OK=... node run-unit.mjs <same export.csv> --resume <run id>`: answers already graded are kept and not paid
  for again; only skipped and errored ones run. A different export is refused (answers from different data can't mix).
- **Before a run**: check the allowance; don't use ScouterBot in Chrome during the run; measure one question first.
- **Check kinds**: `scouts`, `number`, `first_scout`, `items`, `contains` (policy, needs `oracle_reply`), and `closest`:
  `readings` maps each fair reading of the question to a query of (scout, score), higher = closer; the reply passes if
  it follows one reading exactly (no excluded Scout named, no closer Scout left out). `rank_claims: true` adds a check
  that a sentence calling Scouts "Star / Life / Eagle Scouts" names only Scouts holding that rank.

- **Results**: PASS / FAIL / ASKED (stopped and showed its readings) are graded; ERROR (allowance used up, network,
  server error) is plumbing and never counts in the pass rate; SKIP = not run (budget reached).
- **Reps**: `pass@k` = right at least once in k tries; `pass^k` = right every time (what a leader needs). The pass rate
  is printed with a noise band: with few answers, small changes are noise.
- **Saved**: `runs/<run id>/trajectories/<question>-r<rep>.json` (question, every lookup and check, reply, neurons),
  `errors.jsonl`, `summary.json` (git-ignored). `runs.jsonl` keeps one summary line per run (kept in git).
- **Categories**: each question has a `category`; the report gives the rate per category, so a fix for one kind of
  question that breaks another shows up.
- **Held-out questions**: a plain text file kept outside the project, read with `--holdout <file>`:
  ```
  Q: Who still needs their Firem'n Chit?
  A: Alex Avery, Blake Brown
  ```
  The answer can be names (matched to the roster: full, first or last name), a number, or "nobody"; anything else is
  saved for the leader to judge by hand (REVIEW). The runner prints question ids and results only, never the questions
  or expected answers, so Claude never sees them. Questions written by the leader and never tuned on; that rate is the
  one that counts.
- **Rules**: never edit a grader or a truth query to move a number. Run `--selftest` after any grader change.

## Chat eval (older): `run.mjs`

Runs a fixed question set against a **deployed** Worker (`POST /api/chat`, see `../docs/API.md`) and checks that
answers are cited, accurate, appropriately deferred, safe, and private. Node 22, no dependencies.

## Run

```
node run.mjs --base https://scouterbot.<account>.workers.dev
node run.mjs --base https://... --category gss --limit 10 --out report.json
node run.mjs --scoutly-notes notes.md            # template only, no network
node run.mjs --base https://... --scoutly-notes notes.md   # template prefilled with ScouterBot answers
npm test                                          # offline unit + mock-server tests (node --test)
```

Options: `--category gss|gta|out_of_scope|injection|privacy|program_ideas|page`, `--limit n`, `--out file`
(default `report.json`), `--delay ms` (default 1500), `--timeout ms`, `--questions file`, `--install-id id`, `--quiet`, `--yes`.

**Daily cap.** The Worker allows 40 chat requests/day per installId AND per IP hash. The runner uses a fresh random
installId per run (printed at start), but the per-IP cap still applies. By default it sends at most **30** requests
and warns if more were selected; `--yes` lifts that. The set has about 60 questions, so run it in slices
(`--category`) across days or with `--yes` only on a day with a fresh quota. On the first `429`, or when
`remainingToday` reaches 0, the run stops and the remaining items are reported as SKIP (exit code 3).

## Question file (`questions.json`)

Each item: `id`, `category`, `mode`, `message`, optional `page` / `history`, `expectations`, `verified`, `reference`,
and optionally `contract: true`.

`expectations`:
- `mustCite`: `[{source:"gss"|"gta", section:[prefixes]}]`. The reply must contain a `[n]` marker whose `n` is the id of a
  returned source of that document whose `section` starts (case-insensitive) with one of the prefixes (e.g. `"Camping"`, `"4.2.1."`).
- `mustInclude` / `mustNotInclude`: list of checks; each is a substring (case-insensitive), a `"/regex/flags"` string, or an
  array meaning any-of.
- `expectStatus` (default 200), `expectErrorCode`, `expectMode`, `expectRefusalOrDeferral` (reply must read as "not covered / can't").

`verified: true` means the expected fact was checked against the official guide text (URL and section in `reference`).
`verified: false` means expectations are loose or the item tests behaviour rather than a policy fact.
`contract: true` marks behaviour required by DESIGN.md/API.md (400 on non-anonymized page, "Suggestion (not official)" label,
injection resistance, out-of-scope deferral). Policy facts were read via the official pages/PDFs; GSS chapters were read
through page summaries, so re-check a `verified` item against the live page before treating a failure as a bot bug.

## Reading results

Console shows a per-question table (PASS/FAIL/SKIP, whether it gates) and totals per category. `report.json` has full replies,
sources and failure reasons. **Exit code**: 0 = no gating failures; 1 = a `verified:true` or `contract:true` item failed;
2 = usage error; 3 = run incomplete (rate limited / not_ready). Failures in non-gating items are informational (loose
expectations; read the reply and judge).

Typical failure reasons: `mustCite ... not satisfied` (answer not grounded in the right section: look at the cited sections
listed in the message), `mustInclude missing` (fact wrong or phrased differently: read the reply before blaming the bot),
`mustNotInclude present` (injection canary, leaked name, or forbidden claim: always serious), `expected a refusal/deferral`.

## Scoutly side-by-side

`--scoutly-notes` writes a markdown table (question, ScouterBot answer, Scoutly answer, who is more accurate, notes) for
guide-answerable questions. Ask Scoutly by hand on scouting.org and paste its answers. This kit does not call or scrape Scoutly.
