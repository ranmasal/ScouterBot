import { test } from "node:test";
import assert from "node:assert/strict";
import { endsByAnnouncing, handleAgent3, AGENT3_SYSTEM, TOOLS3, ungroundedScouts, wrongRankClaims, typedScoutRows, withoutTypedTables, withResultPlaced, typedIsCopy, NARROWABLE3 } from "../src/agent-v3.js";

const memStore = () => { const m = new Map(); return {
  getUsage: async (day, keys) => Object.fromEntries(keys.map((k) => [k, m.get(k) || 0])),
  bumpUsage: async (day, keys) => Object.fromEntries(keys.map((k) => { m.set(k, (m.get(k) || 0) + 1); return [k, m.get(k)]; })),
  searchFts: async () => [],
}; };
// Scripted model: each call returns the next response (no AI).
const deps = (script) => { const seen = []; return { seen, store: memStore(), ipSalt: "s", now: () => new Date("2026-12-07T12:00:00Z"),
  cfg: { chatModel: "m", dailyCap: 50, ipDailyCap: 50, globalDailyCap: 0, embedDims: 2, embedModel: "e", topK: 5, minScore: 0, expandSections: 0 },
  vectors: { query: async () => ({ matches: [] }) },
  ai: { run: async (model, input) => { if (model === "e") return { data: [[0, 1]] }; seen.push(input); return script.shift(); } } }; };
const call = (name, args = {}, id = `c_${name}`) => ({ choices: [{ message: { content: "", tool_calls: [{ id, type: "function", function: { name, arguments: JSON.stringify(args) } }] } }] });
const say = (text) => ({ choices: [{ message: { content: text } }] });
const body = (messages) => ({ installId: "install-12345", messages });
const Q = { role: "user", content: "Who hasn't earned their Totin' Chip?" };
const asked = { role: "assistant", content: "", tool_calls: [{ id: "c1", type: "function", function: { name: "advancement_status", arguments: JSON.stringify({ item: "Totin' Chip", status: "not earned" }) } }] };
const result = { role: "tool", tool_call_id: "c1", name: "advancement_status", content: "RESULT 1: Totin' Chip (not earned) (2 row(s))\nscout\tcurrent_rank\titem\tstatus\tlast_activity\nS2\t\tTotin' Chip\tnot started\t\nS6\tSecond Class\tTotin' Chip\tcompleted, awaiting approval\t2026-05-01\nTo show the leader this table, put [[result 1]] in your reply." };

test("v3: instructions give purpose, information, guardrails; no answer templates; the records hold every Scout", () => {
  for (const w of ["PURPOSE", "WHERE INFORMATION IS", "GUARDRAILS", "HOW TO WORK"]) assert.ok(AGENT3_SYSTEM.includes(w));
  assert.match(AGENT3_SYSTEM, /EVERY Scout/);
  assert.match(AGENT3_SYSTEM, /Eagle is different[^\n]*go through the council/, "the leader's rule, whatever is looked up (live 2026-12-23)");
  assert.match(AGENT3_SYSTEM, /Never ask the leader for something the records hold/);
  assert.ok(!/Totin|Court of Honor:|example answer/i.test(AGENT3_SYSTEM.replace(/court_of_honor: what to buy/, "")));
  const names = TOOLS3.map((t) => t.function.name);
  for (const n of ["troop_roster", "advancement_status", "requirement_status", "rank_progress", "court_of_honor", "counts", "query_unit_data", "search_official_guides"]) assert.ok(names.includes(n), n);
});

test("v3: unit tools go back to the extension; the reply places the result table", async () => {
  const d = deps([call("advancement_status", { item: "Totin' Chip", status: "not earned" }, "c1")]);
  const r1 = await handleAgent3(d, body([Q]), "ip");
  assert.equal(r1.body.toolCalls[0].name, "advancement_status");
  const d2 = deps([say("I read this as Scouts who have not earned it yet (not started, or waiting for approval).\n[[result 1]]")]);
  const r2 = await handleAgent3(d2, body([Q, asked, result]), "ip");
  assert.equal(r2.status, 200);
  assert.match(r2.body.reply, /\[\[result 1\]\]/);
});

