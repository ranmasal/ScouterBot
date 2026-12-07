# What the Anthropic Basecamp exercises mean for ScouterBot

Reviewed 2026-12-07: `victorsteeb/Basecamp-Exercises` (the link given was `victorsteebs/...`, which does not exist),
cloned to a scratch folder outside OneDrive and read only (nothing in it was run). Sessions read: Claude Code
workshop, Developer Platform, Prompt Rescue, Diagnosing AI Problems ("Meridian"), Building an Eval, Inference
Optimization ("The Margin Call"), and the extensions guide. Also checked against the eval health checklist that ships
with Claude Code's `claude-api` skill.

## The one-paragraph version

Every session makes the same point: **you cannot tell whether a change helped without an eval that runs each case
several times, keeps the cases you never tuned on separate, and separates broken plumbing from wrong answers.** Then
the method: write the symptom down, commit to three hypotheses *before* reading anything, cite the exact line that
confirms each, change one thing, re-run, read the *rate*. We had the opposite loop: one live question, one patch,
hand it to the leader, wait for the next failure. Meridian's headline, "prove it isn't the model before paying for a
bigger one", is the lesson our Llama experiment taught us the expensive way (80-96% of the neurons, one useful fix in
four escalations).

---

## Part A — The ScouterBot agent

### A1. Turn `eval/run-unit.mjs` into a real harness (highest priority)

The test set we built (14 of the leader's questions, truth computed from the export) is the right start. Measured
against the checklist, these are the gaps that would make its numbers misleading:

| Gap today | Why it matters | Change |
|---|---|---|
| A 429 / allowance error is scored **FAIL** (it happened on 2026-11-30) | Plumbing scored as a wrong answer | `errors.jsonl` with a failure class; never in the pass rate |
| One run per question | GLM wobbles; 14 cases x 1 rep has a noise floor of about +/-27 points, so most "improvements" are noise | `--reps 3` (pass@k "ever right" and pass^k "always right"); report the rate with its spread |
| No held-out questions | Every fix so far was tuned on the question that failed; a held-out set is what catches that | Leader writes 10-15 new questions I never see until the run; random split, never by score |
| Answers and steps are printed, not saved | A surprising score can't be traced without paying to re-run | Save every (case, rep) trajectory: reading, queries, CHECK verdicts, reply, neurons |
| No runs history | Can't see baseline next to today | Append each run to `eval/runs.jsonl` and print the history under the score (Meridian's RUN HISTORY) |
| Grader never tested on known-good / known-bad | A lenient grader passes wrong answers | Oracle run (the truth answer must pass every grader) and null run (empty / "I don't know" / wrong Scouts must fail) |
| No per-category breakdown | Can't see which kinds of question are holding the score down, or protect the ones that pass | Tag each case (readiness, requirements, counts, policy, terminology...) and report per tag |
| No cost per question | We found the Llama cost from Cloudflare analytics days later | Record neurons per question from the Worker's own meter in the response, and show it beside the score |
| Runner re-implements the extension's loop | Eval and production can drift apart | Move the agent loop (masking, checked lookups, rounds) into one module the side panel and the runner both call |

Two rules from Meridian worth writing into the project: **graders and truth queries are never edited to move a
number**, and **the score that counts is the held-out one**.

### A2. Graders: add grounding and a judge, keep them atomic

- Keep the exact graders (`scouts`, `number`, `items`); they are the right kind for "absolute accuracy" because the
  truth comes from the export.
- Add **grounding graders** in the style of the workshop's `tool_use` grader: the answer's facts came from a checked
  lookup that said AGREE; every number in the answer appears in that question's lookup results (the Worker already
  enforces this at runtime; the eval should also measure it).
- Add **an LLM-as-judge** only for answers that can't be string-checked (the coed-campout checklist, policy
  explanations, "how I read this" being a fair reading). One criterion per judge call, a PASS/FAIL verdict via
  structured output, told not to reward length, tested on known negatives, and checked against a few dozen of the
  leader's own pass/fail calls before its scores steer anything.
  - The judge should be a *different family* from GLM, so Claude is a good fit, run offline in the eval only, never in
    the product. It sees the anonymized answer (Scout codes, no names) and the criterion.
  - Model is the leader's call: `claude-opus-5-5` ($4 / $20 per million tokens) is the default the Claude API guidance
    recommends; `claude-haiku-5-5` ($0.10 / $0.50) is far cheaper. A judge call is ~2,000 tokens, so a full judged run
    costs cents either way. It needs a Claude API account (separate from a Claude subscription; `ant auth login`).

### A3. Diagnose before fixing (Meridian's four steps), written down every time

