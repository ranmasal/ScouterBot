# ScouterBot v2: session handoff (updated 2026-12-24)

**START HERE (2026-12-24). STOP PATCHING THE 15 QUESTIONS.** The leader: no significant progress all week, answers moving back and
forth against a static set of questions, and rules ignored. They are right: core run 83% on 12-14, 82% on 12-17, none since.
- **What works:** the lookups. One correct tool call answers every known unit question exactly (`--tools-check`, both troops).
- **What fails:** what happens after the lookup. A small free model rewrites a correct result, and our own send-back checks spoil some right
  answers (about 65% of the repeated lookups since 12-17 began right after one of our checks).
- **REJECTED by the leader, do not propose again:** a design in which the AI only picks a lookup and code shows the table. ScouterBot is AI-forward by
  design: it should feel human and reason about what is true and what is not; a lookup table is no better than Excel's VLOOKUP.
- **LIVE 2026-12-24 (Worker e784eb09), one breakage check: run `20261224-180339`, 15 questions once, 2,452 neurons, 12/15 graded.** No sign yet that it is
  better: 80% against 82% on 12-17. READ: 8 right throughout; 6 right on the question with a wrong detail; 1 unfinished.
  - Wrong details: "board of review approved" for S3 and S8 (3 answers; it is the conference); S26 "more than twice" the next (52 against 42);
    S14 "11" waiting (12); Scoutbook "completed" for the Eagle board only after the council. Two graded FAILs (ready_smc, smc_all_approved) have the right main answer.
  - Unfinished: eagle_req_not_started, 907 neurons, 237 s: OUR number check questioned a right "25 Scouts" and it went in circles.
  - Times 5 to 62 s otherwise. Cost near the old average (about 110 without the 907), so **it is NOT known whether it really reasons**.
  **BUILT after it, NOT live:** the rank tool's cells name themselves ("conference approved", "board not done"; extension); counts of everyone else
  are allowed; each reply says how many characters the model reasoned (never the text), so the next run shows it. Worker 133/133, extension 117/117.
  The recorded outcome "not-helped" for that run is unfair: our two faults were in it (the leader, 12-24). It cannot be edited; read it with this note.
- **THE FAIR TEST, ready, waiting for the leader's yes (2026-12-24):** they added 20 unseen questions (`C:\Users\ranma\Downloads\ScouterBot-holdout.txt`,
  "NEW BANK", 4 sections; never open it). Expected answers are prose, so the leader judges. Both versions, once each, same exports and reports:
  - New: deploy the number-check fix, then `run-unit.mjs <export> --agent v3 --reports <members,activity,in-progress> --holdout <file> --bank new`.
  - 12-17: the same with `--worker https://319ec194-scouterbot.scouterbot.workers.dev --extension <folder with git archive daa7467 extension>`. Nothing old goes live.
  - Then `compare-holdout.mjs <export> <file> new "new=<run>" "dec17=<run>"`: a page with both answers unlabeled; the leader pastes back marks only.
  Expect about 6,300 neurons; ask for at most 7,000, on a day with the allowance back (after about 1:15 PM Eastern on 12-25). Bank ids H101-H120.
