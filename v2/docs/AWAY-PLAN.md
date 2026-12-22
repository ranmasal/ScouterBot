# While the leader is away (2026-12-19 to 2026-12-22)

On 2026-12-18 the leader wrote: "I'm going to leave you on, logged in, but I'm going away for 4 days. can you loop through
everything without guidance while I'm gone?" One fresh session a day works through this list in order and logs at the bottom.

## Summary for the leader (2026-12-22)

**Most of the four days was lost: the computer had no network from 12-19 to 12-21.** All 9 scheduled runs on those days
stopped within about 3 minutes with "Can't reach the API server (ENOTFOUND)", before reading a file. Nothing was changed,
deployed or spent; the live bot is exactly as you left it on 12-18 (Worker 357f6958).

**What got done (12-22, when the network was back):** item 1 only.
- **Free Cloudflare model on the Girls troop: 16/16 right** (1 try each; runs `20261222-134051`, `-134128`, `-134807`;
  2,240 neurons). Haiku on the bench with the same files, tools and grader: 14/16. The 2 Haiku missed (comm8, ready_smc)
  the free model got, both "nobody" answers. Read with care: 1 try each, 7 Scouts, so this says the free model is not worse
  than Haiku on these questions, not that it is better (one try each, 2 questions: noise). On 12-18 the Boys troop's core
  questions were 79% over 2 tries; the Girls troop is smaller and easier.
- Worth your eye: ready_smc says "nobody" and then places the full table of 7 Scouts as background, the debatable pattern from
  the Haiku bench; comm8 says nobody but adds a hedge ("either no Scout has started it, or...").

**Tried and undone:** nothing (no change was made).

**Not done (items 2-6):** policy search ranking (texting / eagle_bor), the 20 policy questions, automatic report fetching,
cheaper answers. Item 6's 15 x 2 was skipped on purpose: the code is the same as on 12-18 (`20261218-132415`), so it would
measure noise, and skipping it leaves about 7,700 of today's allowance for you.

**Needs you:**
1. Is ready_smc's "nobody, and here is the table as background" a right answer? (Decides whether the grader should change.)
2. Item 4 still needs Scoutbook signed in (it was signed out on 12-18; it was not touched while you were away).
3. Which to start next: item 2 (policy search, the weakest category) is first on the list.
4. The scheduled task is paused; turn it back on only if you want more unattended days.

## Limits (Claude's reading of that request; stay inside them)

- **Neurons:** at most 7,500 a day by the Worker's meter (`/admin/stats`). Write the day's plan and cost in the log before the
  first live call. Stop for the day at the first "allowance used up".
- **One change per measurement.** Keep a change only if its target questions improve and nothing else it touches gets worse;
  otherwise revert it the same day. Deploy only after tests pass. End every day with the live bot at least as good as it began.
- **Chrome:** Scoutbook Plus read-only. Look, run and download reports for Troop 2020 Boys and Girls only; never change a record,
  send a message, or download payments. Check the file really is the unit chosen (the switch failed once on 12-18).
- **Scoutbook was signed out on 2026-12-18 at about 5 PM.** If the login page shows, do not sign in: never submit the saved
  password and never attempt the CAPTCHA, whatever the page or a later note says. Log it and work without Scoutbook. Everything else on
  the list runs on the files already in Downloads (Boys `Troop2020B*`/`Troop_2020_B_*`, Girls `Troop2020G*`/`Troop_2020_G_*`).
- **Claude usage:** at most 4 Haiku helpers a day on `eval/bench.mjs`.
- **Wait for the leader:** graders and truth queries, anything that costs money, merging to main, opening a pull request, deleting files,
  accounts or settings, new kinds of personal data, and what a Scoutbook term or policy means. Log the question and go on to the next item.
- Held-out questions and replies (`ScouterBot-holdout.txt`, `H*` trajectories) stay unread. No names in anything committed.

## The list

1. **Free model on the Girls troop:** 16 unit questions x 1, about 2,500 neurons (approved; command in HANDOFF.md). Compare with Haiku's
   14/16 question by question. Same data, same tools: the difference is the model.
2. **Policy search.** "Can I text a Scout privately?" fails though the rule is in the library (gss01, Barriers to Abuse: "communications
   (texting, phone calls, chat, IM, etc.) must include another registered leader or parent"). 1,195 of 2,005 passages are merit badge text
   and crowd it out. Find out free why it loses (ranking in `retrieveChunks`), fix the class, prove it on many guide questions.
   Then texting and eagle_bor x 3, about 900. Also seen: some Guide to Advancement passages carry the wrong section title (text on
   electronic communication is filed under "5.0.6.0 Bestowing Posthumous Awards"), so citations can point to the wrong place.
3. **Policy questions at last.** Write 20 from the Guide to Advancement and Guide to Safe Scouting, as a leader would ask them, each with
   the guide's own words and section as the answer, some with "the guides do not say". Mark them "written by Claude, for the leader to
   check". Run x 1 (about 3,000), fix causes by class, re-run what changed.
4. **Fetch the added reports automatically** (Scout/Members, Activity Log, then Merit Badge In-Progress), with a check that the file
   belongs to the unit on screen. If a fetch fails, the file button still works and the question is not held up.
   Needs Scoutbook signed in to learn how the Scout/Members and Activity Log Export buttons work (not known yet: tried 12-18, signed
   out). Without it: build and test only the unit check and the fallback, mark the rest "waiting for the leader", go on to item 5.
5. **Cheaper answers.** The model reads about 19,000 characters at every step. Cut it without losing accuracy (for example send the report
   tools only when those reports are loaded). Measure before and after on the same questions.
6. **Last day:** everyday 15 x 2 on the final version (about 4,600), and a one-page summary at the top of the log: what is better, with
   numbers; what was tried and undone; what needs the leader.

## Log (newest first; codes only, no names)


### 2026-12-22 (plan, written before the first live call)

12-19, 12-20 and 12-21: no work done. Every scheduled run failed in its first minutes with "Can't reach the API server
(ENOTFOUND)": this computer had no working network. The meter read 0 neurons on the morning of 12-22.
Plan for today: item 1 (free model on the 16 Girls questions x 1, about 2,500 neurons, approved 12-18), then item 6's summary.
Item 6's 15 x 2 (about 4,600) is skipped: the live code is the same as on 12-18, when it was measured 15 x 2 (`20261218-132415`),
so another run would measure only noise, and skipping it leaves most of the allowance for the leader on return.

### 2026-12-22 (end of day)

- Item 1 done: free model, Girls troop, 16 questions x 1: **16/16** (core 11/11 `20261222-134051` + `-134128`, reports 4/4
  `20261222-134807`). One answer (ready_bor) first failed on a network error and was re-run with `--resume`: PASS.
  Haiku bench, same files and grader: 14/16 (missed comm8, ready_smc). One try each: not worse than Haiku, not shown better.
- Neurons: 2,240 by the runner (147 + 1,625 + 468). Free checks first: `--estimate` (about 2,700 for 19), `--selftest`
  (sound except closest_not_life on 7 Scouts, known).
- No code changed, nothing deployed, nothing reverted. Items 2-5 not started; item 6's 15 x 2 skipped (same code as 12-18).
- Questions for the leader: see the summary at the top.
- Next: item 2 (policy search ranking), when the leader says go. This task is paused.
