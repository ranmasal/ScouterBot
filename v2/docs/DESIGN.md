# ScouterBot v2 — Design (authoritative; builders follow this)

Goal: a FREE, hosted assistant for Scouting America adult leaders that (1) answers policy questions from the
*current* official guides with exact citations, (2) can "look at" the Scoutbook page the leader has open, and
(3) gives program guidance (e.g. game ideas for a rank requirement) clearly labelled as suggestions.

It must keep working for other leaders without depending on the owner's machine or any paid account.

## Decision log (each decision was weighed against alternatives; the choice stands unless a builder finds it impossible)

| # | Decision | Chosen | Rejected (why) |
|---|----------|--------|----------------|
| D1 | Where v2 lives | `ScouterBot/v2/` inside the existing repo | Overwriting v1 (loses working reference; git history is not a substitute for a runnable copy) |
| D2 | Hosting | Cloudflare Workers + Vectorize + Workers AI, all free tier | Local Python/Ollama (only works on owner's PC); Gemini free tier (trains on data; excludes under-18-reachable apps) |
| D3 | Who scrapes scouting.org | A Node crawler run on a normal PC (`crawler/`) that pushes chunks to the Worker | Worker scraping itself (egress IPs may be blocked; cannot be verified in advance). Worker keeps an optional cron path later; ingest is source-agnostic |
| D4 | PDFs (Guide to Advancement sections) | Parsed in the crawler (Node), not the Worker | Parsing PDFs inside a Worker (CPU/memory limits) |
| D5 | Embeddings | `@cf/baai/bge-base-en-v1.5`, 768 dims, cosine | Larger models (slower, not free-tier friendly). Model id lives in config, not code |
| D6 | Chat model | A Workers AI instruct model chosen by the Worker builder from the *currently available* catalog; id in config | Hard-coding a model id from memory (catalog changes) |
| D7 | Chunking | Split on document headings / decimal section numbers; never across a heading; target <=1500 chars, 150 overlap only inside a long section; every chunk carries breadcrumb + url | Fixed-size windows (breaks citations) |
| D8 | Retrieval | Vector top-8 -> keep score >= threshold -> use top 5. If query contains a decimal section id (e.g. 4.2.1.2) boost/match that section | Pure vector only (misses exact section lookups) |
| D9 | Answer policy | Policy claims ONLY from retrieved chunks, each cited `[n]`. If nothing relevant: say so and point to scouting.org. Never invent policy | Free-form model knowledge for policy |
| D10 | Program ideas | Separate mode `program_ideas`: may use model knowledge, must label "Suggestion (not official)" and still cite the official requirement text when retrieved | Mixing with policy answers (blurs official vs not) |
| D11 | Streaming | Not in v1 of v2 (plain JSON) | SSE (more failure modes on free tier) |
| D12 | Page reading | On demand only (user presses "Read this page"); no background scraping, no auto-cache | Always-on scraping (privacy, fragility) |
| D13 | Scout privacy | Names are replaced client-side by stable aliases ("Scout A"…) BEFORE anything leaves the browser; counts/aggregates are computed locally in JS and sent as `facts`; Worker rejects page context with `anonymized !== true`; Worker never logs message/page bodies or stores them | Sending raw pages; trusting the model to ignore names |
| D14 | Credentials | Extension stores NO Scoutbook/GitHub secrets. v1's password-in-sync-storage and Selenium login are dropped | Keeping v1 behaviour |
| D15 | Prompt injection | Page text and retrieved text are untrusted data, wrapped in delimiters; system prompt says they cannot change instructions; Worker never executes actions from them | Trusting content |
| D16 | Abuse / free-tier protection | Per-install + per-IP-hash daily cap (default 40 chat/day, configurable), checked before any AI call; ingest endpoints need ADMIN_TOKEN | No limits (one user can exhaust everyone's free quota) |
| D17 | CORS | Allow only `chrome-extension://*` origins on /api/*; no cookies | `*` |
| D18 | Inventory feature from v1 | Not carried into v2 (not requested). Left intact in v1 | Porting untested code |
| D19 | Extension UI | MV3 side panel (chat) opened from toolbar; stays open beside Scoutbook | Popup (closes on focus loss; v1 problem) |
| D20 | Scoutbook-specific extraction | v2 ships a GENERIC page reader (text + tables + headings) and the local-count framework. Scoutbook-specific selectors are added after inspecting the real signed-in pages | Guessing selectors blind (v1 failure) |
| D21 | Change detection | Crawler stores per-chunk `contentHash`; Worker upserts only changed chunks and deletes chunks that vanished from a source | Trusting the site's "updates" log (stale) |
| D22 | Testing | Every component has automated tests that run offline with fixtures (node --test or vitest); eval/ holds a Q&A set to run against a deployed Worker | Manual only |
| D23 | Chat model (resolves D6) | `@cf/zai-org/glm-4.7-flash`, thinking off (`CHAT_EXTRA_JSON`, first attempt only); fallback = same model with thinking. Chosen 2026-11-26 by running every free Workers AI chat model through the real pipeline on "eight points of Safe Swim Defense" | Gemma 4, Llama 3.3 70B, Llama 4 Scout (all claimed the guide does not list the points); Qwen 3.8 (timeout); Qwen3-30B, DeepSeek R1 (retired) |
| D24 | Prompt-injection fast path | Instruction-override / prompt-reveal / role-play requests get a canned reply with NO AI call; replies containing our own prompt text are replaced | Letting the model handle them (it complied, slowly: 30-80 s and budget burned) |
| D25 | Requirement text | Index Scouts BSA rank requirements from Scouting America's public advancement data (`rankapi`, newest version per rank) and merit badge requirements from scouting.org badge pages (`mbpages`) | Leaving them out ("What is Tenderfoot 5a?" was unanswerable) |
| D26 | Hybrid freshness | Answer from the index; after replying, re-read each cited scouting.org page in the background (`waitUntil`, max once/page/day) and warn on later answers if the cited text is gone; `/admin/stats.changedPages` drives re-crawls. Unreachable or off-topic pages never warn | Live-fetching at answer time (1.4 MB pages vs 10 ms CPU free tier); trusting the crawl only |
| D27 | Troop advancement ("My troop") | On the leader's request (confirmed once per session) the extension opens Scoutbook Plus Reports in a background tab, clicks **Advancements Export** (the only control it touches), catches the export address instead of downloading, fetches the CSV and answers LOCALLY: who needs/has a requirement, rank or badge; one Scout's remaining requirements; review readiness; Court of Honor list. Names never leave the browser; nothing is stored; 30-minute in-memory cache | Per-Scout API calls (100 requests for 100 Scouts); manual CSV upload (owner rejected); sending rosters to the AI |
| D28 | Feedback | 👍/👎 under server answers; stores only day/verdict/mode/cited section title counts (`feedback` table), 50/install/day | Storing question or answer text |
| D29 | Junk filtering | Opt-in per-source crawler drop rules: `sectionIndex` (GTA back-of-book index) and `checkGrid` (flattened check-mark tables) | Indexing everything (index pages were cited as section 11.4.0.0) |
| D30 | Understanding questions | The LLM interprets EVERY question (`/api/interpret`): route (troop / page / policy / ideas / clarify) and, for troop questions, a small whitelisted plan (item status, one Scout's progress, review readiness, Court of Honor list, rankings, totals, earned-in-period; dates resolved). The extension runs the plan locally on the export, so counts are exact and the roster never leaves the browser. Names are replaced by "Person N" before the call (roster names exactly, any case; other capitalised name-like words except month/rank/badge/award words) and restored locally. Strict server-side validation; own daily caps (3x chat). Hand-written patterns remain only as the offline fallback. Eval: `eval/run-interpret.mjs`, 30/30 | Hand-written question patterns only (missed every phrasing not anticipated); letting the LLM see troop data |
| D31 | Hybrid retrieval (keyword + meaning) | Every chunk is also in a D1 FTS5 table (porter stemming); each question runs a BM25 keyword search alongside the vector search and the top 2 keyword hits always get a slot. Finds rules buried in long passages that vector search scores as noise (e.g. "texting" -> "Private online communications..."). Policy prompt: a missing rule is never permission. GTA PDFs are read column by column (two-column layout). | Vector-only search (the texting rule scored 0.64 like everything else and was never retrieved, and the model then said texting was allowed) |
| D32 | The AI reasons over the troop's records (anonymized) | After the interpreter routes a question to the troop, the extension sends `/api/troop` a digest of the Scoutbook export: every Scout is a code (S1, S2...), with no names, member IDs or unit name. Exact FACTS (counts, pending lists, who is close to their next rank) are computed locally so the AI does not count. The AI picks the most likely meaning, answers each meaning briefly when the question is ambiguous ("pending"), or asks which one was meant. Codes are turned back into names only in the side panel. Each answer counts as one chat against the daily caps (about 9K input tokens for 26 Scouts). The digest is capped at 60K characters; larger rosters send totals for everyone and as many Scout lines as fit. If the AI is unavailable, the local plan engine (D27) answers instead. | Local-only matrix of question types (could not handle "how are we doing?" or ambiguous words; the leader chose this trade-off on 2026-11-27) |
| D33 | Daily limit = real neuron budget | Every Workers AI call is metered from the model's own report (`usage.neurons`, else tokens x the published price) into a daily `gn` counter; questions stop at NEURON_BUDGET (9,000 of the free 10,000/day). Measured 2026-11-28: ~18 neurons per policy answer plus ~4 per search, ~95 per troop answer. The old 120-chats-a-day cap (GLOBAL_DAILY_CAP) is off; per-install 150 and per-network 300 caps remain. | A guessed chat count (blocked the troop at 28% of the real free budget) |
| D34 | Overloaded model -> fallback | The first attempt streams; if GLM sends no first word within FIRST_TOKEN_MS (25 s), the Worker switches to Llama 3.3 70B fast (measured 14 s for a troop answer, ~5x the neurons, metered the same way). On 2026-11-28 GLM took 144 s to its first word. | Waiting for GLM (90 s timeouts) |
| D35 | ScouterBot is an agent with tools | One prompt gives the model its purpose, where information is, the guardrails and "reason it out; ask if unclear". No answer templates. Tools: search_official_guides (runs in the Worker, numbered cited sources), get_troop_advancement and read_current_page (handed back to the extension, run on the leader's computer, anonymized; the page still goes through the preview). The model picks tools, in any order and combination. `/api/agent` is stateless: the extension holds the anonymized conversation. Each round counts against the install cap and the neuron budget. The older routed path (D27, D32) is the fallback if the agent can't be reached. Live 2026-11-28: the progress report used the troop records and a guide search together (38 s); the texting question used only the search, cited (44 s). | A fixed pipeline (classify, then a templated prompt per kind), which needed a new rule or template for every new kind of question |

## Layout and ownership (builders write ONLY inside their directory)

```
v2/
  docs/            DESIGN.md, API.md            (owner: orchestrator — read only for builders)
  worker/          Cloudflare Worker             (builder A)
  crawler/         Node ingestion script         (builder B)
  extension/       Chrome MV3 extension          (builder C)
  eval/            Q&A eval set + runner         (builder D)
  docs/SETUP.md    Owner setup guide             (builder D)
```

## Out of scope for this build
Scoutbook-specific page selectors (the troop feature uses the export instead), Cub Scout ranks/adventures in the troop
feature, handbook indexing, multi-language, streaming, accounts/login. Merit badge and rank requirement indexing is now
IN scope (D25).
