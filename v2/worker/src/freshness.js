// Hybrid freshness: answers come from the index (fast, cheap), and the scouting.org pages they cite are re-read in the
// BACKGROUND (after the reply is sent), at most once per page per CHECK_EVERY_MS. If the cited text is no longer on the
// live page, later answers that cite it carry a warning + link, and /admin/stats lists the page so it gets re-crawled.
// Fallback: if a page cannot be fetched, nothing changes (the index answer stands, no warning).
// Only URLs and dates are stored. Never user text.

export const CHECK_EVERY_MS = 24 * 60 * 60 * 1000;
const FETCH_TIMEOUT_MS = 8000;
const MAX_PAGE_BYTES = 3_000_000; // scouting.org pages are ~1.4-1.7 MB (mostly menus); the guide text is near the end
// Sources whose citations point at a scouting.org HTML page that contains the chunk text.
export const CHECKABLE_SOURCES = new Set(["gss", "mb"]);

export const pageUrl = (u) => { try { const x = new URL(u); x.hash = ""; return x.href; } catch { return null; } };

const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", rsquo: "'", lsquo: "'", rdquo: '"', ldquo: '"', ndash: "-", mdash: "-", hellip: "..." };
/** Lowercased, punctuation-light text for "is this sentence still on the page?" comparisons. */
export function normText(s) {
  return String(s ?? "")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&([a-z]+);/gi, (m, n) => ENTITIES[n.toLowerCase()] ?? " ")
    .replace(/[‘’‛]/g, "'").replace(/[“”]/g, '"').replace(/[–—]/g, "-")
    .toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

/** Visible text of an HTML page, normalised (scripts/styles dropped). */
export function pageText(html) {
  return normText(String(html).replace(/<(script|style|noscript)\b[\s\S]*?<\/\1>/gi, " ").replace(/<[^>]+>/g, " "));
}

/** Up to 3 distinctive sentences from a chunk body (the first line is our own breadcrumb header, not page text). */
export function probes(chunkText) {
  const body = String(chunkText ?? "").split("\n").slice(1).join(" ");
  // Drop list markers the crawler adds ("2(a) ", "5a. ", "  2(1) ") so the probe is pure page wording.
  const unmark = (s) => s.replace(/^(?:\d{1,2}\s+(?:[a-z]\s+|\d{1,2}\s+)?|\d{1,2}[a-z]\s+)/, "");
  const sentences = body.split(/(?<=[.!?:;])\s+/).map((x) => unmark(normText(x))).filter((s) => s.split(" ").length >= 8);
  if (!sentences.length) return [];
  const pick = [sentences[0], sentences[Math.floor(sentences.length / 2)], sentences[sentences.length - 1]];
  return [...new Set(pick)].map((s) => s.split(" ").slice(0, 14).join(" ")); // a 14-word window is plenty to identify it
}

/** First two words of the topic in our breadcrumb ("Guide › Aquatics Safety › ..." -> "aquatics safety"). */
export function topicMarker(chunkText) {
  const seg = String(chunkText ?? "").split("\n", 1)[0].split("›")[1] || "";
  return normText(seg).split(" ").slice(0, 2).join(" ");
}

/** "ok" when most probe sentences are still on the page, "changed" when they are not BUT the page is still about the
 *  same topic, "unreachable" when the page is not about the topic at all (error page, bot check, moved page). */
export function compare(text, chunkTexts) {
  const markers = [...new Set(chunkTexts.map(topicMarker).filter(Boolean))];
  if (markers.length && !markers.some((m) => text.includes(m))) return "unreachable";
  const all = chunkTexts.flatMap(probes);
  if (!all.length) return "ok";
  const found = all.filter((p) => text.includes(p)).length;
  return found / all.length >= 0.5 ? "ok" : "changed";
}

export async function getStatus(db, urls) {
  if (!db || !urls.length) return new Map();
  const qs = urls.map(() => "?").join(",");
  const r = await db.prepare(`SELECT url, checked_at, status FROM freshness WHERE url IN (${qs})`).bind(...urls).all();
  return new Map((r.results || []).map((x) => [x.url, x]));
}

async function setStatus(db, url, status, now) {
  await db.prepare("INSERT INTO freshness (url, checked_at, status) VALUES (?, ?, ?) ON CONFLICT(url) DO UPDATE SET checked_at=excluded.checked_at, status=excluded.status")
    .bind(url, now.toISOString(), status).run();
}

/** Re-read one page and record ok / changed / unreachable. Never throws. */
export async function checkPage({ db, fetchLive, now }, url, chunkTexts) {
  let status = "unreachable";
  // Mark first: if this background task is cut short (CPU limit), the page is not re-fetched on every request.
  try { await setStatus(db, url, "checking", now()); } catch { /* ignore */ }
  try {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), FETCH_TIMEOUT_MS);
    const res = await fetchLive(url, { headers: { "user-agent": "ScouterBot freshness check (volunteer tool)" }, signal: ctl.signal });
    clearTimeout(t);
    if (res.ok && /html/i.test(res.headers.get("content-type") || "")) {
      const html = (await res.text()).slice(0, MAX_PAGE_BYTES);
      const text = pageText(html);
      // A bot-check or error page has almost no text: treat as unreachable, not as "changed".
      if (text.length > 1000) status = compare(text, chunkTexts);
    }
  } catch { /* unreachable */ }
  try { await setStatus(db, url, status, now()); } catch { /* table missing: ignore */ }
  return status;
}

/**
 * Called after an answer is built. Returns warning lines for pages known to have changed, and schedules background
 * checks for cited pages not checked recently.
 * cited: chunks that were actually cited ({source, url, text}).
 */
export async function freshnessFor(deps, cited) {
  const { db, fetchLive, waitUntil, now } = deps;
  const byPage = new Map();
  for (const c of cited) {
    if (!CHECKABLE_SOURCES.has(c.source)) continue;
    const u = pageUrl(c.url);
    if (!u) continue;
    if (!byPage.has(u)) byPage.set(u, []);
    byPage.get(u).push(c.text);
  }
  if (!db || !byPage.size) return [];
  let known;
  try { known = await getStatus(db, [...byPage.keys()]); } catch { return []; }
  const warnings = [];
  const t = now().getTime();
  for (const [u, texts] of byPage) {
    const k = known.get(u);
    if (k && k.status === "changed") warnings.push(u);
    const stale = !k || t - Date.parse(k.checked_at) > CHECK_EVERY_MS;
    if (stale && fetchLive && waitUntil) waitUntil(checkPage(deps, u, texts));
  }
  return warnings;
}

export const warningText = (urls) =>
  `\n\n> **Heads up:** scouting.org has changed ${urls.length === 1 ? "this page" : "these pages"} since ScouterBot last read ${urls.length === 1 ? "it" : "them"}, so the answer above may be out of date. Check the current wording: ${urls.map((u, i) => `[live page${urls.length > 1 ? ` ${i + 1}` : ""}](${u})`).join(", ")}`;