- **What was built 2026-12-24 ("I need you to build the actual bot I'm asking for"):**
  1. The model reasons: `AGENT_THINKING = "on"`. Its thinking had been off since 11-26, chosen on one policy question. The retry has it off.
  2. When a check sends an answer back, the model now SEES its own answer. Before, only the complaint was sent, so it started over: the
     likely cause of the lost details and many repeated lookups.
  3. The "typed" and "place" checks, the narrowing advice and the off-by-default review call are gone. Nothing about layout is sent back.
  4. Guardrails on facts: made-up Scouts, wrong ranks, numbers (its own counts are allowed), and new `wrongScoutFacts` (a number or rank that is
     not that Scout's). If it stays wrong, the leader is told in the answer. On 419 saved answers `wrongScoutFacts` flagged 7 FAILs and 1 PASS, and
     that PASS was wrong (S3 given 97%, his is 89).
  5. Short answers without a lookup are now sent to look first too (the 0 of 4 texting answers).
  6. Shorter, person-to-person instructions: reason, say what is true, own words; tables back the answer up.
  Worker 133/133, extension 117/117, tools-check both troops. Unknown until live: cost and time with thinking (one request could pass the
  extension's 110 s limit), and whether it answers better. Next: the leader's yes to a deploy and one breakage check, then their own questions.
- **The idea behind it:** get OUR code out of the AI's way. The AI reasons over the records and answers in its own words; only true
  guardrails stay (made-up Scouts, wrong ranks, numbers not in the records, policy without a source, privacy, orders from page text), and
  they tell the AI which fact is wrong so it can think again. The formatting checks go. Score it once, old against new, on questions Claude
  has never seen.
- **Rules are now enforced** by `.claude/hooks/guard-rules.mjs` (see CLAUDE.md, "Cost"). Not enforceable by code, so still on Claude: asking
  about settled things, scripting answers in prompts, calling noise progress, and whether a test's "idea" is named honestly.
The older "NEXT" notes below are superseded by this.

**2026-12-22: back from the away days. Read the summary at the top of `docs/AWAY-PLAN.md`.** No network 12-19 to 12-21, so
only item 1 was done: the free model on the 16 Girls questions, 16/16 (Haiku 14/16), 2,240 neurons. No code changed. Next on
the list: item 2 (policy search ranking). The scheduled task `scouterbot-away-daily` is paused.

**2026-12-22 later (leader signed in to Scoutbook): item 4 built, NOT tried in the extension yet.** Seen in Chrome (read-only):
Scout/Members Export and Activity Log Export go through `window.open` to the same `reportspd.scouting.org/.../sbreports.aspx`
(`ExecuteContainerAPI`) as Advancements Export, so the same catch and allow-list work. `pullExports` (pull.js) pulls several
rows from one background tab; the side panel fetches both when the session library is built, unless the leader added that
file. Unit check, twice: the unit on screen must equal the Advancements Export's, and `loadReport` refuses a file in which
nobody is a Scout of the export (`wrongUnit`), keeping what was loaded. The "Troop 2020" label alone cannot tell Boys from Girls.
Real files: Boys members (26 people) and activities (59) refused against the Girls export; Girls' own 3 reports load as before.
A failed fetch is named in chat and in Settings, and the question goes on. In-Progress (5 steps in Scoutbook) is still a file.
**Leader: reload the extension and ask a unit question; check Settings > Scoutbook reports says "fetched from Scoutbook Plus".**
Leader tried it: the fetch worked (patrol, swim, OA columns came from the fetched Scout/Members Export). Their report on the
answer, and the fixes: (1) tables showed as raw `|` text: the side panel's renderer had no tables (fixed, 1480bdd);
(2) the note about names took space under every answer (one line after the first question, click to open); (3) "Who on roster
is 1st class?" placed a 12-column table: troop_roster now gives code, rank and next rank, plus the columns of its filters and
those the model asks for with `show`; its note names the columns left out (Worker 4d55443f). Live, Girls, 1 try each
(`20261222-143249`, `-143311`, 411 neurons): the leader's question PASS with 3 columns; oa_members, no_patrol_date PASS;
"Which patrol is each Scout below First Class in?" (scratch question) FAIL: the model asked for patrol with `show` by itself,
but its first lookup excluded Tenderfoot and Second Class as if above First Class (rank reading, not the columns) and it
kept a table it typed next to the placed one. Neurons 12-22: about 2,650.
Then (leader: "a pointed question gets a pointed answer; a First Class Scout KNOWS they work on Star"): the rank being worked on is
also opt-in (show: working on); default is code and current rank (Worker 82c04fad). Re-asked live (`20261222-150035`, 144 neurons):
PASS, but the model passed show = every option incl. "all" (12 columns again) and wrongly said the patrol was not entered.
Two tries of the question: 3 columns once, 12 once. Suspect: the show description lists every option ending in "all". Not fixed yet.
Tried and UNDONE: show described as "leave out unless the question asks about one; name only that column", "all" no longer
listed, tool note reworded (Worker b954a520). Live x2 (`20261222-150424`, 413 neurons; 3rd skipped at the cap): both PASS on
Scouts, but the model still sent show "all" (try 1 then settled on rank + patrol, unasked; try 2 placed 12 columns). Two
wording attempts failed: reverted, Worker e00f428a = 82c04fad code. Leader chose a "Show all columns" button over a code check of the question.
Meter 12-22: 3,450 neurons.
**DONE (Worker cd404c60):** `show` removed; the model sees every roster column again (this morning's tool text). The leader's
table starts with code, current rank and the columns of the filters used (patrol, date joined, swim, OA); placeResults marks
the rest ("---+" in the separator row, `result.lead`) and the side panel hides them behind "Show all N columns (M more)".
Real Girls data: "First Class" shows scout | current rank, 10 behind the link; "missing date joined" adds date joined.
No live run: model-facing tool text is as on 12-18; only drawing changed. Other tools (advancement_status, activity_totals,
counts: current rank, last activity, repeated entries) could use the same `lead`: next, one tool at a time.
Leader tried it: "vastly better", but the answer showed the roster twice: a table the model typed (every column) above the
drawn one. Saved runs: 25 of 386 answers end with two tables of the same Scouts, the first a typed copy (comm8, counselor,
court_of_honor, totin_not...); the "typed" nudge fired in 135. Fix (Worker 6976dcc4): when the reply places a result,
`withoutTypedTables` removes tables the model typed with Scout rows; tables without Scouts and all text stay. Unit-tested;
no exact replay (saved runs keep only the placed reply).
Leader: right answer, but "What I could not check: the records do not include the Scout's name or patrol". Saved runs: 57/386
answers carry a "could not check" note, many false (no board of review status, no requirements done, Approved reversed);
3 say no names; 2 echo the instructions' "personal details". Fix (one change, Worker 54857a3f): the AI is told the leader sees
names in place of codes; the records are the Advancements Export plus the reports the session has (was "advancement export only
... personal details"); guardrail: say the records do not hold something only when a tool said so for this question.
Live (leader's yes, ~2,050): Boys 6 questions x2 (`20261222-155545`) + First Class x2 Girls (`-155742`): 7/7 PASS; limit notes
1 of 7 (ready_bor: "records do not show" the Scoutmaster conference: false, rank_progress has it); before on the same 6: 9/18
(12-17), 1/12 (12-18): noise-level. BUT eagle_req_not_started cost 1,305 neurons: a result cut short for length (12 rows) made
the model fetch badge by badge (29 calls); before it used another tool, 1-3 calls. Cause not separated (one answer); the cap
then skipped 7 of the 12 Boys answers. Kept, pending the leader. Meter 12-22: 5,848.
Finished (leader's yes, ~1,000): the 6 Boys questions once more (`20261222-160304`, `-160402`, 1,118 neurons): 6/6 PASS, normal
cost (eagle_req_not_started 2 calls, 261 neurons: the 1,305 was a one-off). Limit notes 3 of 6: ready_bor again "the records do
not track" the Scoutmaster conference (false), eagle_req_not_started "only show which are started" (false), closest_not_life
"no attendance or dues" (true, unasked). After the change on the 6 Boys questions: notes in 4 of 11 answers (before 10 of 30):
**the guardrail line did not reduce false "records do not ..." claims.** First Class: 0 of 2 (before 1 of 2). Kept for the two
factual corrections (names shown in place of codes; current report list). Next, a different approach: a check in code on
"records do not show/track/include X" sentences. All 13 answers after the change PASS. Meter 12-22: 6,983.
**BUILT 12-22 (tested 12-23, undone, see below):** a check in code (`limitClaims`, agent-v3.js): a unit answer saying
"the records do not show/track/include X" or "I could not check/verify X" is sent back once, quoting the sentence: keep it only
if a tool said so, otherwise look it up or take it out. Not for policy answers (guide tools used) or when a tool said a report is
missing. Worker tests 128/128. Replay on 399 saved answers: would send back 82 (21%), most ready_bor 13, totin_not 10,
eagle_req_not_started 9; one extra round each (~60-150 neurons). Risk: eagle_bor/texting answered from unit tools (5 saved)
could lose a true sentence. **Next (needs the leader's yes, ~2,500 neurons):** deploy, then ready_bor, totin_not,
eagle_req_not_started, smc_all_approved, closest_not_life, eagle_bor x2 on the Boys export; compare false-note rate (before:
4 of 11 today) and pass rate; read every remaining note.

**TESTED 2026-12-23 AND UNDONE (leader's yes; ~2,050 neurons, Worker 4801cf6c; live again: 5d6f6465 = the 54857a3f code):** the
`limitClaims` check. Runs `20261223-135546` (6 answers) and `-135551` (4; totin_not and eagle_bor skipped at the cap). It fired on 3
answers and the limit note stayed in all 3: notes in 3 of 10 (12-22: 4 of 11, partly other questions). No drop, so undone; the code
is in 00de962. Two approaches (wording, send-back) have now failed: the next try must be fundamentally different.
Graded 7/10. The 3 fails: closest_not_life twice (try 1 listed all 20 Scouts by percent approved, which the grader rejects although the
leader called a full sorted list a success on 12-18: grader question for the leader; try 2 gave only an introduction and no Scouts:
a real failure) and eagle_bor (never mentions the council). The check did not fire in closest try 2 or eagle_bor.
**BUG FIXED AND LIVE 2026-12-23 (Worker c7e0e922):** since 4fd8a0c (12-18) the "typed" check sent the AI the literal text `(${its})` in
place of the settings' names (double quotes, not backticks; in 34 saved files). A test now requires the real names. Free checks: Worker
127/127, extension 117/117, tools-check and selftest exact. Live (~1,185 neurons; runs `20261223-140149`, `-140152` and two single runs
after them): ready_bor 3/3, but the "typed" check never fired there, so it says nothing about the fix. closest_not_life 2/3; the check fired
in all 3 with the right names (with the garbled text, 12-18 to 12-23: 3 of 5 passed). In one the AI then narrowed the list; in the FAIL it
repeated the same call and listed all 20 Scouts. Kept because it is a plain bug, not because of a measured gain.
Limit notes in 3 of these 6 answers. Two say the Scoutmaster conference cannot be checked, though "next step: board of review"
means it is approved. Different approach to try next: have the tool result itself say so. Meter 12-23: 3,250.
**BUILT 2026-12-23 (extension only, no Worker change):** rank_progress now also returns `scoutmaster_conference` and
`board_of_review` (approved / completed, awaiting approval / not done; "none for this rank" for Scout), plus a note about the council when
an Eagle row is listed. The leader's table still starts with the same 8 columns; the two new ones open with "Show all 10 columns". Free
checks: extension 117/117, Worker 127/127, tools-check exact on both troops, selftest; the new columns match the requirement rows for
all 25 + 7 Scouts. The leader must reload the extension. Next (needs a yes, ~1,200 neurons): ready_bor and closest_not_life x3, count
notes that say the conference cannot be checked (today before the change: 2 of 6).
**TESTED LIVE 2026-12-23, KEPT (runs `20261223-140951`, `-140954`, `-141036`; ~1,555 neurons, over the ~1,200 stated: the last answer cost
562):** ready_bor 3/3, no limit notes (before: 7 of 13 since 12-17), two of the three say outright that the conference is approved.
closest_not_life 2/3; conference claims 1 of 6 (before 2 of 6), and that one is worse: "the records show it as not done" while all three
results the AI had said approved (a misreading; the board next to it is "not done"). One other false note: "only codes, not names".
The FAIL is a real miss: the AI re-ran the list with min_percent 50, 80, 90, 95, 99 and showed only S8, leaving out S3, also 1 step from
the next rank. That followed two "keep only the answer" checks and the "typed" check, which since this morning names min_percent.
SUSPECT, not shown: our own checks push this question to narrow too far. Look at that in the saved runs first (free). Meter 12-23: 4,807.
**LOOKED INTO, free, 2026-12-23: mostly not so.** 34 saved closest_not_life answers since 12-08, 13 PASS, 21 FAIL. Of the FAILs, 17 are the full
list without Life Scouts, first row right, failed only for listing the Scouts with nothing approved yet: 8 sorted by fewest steps left (exactly what the leader
called a success on 12-18; the grader was never changed) and 9 by highest percent. Real misses: 4 (Life Scouts included 1, no table 2,
only one Scout 1). A percent limit after one of our checks: 2 of 29 answers; it lost a tied Scout once (today), and that narrowing
began after the "place" check, which has named the settings since 12-18, so this morning's fix is not shown to be the cause.
**DONE (the leader's 12-18 rule, applied as given):** the grader passes the full list of every Scout sorted from fewest to most steps left
(`full_list` in unit-questions.json; self-tested both ways). Percent order still fails. Re-scored free: closest_not_life 13 -> 19 of 34
since 12-08 (not 21: two of the 8 stopped at 20 rows and left out the last Scout). This is a grader correction, not a better bot. On the
Girls export the self-test still flags "skips-one" for this question (known since 12-18: too few Scouts), so skip it there.
Seen while re-scoring, from the 12-18 grader changes, not this one: 12-11 eagle_req_not_started r1 now PASS, 12-17 ready_bor r1 now FAIL.

**POLICY, 2026-12-23. LIVE (Worker c2fd6bda):** the texting policy IS in the index (Guide to Safe Scouting, Adult
Supervision). Cause of the misses: the AI rewords the question ("private text message Scout communication") and the keyword search then
returns only merit badge pages; with the leader's own words the policy is the first keyword hit (checked read-only in D1, 4 rewordings from saved runs).
18 saved answers since 12-08: searched in the leader's words 4/4 PASS, reworded 4/10, no search 0/4. Fix (`searchGuides`, agent-v3.js): the first guide
search of a question also searches the leader's own words; the lists take turns, leader's first, up to 6 passages. Worker 128/128. TESTED AND KEPT: texting 4/4 PASS
(runs `20261223-142632`, `-142636`, ~455 neurons; tries 5 and 6 not run, the cap stopped them). The AI reworded the search in all 4, and the
Youth Protection rule was passage 1 each time; every answer cites it. Before, reworded searches: 4/10. In 3 of 4 the AI first answered
without a lookup and the "look" check sent it back. Meter 12-23: 5,260.
**EAGLE, BUILT 2026-12-23 (extension only):** eagle_bor reads the unit records and hardly ever the guides; 6 of 13 saved answers since 12-11
never mention the council. Now every lookup that asks for or shows the Eagle rank carries the leader's rule (`EAGLE_NOTE`, tools.js):
advancement_status, requirement_status, eagle_progress, rank_progress (Eagle rows, or next_step board of review), and raw queries on item/rank Eagle.
Replay of saved lookups: 15 of 16 eagle_bor answers would have had it (the other only looked at awards). It also reaches ready_bor and
eagle_req_not_started: watch those for needless council remarks. **Also fixed:** requirement_status for a rank by another name ("Life Scout",
"Tenderfoot rank", "Eagle Scout") said the rank has no official list "(retired or discontinued)" and left out requirements not done; it now
gives the same rows as the plain name. Extension 117/117, Worker 128/128, tools-check both troops, selftest. LIVE 2026-12-23 (runs `20261223-143145`, `-143148`, ~600
neurons): graded eagle_bor 3/4, ready_bor 1/1 (no council remark; the cap stopped the second). **Read, only 1 of the 4 Eagle answers is good (r2):**
r1 said 26 boards wait for approval and to click Approve; r3 right on policy but "no Scouts have Eagle" (one does); r4 gave steps to record
the Eagle board in Scoutbook, then the council. The grader passed r3 and r4. Cause: only r3's lookup carried the rule.
**FIXED after it, NOT tested live:** (1) "Eagle board of review" was silently answered with the whole Eagle rank; it now says so and carries
the rule; (2) an empty result's "without status: 26 row(s)" was read as the answer: it now says those rows do not fit; (3) a raw query
for "Eagle Scout" (records: "Eagle") gave 0 rows when both queries were the same: the name check now comes first; (4) raw queries on a
board column carry the rule. Replay: all 4 lookups now have it, 19 of 20 saved eagle_bor answers. TESTED LIVE 2026-12-23, KEPT
(runs `20261223-143419`, `-143422`, ~590 neurons): graded 3/4. Read: none tells the leader to approve it any more, and 3 of 4 say the council
does; one is clean, one vague and asks questions back, one mostly right (it says the board records its decision in Scoutbook: not checked).
The FAIL is a non-answer: it repeated the same two-identical-queries lookup until the rounds ran out (378 neurons). Two of the 4
looked only at the open page (none was open), so no record lookup could carry the rule.
**LIVE AND KEPT (Worker 307cd907):** the rule is now one line in the AI's instructions (GUARDRAILS). Runs `20261223-143629`, `-143632`,
`-143700`, ~480 neurons: graded 3/3 (the 4th not run, cap). Read: all three open with a plain no and say a unit leader cannot approve it in
Scoutbook; none gives steps to do it. One mistake: r1 says a council or district committee conducts the board, while the passage it had just read
(Guide to Advancement 8.0.3.0) lets the council choose unit committees. Three answers are few; it looks solved, not proven.
Neurons 12-23: about 6,950; stop for the day.
**REPEATED LOOKUPS, looked into 2026-12-23 (free).** 166 saved answers since 12-17: 82 repeat a lookup (avg 213 neurons, 65 PASS), 84 do not (122, 70 PASS).
53 of the 82 began right after OUR checks ("typed" 36, "place" 17): told to place the table, the AI ran the same lookup again. In 82 of
the 101 checked answers that end with a table, its Scouts were already in a result before the check.
**BUILT, NOT DEPLOYED (live Worker is 307cd907):** `withResultPlaced` (agent-v3.js): a reply that names exactly the Scouts of one tool's result, with as
many rows, gets that table placed by code, with no extra round; anything less certain is still sent back. Tried on the finished tables of 116
saved replies: placed 103, always the same rows, none wrong (the AI's own rejected drafts are not saved, so this is a stand-in). Two old
tests now use a reply naming only one of the Scouts, since the exact case no longer needs a check. Worker 129/129. WATCH: closest_not_life may place
the full list more often; sorted by percent it still fails. **TESTED LIVE 2026-12-24, KEPT (Worker f34373b7; runs `20261224-151022` to `-151028`, 813 neurons, 7 of 8 answers):** pct50 2/2 (avg
69 neurons, was 143), comm8 1/1 (158, was 129), ready_bor graded 1/1 (269, was 191) but READ it is wrong: the table shows S3 and S8 and the
text says nobody is ready; closest_not_life 0/2: the full list by percent (avg 120, was 197), as feared. No repeat in the 3 answers no check
sent back; the "typed" check still fired in 3 and set off repeats in 2. Why: it only ever fires when the reply ALREADY places a result ("place" comes
first), so the AI had it right and had only typed a copy beside it.
**LIVE AND KEPT 12-24 (Worker 5c76dee7):** `typedIsCopy`: a typed copy of a placed result (same Scouts) is dropped instead of sent back; other
typed tables still go back. Rejected replies come back as `drafts`, kept in the eval's saved runs (never logged, never in the conversation).
Runs `20261224-155621`, `-155623`, `-155647` (~370 neurons): ready_bor 2/2 (69 neurons each, average before 191), one lookup, no check; comm8 1/2 (73 and 159).
**The comm8 FAIL is ours:** the draft was right (5 Scouts, S8 named as awaiting approval); the "typed" check sent it back and the AI placed
the whole 6-row result, S8 included. All 6 comm8 FAILs in 27 answers since 12-08 are that extra S8.
**TRIED 12-24 AND UNDONE (see below): some rows of a result.** `[[result 1: S3, S6]]` draws only those Scouts' rows from the records and says
"5 of the 6 rows of this lookup are shown". Code writes it when the AI types a table with some of the Scouts of a one-row-per-Scout result and places
nothing; when it types some rows beside the whole result, it is sent back and told of the form. The Worker uses it only when the request says
`pickRows: true` (the reloaded extension and the eval do), so an old extension never shows a raw marker. Replay of the rejected comm8 draft: right,
PASS. Finished tables of 116 saved replies: all placed whole, none wrongly cut. Worker 131/131, extension 117/117, tools-check both troops.
Live
(runs `20261224-161042`, `-161044`, `-161211`, ~505 neurons): comm8 3/3 (78 neurons each, average before 129), but the AI asked for the right rows itself, so
picking was not used. totin_not 1/3: (1) picking WAS used and was wrong: "12 Scouts have not earned it", 10 typed, a misspelled marker
"[ [result 1] ]"; two Scouts were cut. Corrected and deployed: no picking when the words give the whole result's count; that marker is read as
meant. (2) requirement_status "not done" gave 0 rows and "10 have not started", and the AI said the records do not show which.
**Built, not tested live (extension only):** requirement_status now says which lookup names the Scouts who have not started. So picking has one
wrong use live and none right yet (the comm8 replay is right): WATCH it, and undo it if it cuts Scouts again. Meter 12-24: about 1,700.
**Totin' Chip again 12-24 (runs `20261224-170231`, `-170233`, ~365 neurons, 3 of 4 answers):** 2/3 graded. Picking was used once and right (12 of 26 rows,
69 neurons, no check). The FAIL is ours: the draft listed 10 and named S11 and S15 as awaiting approval; the "typed" check sent it back and
those two were gone. Third time a right draft was spoiled that way today.
**ALSO TRIED AND UNDONE 12-24:** some rows typed beside the whole placed result are no longer sent back: the typed Scouts' rows are
drawn, or the whole result when the words give its count. Replay of the 4 saved drafts of these checks: all settled by code, no Scout lost.
Read, all 4 are right; the grader passes 2 (it takes "S8 ... not on this list" as naming S8, and does not count S11 and S15 named as
awaiting approval). Grader left alone.
**ROW PICKING UNDONE 12-24 (live Worker ee1193c9 = the 5c76dee7 code, plus "[ [result 1] ]" read as the marker).** Last test (Worker efa588fb, runs
`20261224-170458`, `-170500`, ~315 neurons): totin_not 1/3 graded, comm8 1/1 (picking not used). All 3 Totin' Chip tables were cut to the 10 Scouts who
have not started; S11 and S15 (awaiting approval, so not earned) were only in the words, and in 2 of the 3 the lookup itself had the right 12 rows.
Try 3 also said "11 Scouts" and was graded PASS. Live uses in all: 5, of which 1 right. The code is in f99e176. The extension can still draw
`[[result n: S3, S6]]`; nothing writes it now. Known cost of undoing: the "typed" check can again spoil a right draft (3 seen on 12-24).
If this is taken up again, something else than cutting tables. Meter 12-24: about 2,385.
**"CLOSEST" RULE LIVE AND KEPT 12-24 (Worker 8ca31f52):** rank_progress's order_by now says that fewest steps left is what leaders mean by
closest to the next rank (Worker), and a result sorted by percent says so too (extension). Since 12-17 the last sort was percent in 9 of 17
answers. Real exports: the full list by steps left passes on both troops, by percent fails on both. Worker 131/131, extension 117/117, tools-check,
selftest. Live
(runs `20261224-171122`, `-171124`, ~570 neurons): 4/4, every lookup by steps left (3 full lists, one top 10). Before, 12-17 to 12-24: 9 of 17
passed. READ: the tables are right, but the words around them still slip in 2 of 4: "S22 is excluded" (it is in the table); "Board of Review approved"
for S8 and S3 (it is the conference), plus "the records do not hold the names". Meter 12-24: 2,959.
**NEXT:** six behavior changes went live on 12-23 and 12-24, each tested only on its own questions. Before calling the version better: the full core run
(15 x 3) on a fresh day, with the leader's yes. After that: words that contradict the table beside them.
**Then:** the leader's rule is that "closest" means fewest steps left; the AI sorts by percent. Say so where rank_progress describes order_by.
**Also built 12-24 (extension only, not tested live):** both ready_bor answers added an unasked remark about Eagle and the council, from yesterday's
note on that list. The note now appears only when a Scout is at the Eagle stage, and names that Scout.
Not covered: two identical raw queries (15 times in 9 answers). Meter 12-24: about 1,190. Separate, not touched: answers that never search (the "look" check skips replies under 300
characters), and eagle_bor, which reads the unit records and almost never the guides, so this fix does not reach it.

**DONE 2026-12-22 (was NEXT, approved 2026-12-18):** the free Cloudflare model on the same 16 Girls unit
questions, 1 try each, about 2,500 neurons; check the allowance first, then:
`AI_BUDGET_OK=3000 node eval/run-unit.mjs C:/Users/ranma/Downloads/Troop2020G_Advancement_20261218.csv --agent v3 --reps 1
--reports C:/Users/ranma/Downloads/Troop_2020_G_scouts.csv,C:/Users/ranma/Downloads/Troop2020GActivityLogReport_20261218.csv,C:/Users/ranma/Downloads/Troop2020GMBIPReport_20261218.csv`
(core 15, skip closest_not_life when comparing) and the same with `--questions unit-questions-reports.json`. Compare with Haiku's
14/16 on the bench (grader e683d65: number words, Scouts named only to explain).

**FREE TEST BENCH (2026-12-18, the leader's plan):** `eval/bench.mjs` lets a Claude helper (Haiku, the Anthropic model
closest to the free one) answer the unit questions with ScouterBot's own instructions, tools and the real files; no neurons.
First fresh-data test: Troop 2020 **Girls** (7 Scouts; files `Troop2020G_*_20261218.csv`, `Troop_2020_G_scouts.csv`, downloaded via
Chrome), 16 unit questions, 4 Haiku helpers x 4 questions: **graded 11/16, but all 5 "fails" are right answers the grader
cannot see**: a Scout named only to explain (comm8, smc_all_approved), a number written as a word ("Six", "Twelve": pct50,
mb_one_scout), and "nobody" with a full table shown as background (ready_smc, debatable). closest_not_life skipped (grader
cannot tell readings apart with 7 Scouts). About 275,000 Claude tokens for the 16. **Grader changes need the leader's yes**
(never move a number silently). Scoutbook's unit switch did not hold once: the first exports were the Boys troop; check file
identity when fetching. Next: the leader decides on the grader; then the free model on the same Girls questions.

**START HERE (2026-12-18).** Leader stays on the free plan; testing rules now in CLAUDE.md ("Testing on the free tier").
- Report questions (`eval/unit-questions-reports.json`, run with `--questions ... --reports ...`), 3 tries each:
  Order of the Arrow 3/3; missing join date 0/3 -> 3/3 after `missing` filter (3087a44); no service hours in 2026
  0/3 -> 0/3 -> 2/3 after the checks name each tool's own narrowing settings (4fd8a0c, Worker 357f6958). 20 camping nights 1/1 (12-17).
- Core 15 x 2 after it (`20261218-132415`): 23/29 graded (79%), first two tries 23 right = same as 12-17's first two
  tries; 3 questions better, 3 worse: noise, no harm. The last answer stopped at Cloudflare's limit at ~7,900 of our
  metered neurons (its window is rolling, so the day before still counted).
- Neurons 12-18: ~7,900 (runs `20261218-131537`, `-132004`, `-132240`, `-132415`).

**START HERE (2026-12-17, end of day).** Today: 6,919 of 8,000 neurons.
- Core run `20261217-144907` on b6e61db, the first complete one (45/45): **37/45 (82%), right every time 10/15**.
  Same level as 12-14 (83%, 11/15 with 9 tries skipped). Policy is now the weakest: eagle_bor 0/3, texting 1/3.
  eagle_bor never searched the guides in any run since 12-12 (earlier passes were luck); texting's search finds only
  merit badge text, so check whether the index holds the Youth Protection / digital communication policy at all.
- H14: the raw queries named an award absent from the Advancements Export and both "agreed" every Scout lacked it;
  b6e61db refuses such queries. Re-run `20261217-144857` (130 neurons): **wrong, a non-answer** ("Let me check what's
  available."); the old check only caught announcements that start the reply, on the last step. Fixed, NOT deployed
  yet: `endsByAnnouncing` (any step) sends it back to do the lookup; if it still has nothing, the leader gets an
  honest "I could not answer this". Replayed on 315 saved replies: flags 9, none of them right answers. H14 still needs a source
  that holds Service Stars to be answered.
- **Leader's corrections:** Scoutbook is the authoritative record and tracks every award. Never say "not tracked in
  Scoutbook" or that a Scout is "missing" an award: name the report checked; without it a Scout has "not earned" it.
- **BUILT AND DEPLOYED (Worker 319ec194, 2026-12-17 evening), not tried in Chrome yet:** three more Scoutbook reports as
  sources: Scout/Members Export, Activity Log Export, Merit Badge In-Progress (`extension/src/library/reports.js`,
  `loadReport` in db.js). Added by the leader in Settings > "Scoutbook reports" (files, in memory only). Tools: troop_roster
  gains patrol, grade, date joined, swim, Order of the Arrow; new activity_totals (nights, days, hours, miles; per Scout or patrol;
  dates). In-Progress turns 4 wrongly "not started" badges into started. Checked on the real files: all 70 totals Scoutbook
  prints for the unit's Scouts match. The tables are not in the raw-SQL schema on purpose (tools only).
  First live question, "Who has at least 20 nights of camping?": PASS, all 12 Scouts, 216 neurons (`20261217-153440`).
  The deploy also carries 4aad389 ("Let me check" fix). **Next:** (1) the other 3 of `eval/unit-questions-reports.json`, then a core
  run to check the longer instructions did no harm; (2) leader reloads the extension and tries the button; (3) fetch these reports automatically: first check in Chrome
  that their Export buttons go through window.open like the Advancements one; In-Progress needs the 5 steps; (4) OA Eligibility.
- **Biggest gap: ScouterBot pulls ONE Scoutbook report** (Advancements Export). Proposed next, awaiting the leader's
  yes: the IAR as second source (already in Downloads; holds leadership positions), then camping / service / hiking
  logs and the roster. Open question to the leader: where Scoutbook Plus shows Service Stars.

**2026-12-15: core run with the new tool descriptions AND the answer check, `20261215-164221`: WORSE** than 12-14:
27/38 graded (71%), right every time 8/15 (12-14: 83%, 11/15), 6,884 neurons (181 per answer vs 145), 7 skipped.
Evidence from the trajectories: the check sent back 8 answers, 5 of which then passed, but some of its claims were
false (it said S1 and S22 are Life Scouts; S1 is Star), pushing the model off right answers; and it is meant to run
once per answer but the Worker is stateless per round trip, so `nudged` forgets it and it fired up to 3 times on one
question (same flaw for the older checks). Policy 0/4 (3/4 on 12-14): eagle_bor went to rank_progress, whose new
description mentions boards of review, instead of search_official_guides; texting's search found only merit badge
text. Two changes were measured together, so their effects are not separated yet. **Undone 2026-12-17 (leader):**
tool descriptions reverted (76d4abe) and `ANSWER_REVIEW = ""`; the live code equals the 11/15 version except for the
switched-off check. From now on measure one change at a time. **Fixed 2026-12-17:** the answer check now runs once per
question across round trips (it finds its own note in the conversation); it is off, so live behavior is unchanged and
this was not deployed. The older checks also reset per round trip, but were left alone on purpose: counted in the
saved runs, one repeated in only 2 of 36 answers on 12-14, and both passed. Next, only if wanted: a checker on a different,
stronger model (Llama 3.3 70B, ~5x the neurons), tried on a few questions first.

**Later 2026-12-14 (from Anthropic's context-engineering article and a Claude Code guide, read with the leader):**
tool descriptions now say what each returns and where its job ends (76d4abe); an independent answer check
(b8b57bf, `ANSWER_REVIEW = "on"` in wrangler.toml, Worker d20c9a28): a fresh tool-free call compares the question
with the placed tables and the words by explicit criteria, and a "fix" goes back once. First live test
(`20261214-142832`): "closest" (failing 3/3 before) PASSED, the check caught the full table and the model narrowed
it to S8 and S3; it cost 354 neurons vs ~130 (an extra check call plus the redo). **Next: a core run to measure
both** (expect ~6,000-7,500 neurons with the check; needs a fresh day's allowance; **the leader said yes on 12-14 to
running it the next day**: check the allowance first, cap with AI_BUDGET_OK, compare with 11/15 from `20261214-135402`); turn the check off with
`ANSWER_REVIEW = ""` if it does not pay for its cost.

**Decided 2026-12-14 by the leader: v3 is the default agent** in the extension (storage.js: v2 only when explicitly
chosen; Settings switch "Use the new agent (v3, the default)"). The eval's `--agent` still defaults to v2 for
comparison runs. The leader reloads the extension to get it.

**Start here (2026-12-14):** held-out H4 and H5 now judged **right** by the leader (run `20261214-133916`, 343 neurons)
after b84e9db (deployed, Worker 27fef962): requirement_status shows recorded requirements when an item has no official
list (33 awards, 32 badges, 14 ranks were silently empty); a name that is a rank requirement is found as one; new
eagle_progress tool (13 Eagle-required slots, each choice once). **Held-out, latest verdict for all 15: Right 10,
Partly 4, Wrong 1 (H14).** **Core re-measured after b84e9db (run `20261214-135402`): 30/36 graded (83%), right every
time 11/15** (v2 4/15; v3 8/15 on 12-08 and 12-11, 9/15 on 12-12), 5,212 neurons, 9 third tries skipped at the cap.
Still failing: "closest" 3/3 (full table placed, or 0 Scouts named; the leader decides the reading); once each: board
of review (right prose, but placed a 508-row requirement table), texting (the guide search did not surface the Youth
Protection digital rule; it said nothing forbids texting), Communication 8 (counted S8, awaiting approval, as not
done). Open: H14's cause (needs the leader's yes to read its lookups); a core run to check for
regressions (~5,000 neurons); the leader's decision on "closest" and on v3 as default; the leader reloads the
extension in Chrome.

**Earlier start-here (2026-12-12, autonomous day; the leader was away and asked Claude to apply fixes it could reasonably
believe correct, within the day's 8,000-neuron Worker budget):**
- Held-out re-run `20261212-140728` (H4, H5, H8, H11-H14 answered; H15 skipped at the 2,000 cap; 1,823 neurons, run
  on the c82e504 tools). **For the leader to judge:** `C:\Users\ranma\Downloads\ScouterBot-holdout-review-20261212-140728.html`.
  Structure only: H11-H14 and H5 placed tables; H4 and H8 did not. Their lookups (already seen by the leader's yes)
  showed two more tool classes: H4 asked for an award as a merit badge ("not found"); H8 sent the same SQL twice.
- Fixes 0ee78dd, deployed (Worker b62f3f4a): several statuses at once (union); a filter excluding every rank refused;
  a wrong category corrected and said; with several items the missing ones named, not fatal; raw-query notes list the
  unit tools; a policy answer that ignores the look-first check gets a Worker-run guide search with the question.
- Core run after these fixes, `20261212-141141`: **28/36 graded (78%), right every time 9/15** (best so far; v2 4/15,
  v3 8/15 on 12-08 and 12-11), 5,138 neurons, 9 third tries skipped at the cap. Still failing: "closest to next rank"
  3/3 (the model places the full sorted table instead of the closest few: a reading question for the leader, not
  fixed in code); Court of Honor and counselor once each (repeated the call, then "I'll check ..." / "I'm looking
  ..."); Totin' Chip once (placed "not started" only); one-Scout badges once (typed the table, no count stated);
  Eagle-required once ASKED.
- Fix 69941a4, deployed (Worker 4ecafb2e), not yet measured: "I'm looking ..." counts as an announcement; an answer
  that is still only an announcement after the last check shows the model's own lookup result, unchanged and labelled.
- H15 answered (`20261212-141918`, 112 neurons). **All 8 held-out answers for the leader to judge on one page:**
  `C:\Users\ranma\Downloads\ScouterBot-holdout-review-20261212-140728+20261212-141918.html` (review-holdout.mjs now
  takes several run ids).
- **Judged by the leader (2026-12-14):** the 8 re-run answers (H4, H5, H8, H11-H15): Right 2, Partly 3, Wrong 3
  (H4, H5, H14). Latest verdict for all 15 held-out questions (H1-H3, H6, H7, H9, H10 from the 12-11 run): **Right 8,
  Partly 4, Wrong 3 (H4, H5, H14)**. H8 moved from wrong to right or partly. The H4/H5 answers came from the c82e504
  tools, before 0ee78dd (wrong category corrected; several items; statuses) and 69941a4; they are not re-measured.
- Day total ~7,200 of the Worker's 8,000. The leader should reload the extension in Chrome (Claude in Chrome cannot
  open chrome://extensions). Next: the leader judges the 8; then a core run to measure 69941a4; then the decision on
  v3 as default, and on "closest" (top few vs full sorted table).

**Earlier start-here (2026-12-12 plan):** the held-out tool fixes (c82e504: long rows cut short instead of hiding all; "approved"
and "completed" accepted; versions of one item used together) are deployed (Worker b899d502) and passed the free
checks, NOT yet measured live. Proposed next (state the cost and get the leader's yes first): one fresh held-out run of
the three wrong ones plus the five never run, `--agent v3 --holdout C:\Users\ranma\Downloads\ScouterBot-holdout.txt
--only H4,H5,H8,H11,H12,H13,H14,H15`, about 1,500-2,000 neurons; then `node eval/review-holdout.mjs <export> <run id>`
for the leader to judge (open the page for the leader; never read questions or replies). Do not `--resume` run
`20261211-193515`: its answers came from the tools before the fix. H4/H5/H8 lookups were read with the leader's yes,
so those three are no longer fully unseen; the other twelve are.

**Start here (2026-12-11, done):** v3 is deployed (Worker 4eeaed8b) with the repeat-call fix (7f8c7c6). The leader said yes
on 2026-12-10 to measuring it on 2026-12-11, in this order (check the allowance first; state the cost again before starting):
1. **Fresh v3 core run**, 15 x 3, `--agent v3 --reps 3`, about 5,000 neurons (`AI_BUDGET_OK=5500`). Do not resume
   `20261210-191720`: its answers came from the code before the fix.
2. **v3 held-out run** x 1, `--agent v3 --holdout <file>`, about 2,200 neurons. Ask the leader for the file's path;
   never open it.
3. Compare right-every-time with v2 (4/15, run `20261207-175342`) and v3 on 12-08 (8/15, run `20261208-150851`);
   the leader decides whether v3 becomes the default.

Runs on 2026-12-10 (export `Troop2020B_Advancement_20261207.csv`): v3 core re-run after the 12-08 fixes,
`20261210-191720`: 25/36 graded (69%), right every time 6/15, 5,118 neurons, stopped at the budget with 9 skipped
(about 142 neurons per answer vs 77 on 12-08). Wrong answers by cause, from the trajectories: (a) 4 were a dead end
made by the loop's own checks (Court of Honor x2, one-Scout badges, all-approved conference): told to "call the tool
again" narrower, the model repeated the identical call, was blocked twice and ended with "I'll check ...". Fixed in
7f8c7c6: a repeat is told which RESULT it already has; "call again" only when the tool can be narrowed; the last check
lists the results. Court of Honor then passed once (`20261210-194138`, 93 neurons). (b) 6 were wrong readings or
narrowing (S8 awaiting approval counted as not done; raw SQL instead of requirement_status; every Scout placed for
"closest"; 0 Scouts for the conference; the Eagle Scout S12 not excluded). (c) 1 policy (texting: searched, then said
it could not answer). (b) and (c) are not addressed yet.

**2026-12-11 results:** fresh v3 core run `20261211-192132`: 28/38 graded (74%), right every time 8/15, 5,120
neurons, 7 skipped at the cap; no "I'll check ..." dead ends (4 the day before). Held-out run `20261211-193515`
(v3, 10 of 15 answered before the 2,500 cap, 2,336 neurons; H11-H15 not run, `--resume`): judged by the leader on the
review page (`eval/review-holdout.mjs`): **Right 6, Partly 1, Wrong 3 (H4, H5, H8)**. Without reading questions or
replies: every wrong answer ended in free-form SQL with no placed table (H8 used only SQL; H4 and H5 got empty
results from the unit tools first); every answer judged right placed a table from a unit tool.

**Earlier start-here (2026-12-08, steps 1-7 done since):** agent v3 is BUILT (commit 6a63147, D44, `docs/AGENT-V3-DESIGN.md`) with no AI used, and
NOT yet measured or deployed. The leader is writing 10-15 held-out questions in a plain text file outside the project
(format in `eval/README.md`; never open it, use `--holdout <file> --check`). Tomorrow, in order:
1. **Deploy the Worker** (leader's approval: auto mode blocks `npx wrangler deploy`). Adds `/api/agent3`; v2 unchanged.
   Check with the empty-request call (free).
2. **Leader reloads the extension** (mask fix for Scouting titles, v3 switch in Settings, off by default).
3. **Check the allowance** (`/admin/stats`; Cloudflare's window is rolling, not the UTC day).
4. **Free checks** on the latest export: `--selftest`, `--tools-check`, `--holdout <file> --check`.
5. **One v3 question, one try** (state cost, ~150 neurons, get a yes), e.g. `--agent v3 --only totin_not`.
6. **v3 core run**: 15 x 3 with `--agent v3` (state cost first; v2's was 5,655; finish with `--resume` if cut).
7. **Held-out**: v3 x 1 (and v2 x 1 for comparison if the budget allows), `--holdout <file>`.
8. Compare v2 vs v3 on right-every-time (core and held-out); the leader decides whether to switch the default.
9. Finish the v2 baseline's 8 skipped answers only if still useful (`--resume 20261207-175342`).

**Latest (2026-12-07 evening):** first measured baseline: run `20261207-175342` (core x 3 reps, today's export
`Troop2020B_Advancement_20261207.csv`): **17/37 graded = 46%** (reps 29-53%), pass^3 4/15, 5,655 neurons, 8 answers
skipped at the budget (finish with `--resume 20261207-175342` and the same export). Failure causes from the saved
trajectories: both self-check queries agreeing on the same misreading (~8), SQL friction and repeated identical
lookups (~6), stopped and showed both readings (3), never looked (2), found then dropped while writing (2).
Fixes since, all deployed (Worker 3a53d340) and pushed: apostrophe hint in SQL errors; a lookup repeated twice ends
the loop; one name per award in every table (`export_item` keeps Scoutbook's text); Court of Honor truth per the
leader (no Cub Scout items; Eagle + Palms of a Scout whose Eagle is still to present belong to his own Eagle COH);
`--regrade` re-scores saved runs without AI. **Decided later that day:** replace the agent layer (not the rest of
v2) with purpose-built tools: design in `docs/AGENT-V3-DESIGN.md`, to be built alongside v2 and judged by the eval
and held-out questions (leader to approve the design's four decisions first). The steps below were the plan before
that decision: (1) re-run the baseline questions after these fixes (cost
stated and approved first; about 150 neurons per answer, 300-500 for hard ones); (2) the "is it the model?"
comparison on a small set; (3) then decide on purpose-built tools for common questions (the model picks the tool;
code answers exactly) vs. free-form SQL. Open: held-out questions from the leader; "Jonathan" is another name for
S22 in the Advancement History report but not in the export. Run cost reality: answers take 10-200 s each.

**2026-12-07:** Basecamp review (`docs/RECOMMENDATIONS-basecamp.md`) steps 1-2 done. `CLAUDE.md` holds the project
rules; `.claude/hooks/` test every JS edit and block OneDrive installs and live AI commands without
`AI_BUDGET_OK=<neurons>`. D43: the eval harness (`eval/README.md`): shared agent loop, reps with pass@k / pass^k,
errors kept out of the rate, saved trajectories, run history (`eval/runs.jsonl`), categories, neurons per question,
`--selftest` for the graders. Tested end to end against a local mock Worker (no AI). **Not done:** the Worker
change that reports neurons per request is committed but NOT deployed (`cd worker && npx wrangler deploy`); until it
is, a live run stops after the first question (it cannot enforce the budget). **Next:** the leader writes 10-15
held-out questions (a file with `"split": "holdout"`, kept from Claude); then one budgeted baseline: check the
allowance, `--only pct50` first, then core x 3 reps + held-out x 1, cost stated and approved first.

**2026-11-29 update:** D38-D39 added rank_progress, rank_readiness and item_progress to the session library, Scoutbook status terms (completed = awaiting approval), counselor vs leader approval, and the Eagle council process. Verified live: ready for conference, completed requirements awaiting approval, counselor-approved badges, Eagle-required not started, Eagle board approval. Latest commit: see `git log`.

Later on 2026-11-29: D40 self-checking (two independent queries compared by code, Llama escalation on disagreement), next_step and pct_ columns in rank_readiness, numbers-must-come-from-lookups check. Re-test pending (budget): "Do we have any Scouts that have all requirements for their rank approved and are waiting for a Scoutmasters Conference?" (expect S1), "Eagle-required not started except our Eagle" (expect 295 rows, 25 Scouts), ready for board (S3), completed rank requirements awaiting approval, counselor-approved badges (S5 Cooking, S6 Swimming). Measure neurons per question before more building.

D41 (2026-11-29 evening): requirement_progress for merit badges and awards (the rank treatment, finally applied to badges/awards), server-side "How I read this" from the agreed check, tool requests written as text are run, 80-message limit with the leader asked before any history is left out. Retest also: "Can you list the Scouts who need to complete requirement 8 for the Communication Merit Badge?" -> S3, S6, S7, S14, S22 (S8: completed, awaiting approval).

2026-11-30 ~01:20 UTC: D42 (Llama removed from the agent; two disagreeing checks -> server shows both results; failure trace in the side panel). Test set ready: eval/unit-questions.json (14 of the leader's real questions, expected answers computed from the export by truth SQL) and eval/run-unit.mjs (`node eval/run-unit.mjs <export.csv> --truth` prints expected answers with no AI; without --truth it runs the live agent and grades PASS/FAIL/ASKED; --only id1,id2). NOT YET RUN: Cloudflare refused with 4006 "daily free allocation used up" while its analytics showed only 3,846 neurons since 00:00 UTC (8,056 the previous UTC day): the free window apparently does not reset at 00:00 UTC (rolling 24 h or another hour). The Worker's meter assumes UTC days. Next session: (1) run the test set once, measuring one question first; (2) report the pass rate; (3) fix failures by cause; (4) consider aligning the budget meter with Cloudflare's real window, or Workers Paid ($5/month) which removes the hard stop.

(Original 2026-11-28 notes follow.)

Paused on purpose: Cloudflare's free Workers AI allowance (10,000 neurons/day) ran out at about 05:00 UTC on
2026-11-28, mostly because of testing. It resets at 00:00 UTC. Everything below is committed on branch
`v2-feature-build` (latest `f82d0c7`) and deployed to `https://scouterbot.scouterbot.workers.dev`.

## How the leader wants this built (read first)

- **The LLM reasons and decides.** It gets its purpose, where the information is, the guardrails, and tools, and works
  out what the question means and which tools to use. No answer templates, no "list of question types", no canned
  layouts or suggestion lists in prompts. When something fails, fix the *data* or the *tools*, or enforce a guardrail
  in code; do not add a rule that scripts the answer.
- **Answers must be grounded.** Policy comes from the indexed official guides (cited). Unit facts come from the unit's
  own records. General knowledge must be labeled as such.
- **Don't waste the free tier.** No live AI tests without the leader asking, and say the cost first. Check things
  locally (the session library runs in Node against the real export with no AI).
- **Never install anything into OneDrive.** Install to scratch/local folders and copy only what the project needs.
- **Loop through options and test instead of asking** for things that can be decided by testing, but the leader
  decides anything that changes privacy, cost or billing.
- The leader tests with deliberately unusual ("curveball") questions. Build for questions nobody anticipated.

## Architecture now (decisions D35-D37 in DESIGN.md)

1. **Agent (`worker/src/agent.js`, `POST /api/agent`).** One system prompt: PURPOSE / WHERE INFORMATION IS /
   GUARDRAILS / HOW TO WORK. Tools:
   - `search_official_guides` (Worker): hybrid RAG over the indexed guides (vector + BM25 keyword, D31).
   - `get_official_requirements` (Worker): exact requirement list of one rank, merit badge or Scouts BSA award, looked
     up by name in the keyword index (`officialRequirements()`).
   - `query_unit_data` (browser): one read-only SQLite SELECT over the session library. Schema in
     `extension/src/library/db.js` `SCHEMA`, copied to `worker/src/unit-schema.js` (a test keeps them identical).
   - `read_current_page` (browser): the open Scoutbook/scouting.org page, anonymized, after the privacy preview.
   The extension holds the anonymized conversation; the Worker is stateless. Browser tool calls go back to the
   extension, which runs them and posts the conversation again (up to 8 rounds; up to 10 model calls per request, the
   last one must answer).
2. **Guardrails enforced in code, not only in the prompt:** an answer that mentions Scout codes with no unit-data
   lookup this question is sent back once; a long answer with no lookup at all is sent back once ("search the guides
   and cite, or label general knowledge"); identical repeat lookups are not re-run; citations normalized to `[n]`
   and checked against real sources; the fallback model's "(Looking up: ...)" echo is never shown as an answer.
3. **Session library (`extension/src/library/db.js`, D37).** The Advancements Export (pulled from Scoutbook Plus by
   `extension/src/advancement/pull.js`) is loaded into an in-memory sql.js database: tables `scouts`, `earned`
   (one row per completed rank/merit badge/award; `program` Cub Scouts/Scouts BSA/Any; `status` needs approval /
   to present / presented), `requirements` (one row per recorded requirement). Scouts are codes (S1...); names never
   leave the browser and are restored only on screen. Destroyed on New chat, a new export, 30 min idle, or closing
   the panel. sql.js is vendored in `extension/vendor/sqljs` (MIT); the manifest CSP allows only
   `'wasm-unsafe-eval'` for it.
4. **Models.** `@cf/zai-org/glm-4.7-flash` (thinking off). Fallback `@cf/meta/llama-3.3-70b-instruct-fp8-fast` when
   GLM errors or is overloaded (it gets a flattened, tool-free history). Llama costs ~5x the neurons.
5. **Budget (D33).** Every model call is metered from the model's reported neurons into the D1 `usage` key `gn`
   (late answers after a timeout are metered too). Questions stop at `NEURON_BUDGET` = 8,000. When Cloudflare reports
   its own allocation is used up (error 4006) the Worker stops calling models for the day and returns a clear
   "free daily AI allowance is used up" message.
6. **Index.** Guide to Safe Scouting, Guide to Advancement (two-column PDF fix), rank requirements, merit badge
   requirements, and (new today) ~180 Scouts BSA award requirements from `api.scouting.org/advancements/awards`
   (crawler source `awards`, type `awardapi`).
7. **Older paths still present as fallback:** `/api/interpret` + local plan engine (`engine.js`), `/api/troop`
   (digest), `/api/chat`. The side panel uses the agent first and now shows the agent's error when it falls back.

## Verified live today (against the real troop export)

- Most merit badges/awards per Scout: exact. Only-one-Scout badges: exact (19). Court of Honor "to present" list:
  exact (17 MB, 15 awards, 4 ranks). S12's National Outdoor Achievement Awards: correct.
- Coed campout compliance checklist: after the push-back, 3 guide searches and a cited checklist (one wrong line:
  "Outdoor Code" quoted the Scout Oath).
- National Honor Patrol "what's left" per Scout: correct (official list minus recorded rows).
- Cost: ~57 neurons per question with the session library (was ~1,000 with the full troop digest in the prompt).

## Open issues (in priority order)

1. **Not yet tested in Chrome** since the session library and the "I'm"/Totin' Chip fixes. First test after the
   reset: reload the extension, ask the leader's Totin' Chip question ("Who hasn't earned their Totin' Chip?").
   If the agent fails, the side panel now shows why.
2. **"What's left" for ranks: fixed 2026-11-29 (D38)** with the rank_progress table; not yet tested through the live agent. Merit badges and awards still need the same treatment (official lists from the index into the library).
3. **Name masking over-replaces** capitalised words not in its ~6,500-word list (Camp Bowman, Lake Erie, Pittsburgh,
   Leatherman become "Person 1"). The agent path also skipped the "Check for names" prompt. Proposed (leader has not
   decided yet): exact roster names + clear name patterns (Mr./Mrs., "named", first-name list) are replaced; other
   possible names go to the "Check for names" prompt; places/brands pass.
4. **More Scoutbook reports** for the library (Scout/Members Export, Activity Log for camping nights/service hours,
   others). Catalog idea: the agent sees which reports exist and pulls them on demand. Order of the Arrow, positions,
   camping nights are NOT in the Advancements Export; the bot must say so, not guess.
5. **Purchasing:** the public award list has `price` and `sku`; a prices table in the library would answer "what will
   the Court of Honor cost".
6. Ambiguity handling: "how many awards" counted distinct types (16) not total (32) and said so; acceptable but watch.
7. Meter vs. Cloudflare drift: compare `/admin/stats` usageToday with Cloudflare analytics
   (`aiInferenceAdaptiveGroups` via the Cloudflare GraphQL API) after a day of normal use.

## How to resume

- Worker: `cd worker && npm test` (99 tests) then `npx wrangler deploy`.
- Extension: `cd extension && node --test test/*.test.js` (91 pass; 4 files need jsdom, not installed, and fail).
- Reload the unpacked extension in Chrome (ID `ghicmmeoggijcobelkfdelehkdjgmogj`) after extension changes.
- Admin token: `worker/.scouterbot-secrets.txt` is the copy the live Worker accepts (the user-folder copy is stale;
  `worker/secrets.ps1` Repair-ScouterbotSecrets has not been run).
- Re-index awards: `cd crawler && ADMIN_TOKEN=... node crawl.mjs --only awards --worker https://scouterbot.scouterbot.workers.dev`.
- Local, no-AI checks of the library: load the export with sql.js in Node (`createLibrary(SQL).loadAdvancements(csv)`)
  and run SQL; this is how today's answers were verified.
- Budget today: check D1 `SELECT n FROM usage WHERE day=<UTC day> AND k='gn'` and `/admin/stats`.
