# ScouterBot agent v3: replacement design (draft for the leader's approval)

Drafted 2026-12-07. Status: **built 2026-12-07 evening, not yet measured live** (no AI used to build it). Built:
`extension/src/agent/tools.js` (the six tools), `unitTools3` in `extension/src/agent-loop.js`, `worker/src/agent-v3.js`
+ route `/api/agent3`, the side panel's "Try the new agent (v3, testing)" switch (off by default), and in the eval
`--agent v3`, `--tools-check` and `--holdout <file>`. Free checks passed: every unit question answered exactly by one
tool call on both exports; the real v3 Worker code with a scripted model passed 13/13 end to end; guardrail tests
pass. Decisions taken by default until the leader says otherwise: "closest" supports both readings (the model
chooses; the eval accepts either); when no tool fits, the raw-records query is used and labelled. Replaces only the agent layer (how the model turns a
leader's question into lookups and an answer). Everything else in v2 stays: masking and Scout codes, the Scoutbook
pull, the session records library, policy search over the official guides, the Worker's budget and limits, and the
eval.

## Why replace it

Measured on 2026-12-07 (baseline run `20261207-175342`, 15 real questions x 3 tries): **46% of answers right, and
only 4 of 15 questions right every time.** The saved trajectories show where it fails, and it is the same disease as
the Meridian exercise (Basecamp, "Diagnosing AI Problems"):

| Cause | Answers | ScouterBot evidence | Meridian equivalent |
|---|---|---|---|
| Two self-check queries agree on the same misreading | ~8 | "all requirements approved" read as `pct_approved = 100` (impossible while waiting for a conference), 3 of 3 tries | — (our self-check only catches readings that differ) |
| Overlapping places to look | ~6 | "Has he earned it?" lives in `earned`, `item_progress` and `requirements`; the bot used the wrong one, broke on names, looped | 17 overlapping lookup tools (`get_customer`, `fetch_customer_details`, `lookup_customer_info`…) |
| An easy exit that isn't an answer | live, 2026-12-07 | `agent.js` line 41 "either ask one short clarifying question or…": the bot asked the leader to list the troop's Scouts | "If you need info from them, ask one clear question" |
| The bot doesn't know what its records hold | live | "I don't see Totin' Chip in the advancement records" (it is there for all 26 Scouts) | context not reaching the model |
| Found the right rows, lost them while writing | 2 | "closest": S1 and S22 in the agreed result, dropped from the reply | — |

v2 was itself a full replacement of 1.0; accuracy problems came back because the design asks a small model to do
the record-keeping (write SQL over seven overlapping tables, apply Scoutbook's rules, copy rows into prose). v3 moves
the record-keeping into code and leaves the model the part it is good at: understanding the question and choosing.

## The design in one paragraph

The model gets **a few purpose-built tools**, each answering one kind of question exactly by Scoutbook's rules
(computed in code on the leader's computer, from the tables we already build). It decides which tool, with which
item, filter and order. **The facts in the answer are the tool's result, shown by code as a table** (names restored
on the leader's screen); the model writes how it read the question and short notes around it, and cannot change the
rows. Free-form SQL remains only as a labelled last resort. The instructions are written fresh and short.

## Tools (all run in the browser on the session library; Scouts are codes to the Worker)

| Tool | What it returns (computed in code) | Parameters the model chooses |
|---|---|---|
| `troop_roster` | Every Scout: code, current rank, next rank | — |
| `advancement_status` | Each Scout's status on badges / awards / ranks, in Scoutbook's terms: **earned** (approved or later), **awaiting approval** (completed), **counselor approved, needs leader** (merit badges), **started**, **not started**; plus Eagle-required flag | `item` (any spelling; matched to the catalog, all versions), or `category` + `eagle_required`; `status` filter; `exclude_current_rank`; `group_by` scout or item |
| `requirement_status` | Per Scout, the official requirements of one rank / badge / award with status (approved / awaiting approval / not recorded), option groups handled | `item`, optional `requirement`, `status` filter |
| `rank_progress` | Each Scout's **next** rank: requirements approved, awaiting approval, left; **steps left**; percent approved; **next step** (requirements / Scoutmaster conference / board of review / Eagle application to council) | `next_step` filter, `exclude_current_rank`, `order_by` (percent approved or steps left), `limit` |
| `court_of_honor` | Items to buy for the next regular Court of Honor, with how many of each and for whom, by the leader's rules (no Cub Scout items; Eagle + Palms of a Scout whose Eagle is still to be presented go to his Eagle Court of Honor); Arrow of Light still showing un-awarded listed separately as a note | `kind`: regular, or Eagle (for one Scout) |
| `counts` | Counts and rankings: earned per Scout, Scouts per item | `category`, `group_by`, `order`, `having` (e.g. exactly one Scout) |
| `search_official_guides`, `get_official_requirements`, `read_current_page` | unchanged | unchanged |
| `query_unit_data` | free-form SQL, **last resort** | answers built on it are labelled "worked out from the raw records" |

Each tool result carries an id. The model's reply places a result with a marker such as `[[result 2]]`; the
extension replaces the marker with the table. A reply that states Scout facts without placing a result is sent back.

### Coverage check: the 15 eval questions

| Question | Tool call the model would choose |
|---|---|
| Who needs requirement 8 of Communication | `requirement_status(item: Communication, requirement: 8, status: not recorded)` |
| Ready for a Scoutmaster conference (both wordings) | `rank_progress(next_step: scoutmaster conference)` |
| Ready for a board of review | `rank_progress(next_step: board of review)` |
| Closest to next rank, excluding Life Scouts working on Eagle | `rank_progress(exclude_current_rank: Life, order_by: steps left or percent, limit: n)` |
| How many at least 50% | `rank_progress(...)` then count from the result (a `count_only` option if needed) |
| Completed rank requirements awaiting approval | `requirement_status(category: rank, status: awaiting approval)` |
| Counselor signed, leader hasn't | `advancement_status(category: merit_badge, status: counselor approved)` |
| Eagle-required not started, except our Eagle | `advancement_status(category: merit_badge, eagle_required: true, status: not started, exclude_current_rank: Eagle)` |
| Most merit badges | `counts(category: merit_badge, group_by: scout, order: desc)` |
| Who hasn't earned Totin' Chip | `advancement_status(item: Totin' Chip, status: not earned)` |
| Merit badges only one Scout earned | `counts(category: merit_badge, group_by: item, having: 1)` |
| What to buy for the next Court of Honor | `court_of_honor(kind: regular)` |
| Texting, Eagle board in Scoutbook | `search_official_guides` (unchanged; 4/4 in the baseline) |

All 15 are covered by one tool call each. Questions nobody anticipated fall back to the combination of tools, then
to labelled free-form SQL.

## Guardrails (enforced in code, kept few)

1. Scout facts in a reply must come from a placed tool result (replaces the two-query self-check for tool calls;
   the self-check stays for free-form SQL).
2. Numbers in prose must appear in a tool result (existing check, kept).
3. **Never ask the leader for anything the records hold.** If a question could mean two things, answer the most
   likely meaning and say what was assumed (the reading line), or show both results.
4. A sentence calling Scouts "Star / Life / Eagle Scouts" must match their current rank (the eval's rank check,
   moved into the Worker).
5. A word-for-word repeated lookup ends the loop (kept from today).

## Instructions (fresh, short)

Purpose; where information is (the tools, one line each, plus what the session records contain, so the model knows
it has every Scout); the guardrails above; how to work: read the question, pick the tool, place the result, say how
you read it. No answer templates, no lists of question types (the leader's rule).

## How it gets built and judged

1. **Alongside v2, not on top of it.** New files: `extension/src/agent/tools.js` (the tools, pure functions over
   the library, unit-tested against the real export with no AI), `worker/src/agent-v3.js` (instructions, tool
   definitions, loop), route `/api/agent3`. The side panel and the eval choose v2 or v3 by a setting / `--agent`.
2. **Free tests first:** each tool's output for every eval question must equal the truth query's answer (no AI).
3. **Measured:** the eval on v3, 3 tries per question; cost stated and approved first. Expected cheaper per answer
   than v2 (fewer rounds, no failed queries).
4. **Held-out questions** (written by the leader, never seen while building): the rate that decides.
5. **Switch only when v3 beats v2 on "right every time"** on the core set and the held-out set. v2 stays as fallback
   until then.
6. If v3 still fails at a similar rate, that is the answer to "is it the model?", and we test a stronger model next.

## Decisions for the leader

1. Approve the approach: purpose-built tools, answers as code-made tables plus short notes.
2. "Closest to next rank": steps left, percent approved, or show both? (The tool supports either.)
3. When no tool fits: answer from free-form SQL with the "worked out from the raw records" label, or say it can't be
   answered exactly?
4. Held-out questions: 10-15, written without showing Claude, before the switch decision.

## Cost and time

Building and the free tests cost no neurons. One v3 eval run (15 x 3) is estimated at 4,000-6,000 neurons (v2's was
5,655) and should be measured on one question first. The held-out run adds about one third of that.