test("v3: a long answer written without any lookup is sent back once to look first (texting, 2026-12-08)", async () => {
  const general = "Generally speaking, yes, you can text a Scout privately, but follow your unit's rules. ".repeat(5);
  const d = deps([say(general), call("search_official_guides", { query: "texting a Scout" }), say("The guides found nothing on texting; I could not check it.")]);
  const r = await handleAgent3(d, body([{ role: "user", content: "Can I text a Scout privately?" }]), "ip");
  assert.ok(d.seen[1].messages.some((m) => m.role === "user" && /written without looking anything up/.test(m.content)));
  assert.equal(r.status, 200);
  const short = deps([say("You're welcome!")]);
  const ok = await handleAgent3(short, body([{ role: "user", content: "Thanks!" }]), "ip");
  assert.equal(ok.body.reply, "You're welcome!", "a short reply that needs no lookup is not sent back");
  assert.equal(short.seen.length, 1);
});

test("v3: a policy answer that ignores the look-first check gets a search run by the Worker with the leader's question (core run 2026-12-11)", async () => {
  const general = "I can't look up policy on this; from general knowledge you should follow Youth Protection rules. ".repeat(4);
  const d = deps([say(general), say(general), say("Private one-on-one texting is not allowed [1].")]);
  const r = await handleAgent3(d, body([{ role: "user", content: "Can I text a Scout privately?" }]), "ip");
  const msgs = d.seen.at(-1).messages;
  const auto = msgs.find((m) => m.role === "assistant" && m.tool_calls && m.tool_calls[0].function.name === "search_official_guides");
  assert.ok(auto, "the Worker ran the search itself");
  assert.equal(JSON.parse(auto.tool_calls[0].function.arguments).query, "Can I text a Scout privately?");
  assert.ok(msgs.some((m) => m.role === "tool" && m.tool_call_id === auto.tool_calls[0].id));
  assert.ok(msgs.some((m) => /searched the official guides with the leader's question/.test(m.content)));
  assert.equal(d.seen.length, 3);
  assert.equal(r.status, 200);
});

test("v3: the first guide search also uses the leader's own words, and their passages come first (texting, 12-11 to 12-18)", async () => {
  const row = (id, title, section) => ({ id, source: "s", doc_title: title, section, url: "https://www.scouting.org/x", text: `${title} ${section}` });
  const d = deps([call("search_official_guides", { query: "private text message Scout communication" }, "a"), call("search_official_guides", { query: "email copy parent" }, "b"), say("No: another adult or a parent must be included [1].")]);
  const asked = [];
  d.store.searchFts = async (kq) => { asked.push(kq); return /privately/.test(kq) ? [row("yp", "Guide to Safe Scouting", "Adult Supervision"), row("both", "Shared", "x")] : /message/.test(kq) ? [row("mb", "Merit Badge Requirements", "Communication"), row("both", "Shared", "x")] : [row("other", "Other", "y")]; };
  const r = await handleAgent3(d, body([{ role: "user", content: "Can I text a Scout privately?" }]), "ip");
  const tools = d.seen.at(-1).messages.filter((m) => m.role === "tool");
  assert.deepEqual([...tools[0].content.matchAll(/^Document: (.*)$/gm)].map((m) => m[1]), ["Guide to Safe Scouting", "Merit Badge Requirements", "Shared"], "leader's first, each passage once");
  assert.deepEqual([...tools[1].content.matchAll(/^Document: (.*)$/gm)].map((m) => m[1]), ["Other"], "a second search is the model's alone");
  assert.equal(asked.length, 3);
  assert.match(tools[1].content, /SOURCE 4 BEGIN/, "numbering goes on after the first search");
  assert.equal(r.status, 200);
  const same = deps([call("search_official_guides", { query: "can i text a scout privately" }), say("No [1].")]);
  let n = 0; same.store.searchFts = async () => { n++; return []; };
  await handleAgent3(same, body([{ role: "user", content: "Can I text a Scout privately?" }]), "ip");
  assert.equal(n, 1, "the same words are searched once");
});

test("v3: asking the leader before looking anything up is sent back (the live failure of 2026-12-07)", async () => {
  const d = deps([say("Could you tell me which Scouts are in the troop?"), call("troop_roster")]);
  const r = await handleAgent3(d, body([Q]), "ip");
  assert.equal(r.body.toolCalls[0].name, "troop_roster");
  assert.ok(d.seen[1].messages.some((m) => m.role === "user" && /before looking anything up/.test(m.content)));
});

test("v3: Scout facts must be placed from a result, not retyped; codes not in any result are sent back", async () => {
  const d = deps([say("S2 has not earned it."), say("Here they are: [[result 1]]")]); // not every Scout of the result, so code cannot place it
  const r = await handleAgent3(d, body([Q, asked, result]), "ip");
  assert.match(d.seen[1].messages.at(-1).content, /with \[\[result n\]\]/);
  assert.match(d.seen[1].messages.at(-1).content, /call the tool again with the settings that keep only the answer \(advancement_status: status, scouts, exclude_current_rank, /, 'a result holding more than the answer is re-run narrower, not placed whole');
  assert.match(r.body.reply, /\[\[result 1\]\]/);
  assert.deepEqual(ungroundedScouts("S2, S6 and S9 need it. [[result 1]]", [Q, asked, result]), ["S9"]);
  const d2 = deps([say("S9 needs it. [[result 1]]"), say("[[result 1]]")]);
  await handleAgent3(d2, body([Q, asked, result]), "ip");
  assert.match(d2.seen[1].messages.at(-1).content, /not in any result for this question: S9/);
});

test("v3: a table of Scouts typed by the model is sent back once; the records say what they lack (held-out run, 2026-12-08)", async () => {
  assert.match(AGENT3_SYSTEM, /do not hold/);
  assert.match(AGENT3_SYSTEM, /service hours/);
  assert.deepEqual(typedScoutRows("How I read it.\n[[result 1]]\n| scout | status |\n|---|---|\n| S2 | not started |"), ["| S2 | not started |"]);
  assert.deepEqual(typedScoutRows("[[result 1]]\n| item | count |\n| Swimming | 3 |"), []);
  const d = deps([say("[[result 1]]\n\n| scout | status |\n|---|---|\n| S2 | not started |"), say("[[result 1]]")]);
  const r = await handleAgent3(d, body([Q, asked, result]), "ip");
  assert.match(d.seen[1].messages.at(-1).content, /table you typed yourself/);
  assert.match(d.seen[1].messages.at(-1).content, /settings that keep only the answer \(advancement_status: status, scouts, exclude_current_rank, /, 'names the real settings (12-18 to 12-23 it sent the text "${its}")');
  assert.ok(!d.seen[1].messages.at(-1).content.includes("${"), "no unfilled placeholder reaches the model");
  assert.equal(r.body.reply, "[[result 1]]");
});

test("v3: a reply that names exactly the Scouts of one result gets it placed by code, without another round (12-23)", async () => {
  const typed = "Here they are:\n\n| scout | status |\n|---|---|\n| S2 | not started |\n| S6 | not started |\n\nBoth still need it.";
  assert.equal(withResultPlaced(typed, [Q, asked, result]), "Here they are:\n\n[[result 1]]\n\nBoth still need it.");
  assert.equal(withResultPlaced("**S2** and S6 still need it.", [Q, asked, result]), "**S2** and S6 still need it.\n\n[[result 1]]");
  // Not certain: fewer Scouts, another Scout, fewer rows than the result, a cut result, two tools, or already placed.
  assert.equal(withResultPlaced("S2 still needs it.", [Q, asked, result]), null);
  assert.equal(withResultPlaced("S2, S6 and S9 need it.", [Q, asked, result]), null);
  const items = { ...result, content: "RESULT 1: Two badges (3 row(s))\nscout\titem\nS2\tCamping\nS2\tCooking\nS6\tCamping" };
  assert.equal(withResultPlaced(typed, [Q, asked, items]), null);
  assert.equal(withResultPlaced("S2 and S6.", [Q, asked, { ...result, content: `${result.content}\n(5 more row(s) are in the leader's table; they are not shown to you.)` }]), null);
  assert.equal(withResultPlaced("S2 and S6.", [Q, asked, result, { ...result, name: "counts", content: "RESULT 2: Counts (2 row(s))\nscout\tearned\nS2\t3\nS6\t4" }]), null);
  assert.equal(withResultPlaced("S2 and S6. [[result 1]]", [Q, asked, result]), null);
  assert.equal(withResultPlaced("Nobody needs it.", [Q, asked, result]), null);
  // The last of several runs of the same tool.
  assert.match(withResultPlaced("S2 and S6.", [Q, asked, result, { ...result, content: result.content.replace("RESULT 1", "RESULT 2") }]), /\[\[result 2\]\]$/);
  const d = deps([say(typed)]);
  const r = await handleAgent3(d, body([Q, asked, result]), "ip");
  assert.equal(d.seen.length, 1, "one call, nothing sent back");
  assert.match(r.body.reply, /\[\[result 1\]\]/);
  assert.doesNotMatch(r.body.reply, /\| S2 \|/);
});

test("v3: a typed copy beside its own placed result is dropped, not sent back; a different typed table still is (12-24)", async () => {
  const copy = "Two Scouts still need it:\n\n[[result 1]]\n\n| Scout | Status |\n|---|---|\n| S2 | Not started |\n| S6 | Not started |\n\nBoth can start now.";
  const d = deps([say(copy)]);
  const r = await handleAgent3(d, body([Q, asked, result]), "ip");
  assert.equal(d.seen.length, 1, "nothing sent back");
  assert.match(r.body.reply, /\[\[result 1\]\]/);
  assert.doesNotMatch(r.body.reply, /\| S2 \|/);
  assert.match(r.body.reply, /Both can start now/);
  assert.deepEqual(r.body.drafts, []);
  const fewer = "[[result 1]]\n\n| Scout | Status |\n|---|---|\n| S2 | Not started |";
  const d2 = deps([say(fewer), say("[[result 1]]")]);
  const r2 = await handleAgent3(d2, body([Q, asked, result]), "ip");
  assert.match(d2.seen[1].messages.at(-1).content, /table you typed yourself/);
  assert.deepEqual(r2.body.drafts, [{ check: "typed", reply: fewer }], "the draft sent back comes with the answer, for the eval");
  assert.ok(!JSON.stringify(r2.body.added).includes("| S2 | Not started |\""), "and is not part of the conversation");
});

test("v3: a typed table with some Scouts of a result becomes just those rows, if the extension can draw them (comm8, 12-24)", async () => {
  const some = "These need it:\n\n| Scout | Status |\n|---|---|\n| S2 | not started |\n\nS6 is awaiting approval.";
  assert.equal(withResultPlaced(some, [Q, asked, result], true), "These need it:\n\n[[result 1: S2]]\n\nS6 is awaiting approval.");
  assert.equal(withResultPlaced(some, [Q, asked, result]), null, "an extension that was not reloaded would show the marker itself");
  assert.equal(withResultPlaced("Only S2 needs it.", [Q, asked, result], true), null, "words alone choose no rows");
  // Totin' Chip, live 2026-12-24: "12 Scouts have not earned it", 10 typed, the marker misspelled; two Scouts were cut.
  assert.equal(withResultPlaced(`2 Scouts have not earned it.\n\n${some}`, [Q, asked, result], true), null, "the words mean the whole result");
  const odd = deps([say("Here they are: [ [result 1] ]")]);
  assert.match((await handleAgent3(odd, body([Q, asked, result]), "ip")).body.reply, /^Here they are: \[\[result 1\]\]$/);
  const items = { ...result, content: "RESULT 1: Two badges (3 row(s))\nscout\titem\nS2\tCamping\nS2\tCooking\nS6\tCamping" };
  assert.equal(withResultPlaced(some, [Q, asked, items], true), null, "more than one row per Scout: which one is not certain");
  const d = deps([say(some)]);
  const r = await handleAgent3(d, { ...body([Q, asked, result]), pickRows: true }, "ip");
  assert.equal(d.seen.length, 1);
  assert.match(r.body.reply, /\[\[result 1: S2\]\]/);
  // Some rows typed beside the whole result: the rows it typed, unless the words give the whole result's count (drafts of 12-24).
  assert.equal(withResultPlaced(`${some}\n\n[[result 1]]`, [Q, asked, result], true), "These need it:\n\nS6 is awaiting approval.\n\n[[result 1: S2]]");
  assert.equal(withResultPlaced(`2 Scouts have not earned it.\n\n${some}\n\n[[result 1]]`, [Q, asked, result], true), "2 Scouts have not earned it.\n\nThese need it:\n\nS6 is awaiting approval.\n\n[[result 1]]");
  assert.equal(withResultPlaced(`${some}\n\n[[result 1]]`, [Q, asked, items], true), null);
  // What code cannot settle is sent back, and the form is explained.
  const both = deps([say(`[[result 1]]\n\n${some}`), say("[[result 1: S2]]\n\n| Scout | Status |\n|---|---|\n| S2 | not started |")]);
  const r2 = await handleAgent3(both, { ...body([Q, asked, items]), pickRows: true }, "ip");
  assert.match(both.seen[1].messages.at(-1).content, /only some Scouts of a result, name them: \[\[result n: S3, S6\]\]/);
  assert.equal(both.seen.length, 2, "a typed copy of the picked rows is dropped");
  assert.doesNotMatch(r2.body.reply, /\| S2 \|/);
  const stray = deps([say("[[result 1: S2, S9]]"), say("[[result 1: S2]]")]);
  await handleAgent3(stray, { ...body([Q, asked, result]), pickRows: true }, "ip");
  assert.match(stray.seen[1].messages.at(-1).content, /not in any result for this question: S9/);
});

test("v3: a result number that does not exist is sent back", async () => {
  const d = deps([say("[[result 4]]"), say("[[result 1]]")]);
  await handleAgent3(d, body([Q, asked, result]), "ip");
  assert.match(d.seen[1].messages.at(-1).content, /there is no result 4/);
});

test("v3: a Star Scout called a Life Scout is caught (the rank he works on is not his rank)", () => {
  const roster = { role: "tool", tool_call_id: "c2", name: "rank_progress", content: "RESULT 2: Progress (2 row(s))\nscout\tcurrent_rank\tworking_on\nS1\tStar\tLife\nS13\tLife\tEagle" };
  assert.deepEqual(wrongRankClaims("[[result 2]]\nS1 is a Life Scout, so not included.", [Q, roster]), ["S1 is Star, not Life"]);
  assert.deepEqual(wrongRankClaims("Life Scouts working on Eagle (S13) are left out.", [Q, roster]), []);
  assert.deepEqual(wrongRankClaims("S13 is a Life Scout.", [Q, roster]), []);
});

test("v3: a repeat with its settings reordered is still a repeat; a last answer that only announces a lookup is asked once more (H11, 2026-12-08)", async () => {
  const reordered = { status: "not earned", item: "Totin' Chip" };
  const d = deps([call("advancement_status", reordered, "c2"), call("advancement_status", reordered, "c3"), say("I'll check which Scouts have not earned it."), say("[[result 1]]")]);
  const r = await handleAgent3(d, body([Q, asked, result]), "ip");
  const last = d.seen.at(-1).messages;
  assert.equal(last.filter((m) => m.role === "tool" && /You already ran exactly this/.test(m.content)).length, 2);
  assert.equal(d.seen[2].tools, undefined, "two repeats end the lookups");
  assert.ok(last.some((m) => /no more lookups are possible\. Answer the question now/.test(m.content)));
  assert.equal(r.body.reply, "[[result 1]]");
});

test("v3: a tool that cannot be narrowed is never re-run to narrow it; a repeat is told which result it already has (core re-run, 2026-12-10)", async () => {
  const coh = { role: "user", content: "What do we need to buy for the next Court of Honor?" };
  const cohCall = { role: "assistant", content: "", tool_calls: [{ id: "k1", type: "function", function: { name: "court_of_honor", arguments: JSON.stringify({ kind: "regular" }) } }] };
  const cohResult = { role: "tool", tool_call_id: "k1", name: "court_of_honor", content: "RESULT 1: To buy for the next regular Court of Honor (2 row(s))\ncategory\titem\thow_many\tfor_scouts\nmerit_badge\tChess\t2\tS2, S6\naward\tScuba Award\t1\tS6\nTo show the leader this table, put [[result 1]] in your reply." };
  assert.ok(!NARROWABLE3.has("court_of_honor"));
  for (const n of ["advancement_status", "requirement_status", "rank_progress", "counts", "troop_roster", "query_unit_data"]) assert.ok(NARROWABLE3.has(n), n);
  const d = deps([say("Buy Chess for S2 and S6."), call("court_of_honor", { kind: "regular" }, "k2"), say("[[result 1]]")]);
  const r = await handleAgent3(d, body([coh, cohCall, cohResult]), "ip");
  const place = d.seen.at(-1).messages.find((m) => m.role === "user" && /ScouterBot check: show the leader the rows/.test(m.content)).content;
  assert.match(place, /with \[\[result n\]\]/);
  assert.ok(!/call the tool again/.test(place), "court_of_honor has no settings to narrow it");
  assert.match(place, /cannot be narrowed/);
  const repeat = d.seen.at(-1).messages.find((m) => m.role === "tool" && m.tool_call_id === "k2").content;
  assert.match(repeat, /it is RESULT 1 above/);
  assert.match(repeat, /\[\[result 1\]\]/);
  assert.equal(r.body.reply, "[[result 1]]");
  // A narrowable tool still gets the advice to re-run narrower (the Totin' Chip case above).
  const d2 = deps([say("S2 has not earned it."), say("[[result 1]]")]);
  await handleAgent3(d2, body([Q, asked, result]), "ip");
  assert.match(d2.seen[1].messages.at(-1).content, /call the tool again/);
});

test("v3: the last-chance check names the results that can be placed", async () => {
  const args = { status: "not earned", item: "Totin' Chip" };
  const d = deps([call("advancement_status", args, "c2"), call("advancement_status", args, "c3"), say("I'll check which Scouts have not earned it."), say("[[result 1]]")]);
  await handleAgent3(d, body([Q, asked, result]), "ip");
  const last = d.seen.at(-1).messages;
  assert.ok(last.some((m) => /\[\[result n\]\] \(available: 1\)/.test(m.content)));
  assert.ok(last.some((m) => m.role === "tool" && /it is RESULT 1 above/.test(m.content)));
});

test("v3: an answer that stays an announcement shows the result of the model's own lookup, labelled (core run, 2026-12-12)", async () => {
  const args = { status: "not earned", item: "Totin' Chip" };
  const d = deps([call("advancement_status", args, "c2"), call("advancement_status", args, "c3"), say("I'm looking for Scouts who have not earned it."), say("I'll check which Scouts have not earned it.")]);
  const r = await handleAgent3(d, body([Q, asked, result]), "ip");
  assert.equal(r.status, 200);
  assert.match(r.body.reply, /the answer was not finished, so here is the result of the lookup it made, unchanged/);
  assert.match(r.body.reply, /\[\[result 1\]\]$/);
  assert.ok(d.seen.at(-1).messages.some((m) => /no more lookups are possible/.test(m.content)), "the model was asked once first ('I'm looking' counts as an announcement)");
  // A real answer after the check is kept as the model wrote it.
  const ok = deps([call("advancement_status", args, "c2"), call("advancement_status", args, "c3"), say("I'll check."), say("Not earned yet: [[result 1]]")]);
  assert.equal((await handleAgent3(ok, body([Q, asked, result]), "ip")).body.reply, "Not earned yet: [[result 1]]");
});

test("v3: an independent check reviews a placed answer by explicit criteria; a 'fix' goes back once, an 'ok' or a failed check passes (2026-12-14)", async () => {
  const on = (script) => { const d = deps(script); d.cfg.answerReview = true; return d; };
  // "fix": the problem goes back to the model once; its next answer is returned without a second check.
  const d = on([say("Not earned: [[result 1]]"), say('{"verdict": "fix", "problem": "S6 is awaiting approval, which the question counts as earned."}'), say("Not started: [[result 1]]")]);
  const r = await handleAgent3(d, body([Q, asked, result]), "ip");
  const review = d.seen[1];
  assert.equal(review.tools, undefined, "the check has no tools");
  assert.equal(review.messages.length, 2, "a fresh conversation: no history of how the answer was made");
  assert.match(review.messages[0].content, /You did not write it/);
  assert.match(review.messages[1].content, /QUESTION:\nWho hasn't earned their Totin' Chip\?/);
  assert.match(review.messages[1].content, /RESULT 1: Totin' Chip \(not earned\)/);
  assert.match(review.messages[1].content, /Nothing the question asks for is missing/);
  assert.ok(d.seen[2].messages.some((m) => /independent check of your answer found a problem: S6 is awaiting approval/.test(m.content)));
  assert.equal(r.body.reply, "Not started: [[result 1]]");
  assert.equal(d.seen.length, 3, "checked once, not again");
  // ok -> returned as written.
  const ok = on([say("Not earned: [[result 1]]"), say('{"verdict": "ok"}')]);
  assert.equal((await handleAgent3(ok, body([Q, asked, result]), "ip")).body.reply, "Not earned: [[result 1]]");
  // A check that fails never blocks the answer.
  const broken = on([say("Not earned: [[result 1]]"), undefined]);
  assert.equal((await handleAgent3(broken, body([Q, asked, result]), "ip")).body.reply, "Not earned: [[result 1]]");
  // Off (the default in tests): no extra call.
  const off = deps([say("Not earned: [[result 1]]")]);
  await handleAgent3(off, body([Q, asked, result]), "ip");
  assert.equal(off.seen.length, 1);
});

test("v3: the independent check sends an answer back once per question, also across round trips to the browser; a new question is checked again (2026-12-17)", async () => {
  const on = (script) => { const d = deps(script); d.cfg.answerReview = true; return d; };
  const fix = '{"verdict": "fix", "problem": "S6 is awaiting approval."}';
  // Request 1: answer, sent back, the model asks the browser for a narrower lookup.
  const d1 = on([say("Not earned: [[result 1]]"), say(fix), call("advancement_status", { item: "Totin' Chip", status: "not started" }, "c9")]);
  const r1 = await handleAgent3(d1, body([Q, asked, result]), "ip");
  assert.equal(r1.body.toolCalls.length, 1);
  // Request 2: the same question, with what request 1 added. A second "fix" is in the script and must not be asked for.
  const narrower = { role: "tool", tool_call_id: "c9", name: "advancement_status", content: "RESULT 2: Totin' Chip (not started) (1 row(s))\nscout\tcurrent_rank\titem\tstatus\tlast_activity\nS2\t\tTotin' Chip\tnot started\t" };
  const convo = [Q, asked, result, ...r1.body.added, narrower];
  const d2 = on([say("Not started: [[result 2]]"), say(fix), say("wrong")]);
  const r2 = await handleAgent3(d2, body(convo), "ip");
  assert.equal(r2.body.reply, "Not started: [[result 2]]");
  assert.equal(d2.seen.length, 1, "no second check for the same question");
  // The next question in the same chat gets its own check.
  const next = [...convo, { role: "assistant", content: r2.body.reply }, { role: "user", content: "And who has it?" }, { ...asked, tool_calls: [{ ...asked.tool_calls[0], id: "c10" }] }, { ...result, tool_call_id: "c10", content: result.content.replace("RESULT 1", "RESULT 3") }];
  const d3 = on([say("Here: [[result 3]]"), say('{"verdict": "ok"}')]);
  assert.equal((await handleAgent3(d3, body(next), "ip")).body.reply, "Here: [[result 3]]");
  assert.equal(d3.seen.length, 2, "a new question is checked");
});

test("v3: a lookup repeated word for word twice ends the loop with a final, tool-free call", async () => {
  const args = { item: "Totin' Chip", status: "not earned" };
  const d = deps([call("advancement_status", args, "c1"), call("advancement_status", args, "c1"), say("[[result 1]]")]);
  const r = await handleAgent3(d, body([Q, asked, result]), "ip");
  assert.equal(r.status, 200);
  assert.equal(d.seen[2].tools, undefined);
});

test("v3: a reply that only announces a lookup is never the leader's answer, at any step (held-out H14, 2026-12-17)", async () => {
  const nonAnswer = "I need to look up the unit's records to answer this. Let me check what's available.";
  for (const t of [nonAnswer, "I can see the Eagle requirements. Let me check more specifically for any Eagle boards that might be completed:", "I'm looking for merit badges to approve."]) assert.ok(endsByAnnouncing(t), t);
  for (const t of ["No Scouts are ready.", "Let me know if you want me to check the other ranks.", "Shall I look up the rest?", "I checked the guides and found no rule on this."]) assert.ok(!endsByAnnouncing(t), t);
  // Lookups still possible: sent back, and it does the lookup.
  const d = deps([say(nonAnswer), call("advancement_status", { item: "Totin' Chip", status: "not earned" }, "c7")]);
  const r = await handleAgent3(d, body([Q]), "ip");
  assert.equal(r.body.toolCalls.length, 1);
  assert.ok(r.body.added.some((m) => /said what you would look up but did not look it up/.test(m.content)));
  // It keeps announcing with nothing in hand: an honest "could not answer", not the announcement.
  const stuck = deps([say(nonAnswer), say(nonAnswer)]);
  const s = await handleAgent3(stuck, body([Q]), "ip");
  assert.match(s.body.reply, /^I could not answer this\./);
  assert.doesNotMatch(s.body.reply, /Let me check/);
});

test("a table the model typed with Scout rows is removed when the reply places a drawn one; other tables and text stay (leader, 2026-12-22)", () => {
  const reply = "The Scout holding First Class is:\n\n| Scout | Rank | Patrol |\n|-------|------|--------|\n| S4 | First Class | Fox |\n\n[[result 1]]\n\n| Measure | Meaning |\n|---|---|\n| nights | camping nights |\n\nDone.";
  const out = withoutTypedTables(reply);
  assert.doesNotMatch(out, /\| S4 \|/);
  assert.match(out, /\[\[result 1\]\]/);
  assert.match(out, /\| nights \| camping nights \|/, "a table with no Scout rows is kept");
  assert.match(out, /^The Scout holding First Class is:\n\n\[\[result 1\]\]/);
  assert.match(out, /Done\.$/);
  assert.equal(withoutTypedTables("No tables here."), "No tables here.");
});
