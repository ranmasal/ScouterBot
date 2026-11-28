# ScouterBot v2 - Chrome extension (Manifest V3)

Side-panel assistant for Scouting America adult leaders. No build step: plain ES modules.

## Load it
1. Chrome -> `chrome://extensions` -> turn on **Developer mode**.
2. **Load unpacked** -> choose this `extension/` folder (`node_modules/` and `test/` are ignored by Chrome; you only need them to run tests).
3. Click the ScouterBot toolbar button; the side panel opens beside your page.

## Point it at a backend
On first run the panel asks for the Worker URL (for example `https://scouterbot.<account>.workers.dev`; any `https://` host is allowed). Chrome then asks permission for **exactly that origin** (optional host permission), and the extension calls `GET /api/health` to confirm. Change it later under **Settings**.

## How questions are handled (no mode to pick)
The LLM decides what each question means (server `/api/interpret`, names replaced by "Person N" first, see `src/advancement/mask.js`); troop questions come back as a small plan that `src/advancement/engine.js` runs locally on the export. If the server can't be reached, `src/route.js` patterns decide instead:
- **About the page you have open** ("How many Scouts on this page…", "on my screen", "this roster"): reads the Scoutbook / scouting.org page in the active tab when you press Send, anonymizes it, and always shows the preview first.
- **About your troop's advancement** ("Who still needs Tenderfoot 5a?", "What does Alex still need?", "Who is ready for a board of review?", "What needs to be awarded?"): answered on your computer from the Scoutbook Plus Advancements Export. Nothing is sent to the server.
- **Everything else**: sent to the server, which answers official policy from the guides (with citations) or program ideas (labelled "Suggestion (not official)").

## What is sent / what never leaves the browser
Sent to your backend (only): your question, the last 6 turns of chat history, a random install id (stored locally), and for page questions an **anonymized** page: title, text, up to 5 tables (60 rows each), a de-identified URL and locally computed counts (`facts`).

For troop questions (D32): the question with every roster name replaced by the Scout's code, the last 2 troop turns (codes only), and a digest of the Scoutbook Plus Advancements Export in which every Scout is a code (S1, S2...). The digest holds ranks, merit badges and awards with dates and status, requirements recorded, and locally computed totals. It never holds names, member IDs or the unit name. The AI's reply uses codes; the side panel turns them back into names.

Never leaves the browser: the code-to-name map for troop answers, the alias map (memory only), the raw page, any Scoutbook credentials (none are requested). Nothing uses `chrome.storage.sync`. Stored locally: backend URL, install id, your "extra names" list.

### Privacy: what the pipeline does, and what it cannot promise
**The pipeline reduces the chance that a name is sent. It cannot guarantee removal. You, the owner/leader, are the final check, and the Preview is how you do it.**

- Every table column is treated as sensitive except an allowlist of clearly non-personal headers (rank, status, merit badge, requirement, dates, counts...). Cells elsewhere (Counselor, Approved By, Parent/Guardian, Notes, Leader, Contact...) go through name discovery.
- A capitalised-name heuristic runs over the title, headings, page text and cell text (runs of 2+ capitalised words, `Last, First`, `O'Brien`, `McDonald`, hyphenated names, names in any Latin-script accents including Vietnamese (matched with or without diacritics), ALL-CAPS names such as `JOHN SMITH` / `SMITH, JOHN` (acronyms like BSA, YPT, SPL are exempt), `Name:` / `Parent:` / `Welcome,` contexts). Discovered names become Scout A / Adult A...; first-name-only, last-name-only and common nickname forms are replaced everywhere (ordinary-word first names such as Will or Grace, and 2-letter names, only when capitalised). Rank/badge words (Star, Life, Eagle...) are protected except in name columns.
- Emails, phones, street addresses, birth dates and BSA/member ids are masked. The URL is sent as origin + path with every segment that is not a short plain word replaced by `:id`; never the query or `#` part.
- Typed messages sent to the server go through the same pipeline, and a standing "Check for names before sending" note sits above the input. Capitalised, ALL-CAPS and also lowercase words that are not in a bundled list of ~6,500 common English/Scouting words (so `is tyler brooks ready?` or `ask jane`) trigger a blocking warning when they remain: **Replace with alias and send**, **Edit message**, or **Send as typed** (explicit; your decision).
- For page questions a **Preview is always shown** (there is no "don't ask again"). It is the exact full request body, including chat history and install id. After redaction the payload is scanned again; capitalised, ALL-CAPS, lowercase-unusual words and runs of uncased scripts (Chinese/Japanese/Korean/Thai/Arabic/Hebrew/Devanagari) are **highlighted** as possible names (a name column cell that cannot be parsed, such as `李伟`, is aliased whole): click one to treat it as a name and the request is rebuilt. Read the whole preview before pressing Send.
- Aliases are only valid inside one session. "New chat", "Save names" and reading a different page clear the alias map **and the chat history** together, so an alias is never reused for a different person.
- The backend must be `https://`. No host (not even `*.workers.dev`) is trusted automatically: setup shows the exact origin and you must confirm it before Chrome asks for permission.

Known limits: a name that appears only in free text, is a single word at the start of a sentence, is a common English word used as a surname (e.g. "Young", replaced only inside full-name forms), is misspelled, or is in an image/PDF/iframe can be missed. Unusual nicknames that do not resemble the first name will be missed unless you add them in Settings or click them in the Preview. Lowercase text is only checked against the word list and flagged in the Preview (never replaced automatically), so names that are ordinary words ("mark", "grace", "rose"), names in lowercase or unusual spelling, and names inside non-Latin text may not be caught: the Preview carries a reminder to read every line, and that reading is the real safeguard. Because the word list errs toward flagging, expect some harmless highlights. A failed chat request is not retried automatically (a retry could use up two of your daily questions); only the health check retries. Page reading is generic (D20); Scoutbook-specific selectors are not included.

## Tests
`npm install` then `npm test` (node --test + jsdom; offline). Icons: `npm run icons`.
Not yet verified in a real Chrome by the author.
