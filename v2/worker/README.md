# ScouterBot v2 Worker

The free, hosted brain of ScouterBot. It runs on Cloudflare (Workers + Workers AI + Vectorize + D1), all on the free plan.
You do this setup once. Nothing here needs a credit card unless you choose to upgrade.

## One-time setup (copy and paste, in this folder)

You need Node.js 20 or newer and a free Cloudflare account (https://dash.cloudflare.com/sign-up).

```bash
cd v2/worker
npm install

# 1. Log in (opens a browser window)
npx wrangler login

# 2. Create the vector index. These numbers MUST be exactly 768 and cosine.
npx wrangler vectorize create scouterbot-v2 --dimensions=768 --metric=cosine

# 3. Tell the index to remember section numbers (needed for "4.2.1.2" lookups).
#    Do this BEFORE the first ingest, or those lookups will not work.
npx wrangler vectorize create-metadata-index scouterbot-v2 --property-name=secnum --type=string

# 4. Create the small database (it counts daily usage and remembers which chunks are loaded)
npx wrangler d1 create scouterbot
#    -> copy the "database_id" it prints and paste it into wrangler.toml, replacing REPLACE_WITH_D1_DATABASE_ID

# 5. Create the tables (safe to re-run; run it again after upgrading, it adds the small `source_stats` table
#    and fills it from your existing data)
npx wrangler d1 execute scouterbot --remote --file=schema.sql

# 6. Deploy (prints your URL, like https://scouterbot.YOURNAME.workers.dev)
npx wrangler deploy

# 7. Set the secrets (it will ask you to paste each value; make ADMIN_TOKEN a long random string and save it somewhere safe)
npx wrangler secret put ADMIN_TOKEN
npx wrangler secret put IP_SALT      # REQUIRED: any long random string; used to hash visitor IP addresses
```

`IP_SALT` is required. There is no built-in fallback: if it is not set, `/api/chat` answers HTTP 503 `not_ready`
and the Worker logs a line saying `ip_salt_unset` (it never logs question text).

```bash
# 8. After you load the extension in Chrome, lock the Worker to YOUR extension.
#    Open chrome://extensions, turn on Developer mode, and copy the 32-letter ID under ScouterBot.
#    Put it in wrangler.toml:   ALLOWED_EXTENSION_IDS = "abcdefghijklmnopabcdefghijklmnop"
#    (several ids: comma separated), then:
npx wrangler deploy
```

Until you set `ALLOWED_EXTENSION_IDS` the Worker accepts any well-formed `chrome-extension://<32 letters a-p>` origin, so
someone else's extension (or a copy of yours) could spend your free AI budget. Setting it is strongly recommended.
Note that the Origin header is only a speed bump against casual cross-site abuse, not authentication: a script outside a browser can fake it.
The per-install, per-network and global daily caps below are the real protection.
`POST /api/*` additionally requires `Content-Type: application/json` (this forces a browser preflight). Failing either check returns
HTTP 403 with error code `unauthorized`. IPv6 visitors are counted per /64 network, and only `CF-Connecting-IP` is trusted (never `X-Forwarded-For`).

Check it: open `https://<your-url>/api/health` in a browser (GET is allowed without an extension origin). You should see `{"ok":true,"chunks":0,...}`.
Load content with the crawler (`v2/crawler`), pointing it at your URL and ADMIN_TOKEN.

To change a model, limit or threshold, edit the `[vars]` section of `wrangler.toml` and run `npx wrangler deploy` again.
To watch for errors (it only ever logs the route, status code and timing, never questions or pages): `npx wrangler tail`.

## Run the tests (no Cloudflare needed)

```bash
npm test
```

## API

Exactly as in `v2/docs/API.md`: `POST /api/chat`, `GET /api/health`, `POST /admin/ingest`, `GET /admin/stats`, `DELETE /admin/source/:source`.
Admin routes need `Authorization: Bearer <ADMIN_TOKEN>` and never send CORS headers. `/api/*` only answers browsers whose origin is `chrome-extension://...`.

## Design notes (what and why)

**Why this chat model (D6).** Checked 2026-11-25 against the live Workers AI catalog and pricing pages.
`@cf/google/gemma-4-26b-a4b-it`: 256k context, not marked deprecated, not on the list of models that need a paid plan, and cheap
(9,091 neurons per million input tokens, 27,273 per million output). A typical question (about 3,000 input and 500 output tokens) costs roughly 41 neurons,
so the 10,000-neuron free daily budget covers about 240 simple questions per day, but see "Free AI budget" below: page questions cost more and a fallback call doubles the cost, which is why `GLOBAL_DAILY_CAP` defaults to 120.
Rejected: the Llama 3.1 8B and Qwen3-30B models (both flagged deprecated as of 11/20/2026), Llama 3.3 70B (about 6x the cost per answer), and the GLM-5/Kimi/DeepSeek models (paid plan only).
Fallback if the main model errors: `@cf/zai-org/glm-4.7-flash` (free-eligible, 131k context). Both ids are in `wrangler.toml`; if Cloudflare retires one, change it there.
The response parser accepts the `response`, OpenAI-style `choices[0].message.content`, and Responses-style shapes because the docs did not state which one this model returns.

**Retrieval (D8).** Question is embedded (`bge-base-en-v1.5`, with the recommended search prefix), Vectorize returns the top 8, scores below `MIN_SCORE` are dropped, the best 5 are used.
`MIN_SCORE` (default 0.5) is a starting guess, not a measured value. See "Calibrating MIN_SCORE" below.
Exact section numbers in the question (like `4.2.1.2`, or `2.1` when the word "section"/"GTA" is present) and "Section 4" style references are matched through a Vectorize metadata filter on the `secnum` property
(exact: `$in`; "Section 4": string range `>= "4."` and `< "4/"`). These hits skip the score threshold because the user named the section.
Vectorize metadata filtering only works on properties that have a metadata index created BEFORE the vectors are inserted (setup step 3). If the index is missing, filtered lookups fail quietly and normal vector search still works.

**Where chunk text lives.** In Vectorize metadata (limit 10 KiB per vector; our chunks are at most 1,800 characters, about 5.4 KB worst case; the Worker rejects any chunk whose metadata would exceed 9.5 KB).
D1 keeps only `id, source, content hash, runId` so unchanged chunks can be skipped without re-embedding and vanished chunks can be deleted.

**Ingest.** Per batch: unchanged chunks (same id and hash) are skipped, changed ones are embedded 25 at a time and upserted to Vectorize, then recorded in D1.
On the `final: true` batch the Worker deletes chunks of that source that were not seen in this `runId`. It refuses to do so if the run recorded zero chunks (protects against wiping everything by mistake).
Vectorize changes are asynchronous (a few seconds before queries see them).

**Daily limits (D16).** Stored in D1 (one tiny row per UTC day and key). Defaults: 40 per install, 120 per network (IP hash; higher because a whole troop can share one network), 120 for the whole service (`GLOBAL_DAILY_CAP`). When the global cap is hit the answer is HTTP 429 `rate_limited` with a friendly message and a reset time.
Limits are checked before any AI call; refused requests cost reads only. Chosen over Workers KV (only 1,000 writes/day on free) and the Rate Limiting binding
(approximate, per-location, and counts per 10 or 60 seconds only, so it cannot do daily caps). Slight overshoot is possible under simultaneous requests.
If D1 itself is unreachable the Worker FAILS CLOSED (HTTP 503 `not_ready`): it is better to pause than to let unmetered traffic drain the shared free AI budget.

**Privacy (D13/D15).** Page context without `anonymized: true` is rejected with 400. Question, history, page and answer text are never logged or stored; logs hold only route, status and milliseconds.
Retrieved text and page text are placed in delimited blocks; the system prompt says they are untrusted data; delimiter look-alikes, full-width variants and chat-template tokens inside them are neutralized.
After the model answers, any `[n]` citation that does not match a supplied source is removed, and only cited sources are returned.
In policy mode, if the model's answer has zero valid citations it is discarded and replaced by the standard "couldn't find this" reply plus links to the closest retrieved sections. Page mode works without sources. Program-ideas answers always carry the label "Suggestion (not official)" (added if the model forgot).

## Free AI budget (tune `GLOBAL_DAILY_CAP`)

The free Workers AI allowance is 10,000 neurons per day. Review estimates with the default model (Gemma 4):
about **46 neurons per policy chat** (about 3,000 input tokens of retrieved text plus a short answer) and **100 or more per page chat**
(the page snapshot is capped at 15,000 characters of text + tables + facts, tables truncated first, facts always kept).
If the main model fails and the fallback model is called, that chat costs about double. Embedding the question is small by comparison.
At 120 chats/day, even all page chats with some fallbacks stay inside 10,000. If your traffic is mostly short policy questions you can raise the cap
(up to roughly 200); if you see the Cloudflare dashboard approaching the limit, lower it. Edit `GLOBAL_DAILY_CAP` in `wrangler.toml` and redeploy.

## Calibrating MIN_SCORE

`MIN_SCORE` (default `0.5`, cosine similarity from Vectorize) decides which retrieved sections are shown to the model. Too high and real answers are missed;
too low and weak matches get through (policy answers without a valid citation are then replaced by the "not found" reply, which is the safety net).
To calibrate: deploy, run the eval set in `v2/eval` against your Worker, and look at the `score` of the sources it cites for questions that should be answered
versus the scores of the top results for questions that should get "not found". Pick a value between the two groups, set `MIN_SCORE` in `wrangler.toml`, redeploy and rerun.

## Health and stats caching

`/api/health` and `/admin/stats` read a tiny `source_stats` table (per-source count and last update, maintained on every ingest and delete); they never scan the chunks table.
The JSON is also cached for 60 seconds with the Cloudflare Cache API and the cache is cleared after each ingest. The Cache API does nothing on `*.workers.dev` addresses
(it works on custom domains); that is fine, because the query is already cheap.

## Ingest limits

At most **50 chunks per `/admin/ingest` request** (HTTP 400 with a clear message above that; the crawler already sends 50 at a time) and a 1 MB request body
(rejected from the `Content-Length` header before reading, and streamed bodies are cut off at the limit). A chunk is re-embedded and re-upserted when its text hash,
its `url`, its `section` or its `docTitle` changed, so citation links never go stale.

## Free-tier limits we rely on (verified 2026-11-25)

| Limit | Value | Source |
|---|---|---|
| Workers AI free allowance | 10,000 neurons/day, resets 00:00 UTC | https://developers.cloudflare.com/workers-ai/platform/pricing/ |
| gemma-4-26b-a4b-it cost | 9,091 in / 27,273 out neurons per million tokens | https://developers.cloudflare.com/workers-ai/platform/pricing/ |
| bge-base-en-v1.5 cost / input | 6,058 neurons per million tokens; max 512 tokens per text | https://developers.cloudflare.com/workers-ai/models/bge-base-en-v1.5/ |
| Vectorize free plan | 30M queried dimensions/month (formula (queries + stored vectors) x dims), 5M stored dimensions (~6,500 chunks at 768) | https://developers.cloudflare.com/vectorize/platform/pricing/ |
| Vectorize limits | 768-1536 dims ok; metadata 10 KiB/vector; topK 50 with metadata; 10 metadata indexes; filter < 2048 bytes | https://developers.cloudflare.com/vectorize/platform/limits/ and https://developers.cloudflare.com/vectorize/reference/metadata-filtering/ |
| D1 free plan | 5M rows read/day, 100k rows written/day, 5 GB | https://developers.cloudflare.com/d1/platform/pricing/ |
| Workers free plan | 100,000 requests/day, 10 ms CPU per request, 50 subrequests per request | https://developers.cloudflare.com/workers/platform/limits/ |
| KV free (not used) | 1,000 writes/day | https://developers.cloudflare.com/kv/platform/limits/ |
| Durable Objects free (not used) | SQLite only, 100k rows written/day | https://developers.cloudflare.com/durable-objects/platform/pricing/ |
| Rate Limiting binding (not used) | period 10 or 60 s only, per-location, approximate | https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/ |

Rough capacity: the AI budget (about 100 to 240 questions/day depending on type) is the bottleneck.
Vectorize's formula is (queries + stored vectors) x 768 per month against 30M free, and 5M stored dimensions means at most about 6,500 chunks.
With 1,500 chunks that leaves about 37,000 searches per month (a question normally does 1 search, up to 4 when it names a section number). D1 is not a concern (about 3 small writes per question vs 100k/day).
Watch the usage graphs in the Cloudflare dashboard during the first week.
