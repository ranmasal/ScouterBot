# ScouterBot v2: rules for working on this project

ScouterBot is a Chrome extension (`extension/`) plus a Cloudflare Worker (`worker/`) that helps Scouting America
adult leaders. Policy answers come from the indexed official guides (hybrid RAG, cited). Unit answers come from the
leader's own Scoutbook Plus exports, loaded into an in-browser SQLite session library. Read `docs/HANDOFF.md` first;
decisions are D1-D42 in `docs/DESIGN.md`.

## How the leader wants it built

- **The LLM reasons and decides.** It gets its purpose, where the information is, the guardrails and the tools.
  No answer templates, no lists of question types, no canned layouts in prompts. When an answer is wrong, fix the
  data, the tools, or a guardrail enforced in code. Never add a rule that scripts the answer.
- **Unit answers are exact.** The export is right there, so nothing is inferred. Facts come from a checked lookup
  (two independent queries compared by code).
- **Fix the whole class.** A fix for ranks also covers merit badges and awards (and the other way round).
- **Surface limits; don't decide for the leader.** Never drop data, history or rows silently. Say there is a limit
  and let the leader choose.
- **Evidence before conclusions.** Show the query, row or trajectory line, and let the leader decide what it means,
  especially on Scoutbook meaning.
- The leader tests with deliberately unusual questions. Build for questions nobody anticipated.

## Scoutbook terms (the leader's definitions, not guesses)

- **Completed** = done by the Scout, **awaiting approval**. **Approved** = verified by a leader.
- Merit badge requirements count only with **both** counselor and leader approval. Rank requirements count on
  **leader** approval.
- The Eagle Scout board of review and approval go through the **council** (Eagle Scout Application), not Scoutbook.
- Honor qualifiers exactly: "excluding", "including", "every rank except".
- **"Closest to the next rank"** (leader, 2026-12-18): a general question answered with every Scout sorted from fewest to
  most steps left is a success. When the question names a rank, Scouts far from that rank in the list are a miss.

## Cost: the free tier is shared and runs out

- Cloudflare Workers AI free allowance: 10,000 neurons a day, and its window is **not** the UTC day.
- **No live AI calls without the leader's yes in chat**, with the expected neuron cost stated first. Measure one
  question before a full run.
- A hook (`.claude/hooks/guard-installs-and-ai.mjs`) blocks live AI commands unless the command carries
  `AI_BUDGET_OK=<neurons>`. Add that only after the leader approved that run and its cost.
- **The rules are enforced, for the main session and helper agents** (leader, 2026-12-24: "follow all of the rules ... every
  time"). `.claude/hooks/guard-rules.mjs` refuses what they forbid and `remind-rules.mjs` repeats them every turn. If it
  refuses something, the rule stands: do not look for a way around it; tell the leader.
- A live run or deploy also names the leader's yes: `APPROVAL=<id>`, recorded with `node eval/approve.mjs add <id> --kind
  held-out|breakage-check|real-miss --neurons <the number stated> --idea "<name>"`. One yes = one test, one change, one
  total for all its runs. Known questions one by one only for a miss the leader reported. After the test: `node
  eval/approve.mjs outcome <id> helped|not-helped "why"`. Two not-helped end an idea. Undoing a deploy: `UNDO_TO=<commit>`.
- Free checks first: `node eval/run-unit.mjs <export.csv> --truth` / `--selftest` / `--estimate`, the unit tests,
  the session library in Node. Live eval runs: see `eval/README.md`.
- Do not change the embed model (`@cf/baai/bge-base-en-v1.5`), the Vectorize index (768 dimensions, cosine), chunk
  IDs or their hashing.

## Privacy

- Scout names never leave the browser. The Worker sees codes (S1...); names are restored only on screen.
- The Worker never logs message content, page text or history.
- **The GitHub repo is public.** Never put a Scout's or leader's name in any file, doc, test or commit message: use
  Scout codes (S1...) or made-up names. Exports and trajectories are git-ignored; keep it that way.

## Git

- Commit each finished piece of work and push it to GitHub (`origin`); the leader wants everything versioned there.
- Before pushing, scan what is going up for names (roster names from the export, checked locally).

## Environment

- **Never install anything into OneDrive** (this repo is in OneDrive). Install to a local folder (the scratchpad
  or `%LOCALAPPDATA%`) and copy only what the project needs. The guard hook blocks installs under OneDrive.
- Credentials: use `npx wrangler` commands directly; never guess tokens. The working admin token copy is
  `worker/.scouterbot-secrets.txt` (never commit it).

## Commands

- Worker tests: `cd worker && npm test`. Deploy: `cd worker && npx wrangler deploy` (after tests pass).
- Extension tests: `cd extension && node --test test/*.test.js` (4 files need jsdom, which is not installed:
  markdown, privacy-review, privacy-round3, reader).
- After any edit to a `.js/.mjs/.cjs` file, a hook (`.claude/hooks/post-edit-check.mjs`) runs `node --check` and the
  matching suite (jsdom files skipped) and reports failures. Fix them before going on.
- Write code containing regexes or backslashes with the Edit/Write tools, not heredocs or shell scripts: the shell
  strips backslashes (`\s` became `s`, `\d` became `d`).
- After extension changes, the leader reloads the unpacked extension in Chrome.

## Evals

- `eval/unit-questions.json` holds the leader's real questions; truth SQL is computed from the export.
- **Never edit graders or truth queries to move a number.** The score that counts is the held-out one.
- Before handing work over: run the free checks; propose (with cost) the live eval that would show the change helped.
  Report before/after rates, and say what the engineering did versus what the model did on its own.
- Diagnose before fixing: symptom, three hypotheses, evidence with the exact line, one scoped fix, re-run.

## Testing on the free tier (the leader decided 2026-12-18 to stay on the free plan)

The leader is tired of waiting days for a run, only to undo the change and retest. Work so that a day's allowance moves
the bot forward:
- **One change per measurement.** Never deploy or measure two changes together (12-14/15: two changes, worse, both undone).
- **Free first, every time:** unit tests, replay of saved trajectories (`eval/runs/`), the tools on the real exports with
  `--reports`, `--tools-check`, `--selftest`. Prove the fix on the saved failing case before spending neurons.
- **Live, test only what the change touches:** the affected questions, 3 tries each, old against new on the same day
  (about 1,000-2,000 neurons). The full 15 x 3 (about 6,800) only before telling the leader a version is better.
- **Noise:** with 15 questions, 11 vs 10 right-every-time is noise. Do not undo or celebrate on one point; say so.
- **Priorities:** missing data and real failures the leader reports beat tuning the same 15 questions.
- Plan the day's neurons before the first call; say the plan and its cost in one line.
  Two failures with the same approach means try a fundamentally different one.
