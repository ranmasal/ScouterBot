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

## Quick Exports: real contents (the leader's files of 2026-12-17; structure and counts only)

| File name pattern | Layout | Holds |
|---|---|---|
| `Troop2020B_Advancement_*.csv` | 18 columns | as before; every row has a completion date, so nothing merely "started" is in it |
| `Troop_2020_B_scouts.csv` | 21 columns, 31 rows for 26 Scouts | patrol, grade, unit, Date Joined (no date for 5 Scouts), swim classification + date, OA member/election/ordeal/brotherhood/vigil/active |
| `Troop_2020_B_adults.csv` | 15 columns, 43 rows for 31 adults | position(s), OA dates, swim classification |
| `Troop2020BActivityLogReport_*.csv` | title row, then header on the `Log Type` row | per person and activity: Service, Conservation Service, Camping, Hiking logs; dates, hours, nights, days, frost points, miles, unit, activity name, location, notes; 2015-2026 |
| `Troop2020BPaymentLogReport_*.csv` | report layout | payments: NOT to be loaded unless the leader asks |

Checked: BSA Member ID joins all files (26 Scouts in roster = 26 in advancement). Activity sums per person and log equal
all 151 totals printed in the file (extra columns after Notes on a person's last row). The activity log also holds 33 people not
on the Scout roster (adults or former Scouts, to confirm). **32 activity rows are exact repeats** and Scoutbook's own totals
count them: show them to the leader, do not drop them silently. A Scout can have several roster rows: one row per Scout when loading.
Free-text notes and locations can hold names: do not load them.
On the fresh Advancements Export, `--tools-check` and `--selftest` pass.

## Reports that are not Quick Exports: how to run one (from the leader, 2026-12-17)

1. Reports page: click **VIEW** to the right of the report (Quick Exports have an Export button instead).
2. Click the pencil next to **Merit Badge**, tick **All**, click **OK**.
3. Click the pencil next to **Scouts**, tick **All**, click **OK**.
4. Leave **Include: All** (the default; the other choices narrow by requirement and approval state).
5. Click **CSV** (next to Run and PDF).

The leader says the other reports work this way too; each may ask for different selections. ScouterBot's pull step only
clicks a Quick Export button today, so these need their own step: open, choose All twice, CSV.

## Merit Badge In-Progress Report (`Troop2020BMBIPReport_*.csv`)

Title rows, then a header on the `Member ID` row: Member ID, Scout First, Scout Last, MBC (counselor), Rank, Location,
Merit Badge (shortened name + year, e.g. "Personal Mgmt. (2019)"), Requirements (list, or "No Requirements Complete").
Compared with the Advancements Export of the same day: 134 in-progress badges; 130 are already visible as started in the
export; **4 have "No Requirements Complete" and are invisible there, so ScouterBot calls them "not started"** (Railroading,
Sports, Weather, Communication; the last is Eagle-required). Nothing contradicts the export otherwise.
Use: mark those as started, and the counselor column. Counselors are adults: mask their names. Badge names need
matching by shortened words to the official list.

## The Reports page itself (seen in the leader's Chrome, 2026-12-17; read-only, nothing downloaded)

22 reports: 17 with VIEW, 5 with EXPORT, plus a Custom Reports tab. VIEW opens a new tab on the same service the export uses:
`reportspd.scouting.org/.../sbreports.aspx?method=ExecuteContainerAPI&container=<report>&api=ReportPresentation&OrganizationGUID=<unit>`
with no token in the address (signed-in session). Existing `isAllowedExportUrl` already covers that host and method.

| Report | container | Must choose first | Formats |
|---|---|---|---|
| OA Eligibility | SBOAEligibilityReport | nothing: shows data at once (election date optional) | Run, PDF, CSV |
| Activities Summary | (address was redacted) | nothing: shows data at once (dates, unit optional) | Run, PDF, CSV |
| Unit Roster Lite | SBLUnitRosterLiteReport | nothing: shows data at once; **address, phone, email** | Run, PDF, CSV |
| Attendance | SBAttendanceReport | dates, patrol, event type, event | Run, PDF, CSV |
| Troop Recognition | (redacted) | dates of completed awards, sort | Run, PDF, CSV |
| Audit Log | SBAuditLogReport | dates, max records, patrol | Run, PDF, CSV |
| Merit Badge In-Progress | not opened | merit badges = All, Scouts = All | Run, PDF, CSV |
| Safeguarding Youth Training Aging; Trained Leader Status | on **my.scouting.org**, token in the address | not opened further | ? |
| Scouts BSA History; Individual Advancement Record | did not open a tab this way | to check | ? |
| the three "By MemberID" reports | | ask for one member first (last name or ID) | one person at a time |
| Payment Log | not opened on purpose | | |

OA Eligibility columns: Name, Date Joined Scouts BSA, Current Rank, Rank Date, eligible and total long-term / short-term camping
nights, for Scouts and adult leaders. Scoutbook does the long-term/short-term counting itself.

**New Report > Report Builder** (`SBReportBuilderDesigner` on my.scouting.org): custom reports over Ranks, Merit Badges and Awards (~510
checkboxes), with settings such as Show % Complete, Show Dates, Show Empty Requirements, Show Comments. Its page has no
"service star", "tenure" or "year pin". Also a Custom Roster Report (not opened).
Notice on the page: from 2027-01-04 members lose full Scoutbook Plus access when their registration expires (no more 2-month grace).
