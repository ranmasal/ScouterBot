# Reports available in Scoutbook Plus (from the leader, 2026-12-17)

Scoutbook is the authoritative digital record of a Scout. ScouterBot reads **one** of these so far (marked).
"Likely use" is Claude's reading of the report names, not verified; check the real columns before building.

| Category | Report | Likely use |
|---|---|---|
| Quick Export | **Advancements Export** | IN USE: ranks, merit badges, awards, requirements, dates |
| Quick Export | Scout/Members Export | roster: patrol, age/grade, join date, positions |
| Quick Export | Activity Log Export | camping nights, service hours, hiking miles |
| Quick Export | Leaders & Parents Export | adult leaders, parent links |
| Quick Export | Payment Log Export | dues and payments |
| Activity | Activities Summary Report (includes Service Projects) | unit activity totals |
| Activity | Activity Log Report; Activity Log Report By MemberID | the activity log, formatted |
| Activity | OA Eligibility Report | Order of the Arrow eligibility |
| Advancement | Scouts BSA Individual Advancement Record | per Scout; the IAR file holds current leadership positions (seen) |
| Advancement | Scouts BSA History Report; By MemberID | per-Scout history |
| Advancement | Cub Scout History Report By MemberID | Cub Scout history |
| Advancement | Eagle Application By MemberID | Eagle application data |
| Advancement | Merit Badge In-Progress Report | partial merit badges |
| Advancement | Troop Recognition Report | what to present |
| Calendar | Attendance Report | attendance |
| Finance | Payment Log Report | payments |
| Training | Safeguarding Youth Training Aging Report; Trained Leader Status | adult training status |
| Unit | Audit Log Report; Unit Roster Lite Report | changes; short roster |

## Known Scoutbook Plus behavior (official forum, https://discussions.scouting.org/, read 2026-12-17)

The forum (link from the leader) is where Scoutbook Plus issues and release notes are posted. Search: `/search.json?q=...`.
Answers below are from the Scoutbook User Advisory Council; the leader decides what they mean for ScouterBot.

- **Service (tenure) stars (held-out H14):** "Scoutbook does not support service stars" (t/116341, 2019). In 2026: they are
  an award people "should self track"; Scoutbook Plus "is only about current registrations" (t/510766, t/510753).
  Where the dates are: my.Scouting > Roster > Reports > **Record of Change** (date joined THIS unit, whole unit), and the
  **Unit Advancement Details** report (registration history, one person at a time, this council only). Join date on the
  Scoutbook Plus roster is typed in by hand and is often blank.
- **Merit badge "Started"** (release notes 2026-12-14, t/512743): a badge is Started when ANY of these is true: unit leader's
  initial signature has a date, a counselor is assigned, a requirement has a completion date, or a comment was added.
  ScouterBot derives "started" from the Advancements Export only, so a badge started by a signature, counselor or
  comment may show as "not started". To check against the export.
- **Eagle requirement 3** (same notes): Scoutbook Plus showed different merit badges than the Eagle Application; fixed.
- **Camping days/nights** (release notes 2026-11-11, t/512530): were calculated wrongly; fixed. Matters for older Activity Logs.

Privacy: these hold birth dates, addresses, phone numbers, payments and adult training. Load only the columns a
question needs, keep them in the browser session library, names as codes; nothing from them goes to the Worker
unmasked, and no export goes into git.
