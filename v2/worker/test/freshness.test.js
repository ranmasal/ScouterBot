import test from "node:test";
import assert from "node:assert/strict";
import { setup, mkChunk, ingestChunks } from "./helpers.js";
import { normText, pageText, probes, compare, pageUrl } from "../src/freshness.js";

const BODY = "When thunder is heard, all outdoor activities must move indoors immediately. Wait at least thirty minutes after the last thunder before going back outside. Leaders should plan a safe shelter location before every outing begins.";
const chunk = mkChunk({ n: "1", url: "https://www.scouting.org/health-and-safety/gss/gss03/#lightning", text: `Guide to Safe Scouting › Lightning\n${BODY}` });
// Real guide pages carry the section heading; a bot-check or error page does not.
const page = (body, heading = "Lightning") => `<html><head><script>var x=1;</script></head><body><nav>${"menu item ".repeat(300)}</nav>${heading ? `<h2>${heading}</h2>` : ""}<p>${body}</p></body></html>`;
const html = (body, heading) => async () => new Response(page(body, heading), { status: 200, headers: { "content-type": "text/html; charset=utf-8" } });
const ask = (t) => t.call("/api/chat", { method: "POST", body: { installId: "11111111-2222-3333-4444-555555555555", message: "What do I do when thunder is heard during lightning?", mode: "policy" } });

test("text helpers: entities, tags, probes, comparison", () => {
  assert.equal(normText("Scout&#8217;s  &amp; leader’s—“rules”"), "scout s leader s rules");
  assert.ok(pageText("<p>Hello <b>World</b></p><script>bad()</script>").startsWith("hello world"));
  assert.equal(probes(`Header line\n${BODY}`).length, 3);
  assert.equal(compare(normText(`Lightning ${BODY}`), [`G › Lightning\n${BODY}`]), "ok");
  assert.equal(compare(normText("Lightning: completely different rules now apply to every outing in the program."), [`G › Lightning\n${BODY}`]), "changed");
  assert.equal(compare(normText("Checking your browser before accessing the site, please wait a moment."), [`G › Lightning\n${BODY}`]), "unreachable");
  assert.equal(pageUrl("https://x.org/a/#b"), "https://x.org/a/");
});

test("freshness: unchanged page -> no warning; status recorded once per day; never blocks the answer", async () => {
  let fetches = 0;
  const t = setup({ chatImpl: () => ({ response: "Move indoors [1]." }), fetchLive: async (...a) => { fetches++; return html(BODY)(...a); } });
  await ingestChunks(t, [chunk]);
  const j = await (await ask(t)).json();
  assert.ok(!/Heads up/.test(j.reply));
  await t.settle();
  assert.equal(fetches, 1);
  assert.equal(t.db.raw.prepare("SELECT status FROM freshness").get().status, "ok");
  await ask(t); await t.settle();
  assert.equal(fetches, 1, "checked at most once per day");
});

test("freshness: changed page -> later answers warn with a link; admin stats list it", async () => {
  const t = setup({ chatImpl: () => ({ response: "Move indoors [1]." }), fetchLive: html("Completely different lightning guidance replaced the earlier text on this page for every unit and outing.") });
  await ingestChunks(t, [chunk]);
  await ask(t); await t.settle();
  const j = await (await ask(t)).json();
  assert.match(j.reply, /Heads up:\*\* scouting\.org has changed this page/);
  assert.match(j.reply, /\[live page\]\(https:\/\/www\.scouting\.org\/health-and-safety\/gss\/gss03\/\)/);
  const s = await (await t.admin("/admin/stats")).json();
  assert.equal(s.changedPages[0].url, "https://www.scouting.org/health-and-safety/gss/gss03/");
});

test("freshness: unreachable or bot-check page never produces a warning (index answer stands)", async () => {
  for (const fetchLive of [async () => { throw new Error("network"); }, async () => new Response("blocked", { status: 403 }), html("Checking your browser before you can continue to the site.", null)]) {
    const t = setup({ chatImpl: () => ({ response: "Move indoors [1]." }), fetchLive });
    await ingestChunks(t, [chunk]);
    await ask(t); await t.settle();
    const j = await (await ask(t)).json();
    assert.ok(!/Heads up/.test(j.reply));
    assert.notEqual(t.db.raw.prepare("SELECT status FROM freshness").get().status, "changed");
  }
});

test("freshness: uncited chunks and non-scouting.org sources are not fetched", async () => {
  let fetches = 0;
  const t = setup({ chatImpl: () => ({ response: "I cannot find that." }), fetchLive: async () => { fetches++; return new Response(""); } });
  await ingestChunks(t, [chunk]);
  await ask(t); await t.settle();
  assert.equal(fetches, 0);
});

test("probes drop crawler list markers so they match the page wording", () => {
  const p = probes("Merit Badge Requirements › First Aid merit badge › Requirement 2\n2. Do the following:\n2(a) Obtain a copy of the Scout annual health and medical record and discuss it.\n  2(1) Assemble a personal first aid kit for hiking and backpacking trips with your patrol.");
  assert.ok(p.every((x) => !/^\d/.test(x)), JSON.stringify(p));
  assert.ok(p.some((x) => x.startsWith("obtain a copy of the scout annual health")));
});