For each eval failure, before any code: **Symptom** (the leader's words) -> **three hypotheses** (before opening files) ->
**evidence** (quote the trajectory line, query, or schema line that confirms or kills each) -> **one scoped fix**
(file -> line -> change -> the failure it prevents) -> re-run the eval and read the rate. Keep these as short entries in
`docs/DIAGNOSES.md`. This replaces the pattern of patching each failing question.

Run "is it the model?" once, deliberately and budgeted: the same eval on GLM and on one stronger model, rate and
neurons side by side. We already have strong evidence it is not the model; the eval would make that a number.

### A4. Prompt Rescue lessons for the agent's design

- **Task interference.** One GLM call reads the question, chooses tables, writes two queries and writes the answer.
  Most of our failures are misreadings ("who needs requirement 8" answered with who has it). Prompt chaining suggests a
  test: step 1 writes only the *reading* (scope, conditions, statuses) as structured output; step 2 writes queries
  from that reading; step 3 writes the reply from agreed results. A/B it against the current single prompt in the
  eval; keep whichever wins on the held-out set.
- **Meta-prompting.** Hand failing trajectories to Claude (here, in Claude Code) and ask what in the system prompt,
  tool descriptions or table descriptions could cause them, as hypotheses to check, not answers.
- **Protect the passing categories.** Fixes for hard cases often break easy ones; the per-category report shows it.

### A5. Cost (The Margin Call), with accuracy as the gate

- **Accuracy is the gate:** a cheaper setup that loses accuracy scores zero. Measure cost only on configurations that
  pass.
- **Delete round trips you don't need.** Rounds per question, and the share that end in a disagreement, should be eval
  metrics.
- **Keep the repeated prefix byte-identical.** The agent's system prompt ends with today's date, so it changes every
  day; the tool and table descriptions are large and identical on every call. Move the date into the user message and
  test whether Workers AI reports cached tokens for GLM (`prompt_tokens_details.cached_tokens` appears in its usage).
- **Right-size output:** `max_tokens` is 3000 on every agent call; most steps are a short tool call.

---

## Part B — Claude (me) as the developer

The extensions guide's key distinction: **CLAUDE.md and memory are context the model may or may not follow; hooks
always run.** Several of my repeated failures were rules I "knew" (in memory notes) but didn't apply every time. They
belong in hooks.

| Problem we hit | Mechanism | Proposal |
|---|---|---|
| Rules lived only in my private memory notes | **CLAUDE.md** (project context, versioned in the repo) | A `v2/CLAUDE.md`: Scoutbook terms (completed = awaiting approval), no answer templates (fix data/tools/guardrails), never install into OneDrive, run the eval before handing over, never edit graders to move a number, state neuron cost before live calls |
| My scripted edits repeatedly broke regexes (`/s+/` for `/\s+/`, `Sd` for `S\d`) and I found some days later | **Hook** (PostToolUse on Edit/Write) | Run `node --check` on the changed file and the matching test suite after every edit; a failure shows immediately |
| Installs into OneDrive; live AI calls without a cost statement | **Hook** (PreToolUse on Bash) | Block `npm install` / `pip install` under the OneDrive path; block direct Workers AI REST calls and eval live runs unless a budget flag is set |
| The leader re-explains the diagnose and eval procedure | **Skills** | `/diagnose` (the four steps, writes `docs/DIAGNOSES.md`), `/eval` (truth check free, then a live run with the cost stated and confirmed), `/scoutbook-terms` (statuses, approvals, Eagle process) |
| Long transcripts and eval output flood the main conversation | **Subagent** | Read run trajectories and summarize failures by category, returning only the findings |
| I handed over conclusions instead of evidence | Working style (Meridian's own CLAUDE.md) | Surface evidence and ask before concluding; the leader drives conclusions, especially on Scoutbook meaning |

Two habits from Prompt Rescue's reflection: record in each handoff **what my engineering did versus what the model did
on its own**, and never describe a fix as done without the before/after rate.

Useful built-ins already available here: the `claude-api` skill's `build-eval`, `hillclimb` (train/validation/test
split, budgeted rounds) and its eval health checklist apply to our harness even though the agent runs on Workers AI.

---

## Suggested order

1. **CLAUDE.md + the two hooks** (edit check, install and budget guard). No AI cost; stops the self-inflicted bugs.
2. **Harness upgrades from A1**: errors separate, reps, saved trajectories, runs history, oracle and null tests,
   categories, neurons per question. No AI cost to build.
3. **Held-out questions from the leader** (10-15, written without me seeing them).
4. **Baseline**: one budgeted run (core set x 3 reps + held-out x 1), cost stated first.
5. **Diagnose the failures with A3**, one scoped fix at a time, re-run, read the held-out rate.
6. Then the bigger experiments, each judged by the eval: chaining (A4), prefix caching (A5), the "is it the model?"
   comparison (A3), a Claude judge for open answers (A2).
