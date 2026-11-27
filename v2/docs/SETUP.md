# ScouterBot v2 — Setup guide (Windows, no coding needed)

Everything here is free. You do these steps once. Total time: about 30–45 minutes.

## What you need
- A free Cloudflare account (https://dash.cloudflare.com/sign-up). No credit card needed for the free plan.
- Node.js 22 or newer (https://nodejs.org — choose "LTS"). To check: open PowerShell, type `node -v`.
- Google Chrome.

Open PowerShell and go to the project folder:
```
cd "$HOME\OneDrive\Documents\ScouterBot\ScouterBot\v2"
```

## Part 1 — Put the backend online (the "Worker")
```
cd worker
npm install
npx wrangler login
```
A browser window opens; approve the login.

Create the search index and the small database:
```
npx wrangler vectorize create scouterbot-v2 --dimensions=768 --metric=cosine
npx wrangler vectorize create-metadata-index scouterbot-v2 --property-name=secnum --type=string
npx wrangler d1 create scouterbot
```
The last command prints a `database_id`. Open `worker/wrangler.toml`, find `REPLACE_WITH_D1_DATABASE_ID` and paste it in.

**IMPORTANT:** create the `secnum` metadata index BEFORE you load any documents (the command above). If you forget, exact section lookups like "4.2.1.2" quietly stop working.

Then:
```
npx wrangler d1 execute scouterbot --remote --file=schema.sql
npx wrangler secret put ADMIN_TOKEN
npx wrangler secret put IP_SALT
```
For each `secret put`, type or paste a long random string when asked (make one at https://www.random.org/passwords/ — 32+ characters). Save the ADMIN_TOKEN somewhere safe; you need it for Part 2.

Deploy:
```
npx wrangler deploy
```
It prints your address, like `https://scouterbot.YOURNAME.workers.dev`. Write it down.

### Check the model names (2 minutes, avoids a confusing error)
In `wrangler.toml`, `CHAT_MODEL` and `CHAT_MODEL_FALLBACK` are Workers AI model ids picked from Cloudflare's catalog on 2026‑11‑25. Open https://developers.cloudflare.com/workers-ai/models/ , search for "gemma-4" and "glm-4.7-flash", open each model's page and compare the id shown there (it starts with `@cf/`) with `wrangler.toml`. If either differs, fix it and run `npx wrangler deploy` again.

### Lock it to your extension (after Part 3)
Once the extension is installed, `chrome://extensions` shows its **ID** (32 letters). Put it in `worker/wrangler.toml` as `ALLOWED_EXTENSION_IDS = "theidhere"` under `[vars]` and run `npx wrangler deploy` again. This stops other websites from using up your free allowance. (If you later publish the extension, add its new ID to the list, comma-separated.)

Test it: open `https://scouterbot.YOURNAME.workers.dev/api/health` in your browser. You should see `"ok": true` (with 0 chunks until Part 2).

## Part 2 — Load the official guides (the "crawler")
```
cd ..\crawler
npm install
node crawl.mjs --dry-run
```
Read the sample output: the chunks should look like clean text from the Guide to Safe Scouting and Guide to Advancement, with section names and links. Nothing is sent during a dry run. If you see menus, "Skip to main content", or bot-check messages, stop and tell Claude — the parser needs adjusting.

If it looks good:
```
$env:ADMIN_TOKEN = "paste-your-admin-token-here"
node crawl.mjs --worker https://scouterbot.YOURNAME.workers.dev
```
Re-open the `/api/health` address; it should now show chunk counts for `gss` and `gta`.

Keeping it current: run the same command monthly (the crawler README explains how to schedule it with Windows Task Scheduler). It only updates what changed and removes what disappeared.

## Part 3 — Install the Chrome extension
1. In Chrome go to `chrome://extensions`.
2. Turn on **Developer mode** (top right).
3. Click **Load unpacked** and pick the folder `...\ScouterBot\v2\extension`.
4. Click the ScouterBot icon in the toolbar. The side panel opens.
5. Paste your Worker address when asked and allow the permission Chrome requests for that address.

## Part 4 — Check it answers correctly
```
cd ..\eval
node run.mjs --base https://scouterbot.YOURNAME.workers.dev --extension-id YOUR_EXTENSION_ID --limit 10
```
The test questions use up the free daily allowance (40 chats per install, 120 per network, 120 overall per day), so run a small batch at a time. See `eval/README.md`. To compare against Scoutly on scouting.org: `node run.mjs --scoutly-notes`.

## Privacy, in one paragraph
Names are replaced with aliases ("Scout A") inside your browser before anything is sent. You see exactly what will be sent in a preview and can cancel. Counts are calculated in your browser. The backend does not store or log your questions or page content. The name-replacing step is a safety net, not a guarantee: always read the preview before sending. If you type a name into a question, ScouterBot warns you and offers to replace it with an alias.

## If something goes wrong
- `/api/health` shows an error: re-run `npx wrangler deploy` and read the message.
- Chat says "not_ready": the Worker could not reach its database; re-run the `d1 execute` command in Part 1.
- Chat says the model is unavailable: check the model ids (see above).
- The crawler says it was blocked (403/429): stop; do not try again repeatedly. Tell Claude.
