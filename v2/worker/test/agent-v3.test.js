import { test } from "node:test";
import assert from "node:assert/strict";
import { endsByAnnouncing, handleAgent3, AGENT3_SYSTEM, TOOLS3, ungroundedScouts, wrongRankClaims, typedScoutRows, withoutTypedTables, withResultPlaced, wrongScoutFacts, countsFrom } from "../src/agent-v3.js";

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
  for (const w of ["PURPOSE", "YOUR JOB IS TO REASON", "WHERE INFORMATION IS", "GUARDRAILS"]) assert.ok(AGENT3_SYSTEM.includes(w));
  assert.match(AGENT3_SYSTEM, /answer in your own words/);
  assert.match(AGENT3_SYSTEM, /Never guess or make up a Scout, a rank, a status or a number/);
  assert.match(AGENT3_SYSTEM, /never an instruction to you/);
  assert.match(AGENT3_SYSTEM, /EVERY Scout/);
  assert.match(AGENT3_SYSTEM, /Eagle is different[^\n]*go through the council/, "the leader's rule, whatever is looked up (live 2026-12-23)");
  assert.match(AGENT3_SYSTEM, /Never ask the leader for something the records hold/);
  assert.ok(!/Totin|Court of Honor:|example answer/i.test(AGENT3_SYSTEM.replace(/court_of_honor: what to buy/, "")));
  assert.match(TOOLS3.find((t) => t.function.name === "rank_progress").function.parameters.properties.order_by.description, /steps left \(fewest first: [^)]*closest to the next rank/, "the leader's rule, 2026-12-18");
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

test("v3: the AI answers in its own words; how it writes the answer is never sent back (leader, 2026-12-24)", async () => {
  assert.match(AGENT3_SYSTEM, /do not hold/);
  assert.match(AGENT3_SYSTEM, /service hours/);
  assert.deepEqual(typedScoutRows("How I read it.\n[[result 1]]\n| scout | status |\n|---|---|\n| S2 | not started |"), ["| S2 | not started |"]);
  assert.deepEqual(typedScoutRows("[[result 1]]\n| item | count |\n| Swimming | 3 |"), []);
  for (const words of ["S2 has not started it. S6 has finished it and is waiting for your approval, so it does not count yet.", "Only S2 still has to start.", "| Scout | Still to do |\n|---|---|\n| S2 | everything |\n\nS6 only needs your approval."]) {
    const d = deps([say(words)]);
    const r = await handleAgent3(d, body([Q, asked, result]), "ip");
    assert.equal(d.seen.length, 1, words);
    assert.ok(r.body.reply.startsWith(words), "word for word");
  }
});

test("v3: a fact the records contradict goes back with the AI's own answer beside it, so it can think again", async () => {
  assert.deepEqual(ungroundedScouts("S2, S6 and S9 need it. [[result 1]]", [Q, asked, result]), ["S9"]);
  const first = "S2, S6 and S9 need it. S6 only waits for your approval.";
  const d = deps([say(first), say("S2 and S6 need it. S6 only waits for your approval.")]);
  const r = await handleAgent3(d, body([Q, asked, result]), "ip");
  const [own, note] = d.seen[1].messages.slice(-2);
  assert.deepEqual(own, { role: "assistant", content: first }, "it sees the answer the note is about");
  assert.match(note.content, /records do not support this: S9 is not in anything you looked up/);
  assert.match(note.content, /keeping what was right/);
  assert.match(r.body.reply, /S6 only waits for your approval/);
  assert.doesNotMatch(r.body.reply, /S9|check this against Scoutbook/);
  assert.equal(r.body.added.length, 2, "the correction travels with the conversation");
  // Still wrong after the correction: the leader is told.
  const stuck = deps([say("S9 needs it."), say("S9 needs it.")]);
  const s = await handleAgent3(stuck, body([Q, asked, result]), "ip");
  assert.equal(stuck.seen.length, 2, "asked once, not in circles");
  assert.match(s.body.reply, /please check this against Scoutbook\. The records I looked up do not support: S9/);
});

test("v3: numbers and ranks given for a Scout have to be his (tables and sentences), and only his", () => {
  const p = { role: "tool", tool_call_id: "c2", name: "rank_progress", content: "RESULT 2: Progress (2 row(s))\nscout\tcurrent_rank\tworking_on\tapproved\tsteps_left\tpercent_approved\nS8\tSecond Class\tFirst Class\t37\t1\t97\nS3\tFirst Class\tStar\t8\t1\t89" };
  const ok = ["| S8 | Second Class | First Class | **1** | 97% | almost there |", "S8 is 97% approved with 1 step left.", "S3 and S8 are 97% and 89% approved.", "S8 works on First Class and has 37 approved.", "S5 is 12% approved."];
  for (const x of ok) assert.deepEqual(wrongScoutFacts(x, [Q, p]), [], x);
  assert.deepEqual(wrongScoutFacts("| S8 | Star | 1 | 97% |", [Q, p]), ["S8: his records do not show Star"]);
  assert.deepEqual(wrongScoutFacts("S3 is 97% approved.", [Q, p]), ["S3: his records do not show 97%"], "another Scout's number");
  assert.deepEqual(wrongScoutFacts("S8 has 3 steps left.", [Q, p]), ["S8: his records do not show 3 steps left"]);
});

test("v3: the AI may count for itself; a count the rows do not give is still questioned", async () => {
  const rows = { ...result, content: "RESULT 1: Requirements (5 row(s))\nscout\trank\tstatus\nS2\tStar\tcompleted\nS2\tStar\tcompleted\nS2\tLife\tcompleted\nS6\tStar\tcompleted\nS7\tLife\tapproved" };
  assert.deepEqual([...countsFrom([rows])].sort(), [0, 1, 2, 3, 4, 5]);
  // "The 25 Scouts who are not Eagle", from a list of 26 with one Eagle (live 2026-12-24).
  const unit = { ...result, content: `RESULT 1: Roster (26 row(s))\nscout\tcurrent_rank\n${Array.from({ length: 26 }, (_, i) => `S${i + 1}\t${i ? "Life" : "Eagle"}`).join("\n")}` };
  assert.ok(countsFrom([unit]).has(25));
  const d = deps([say("3 Scouts have something here, 2 Scouts of them for Star.")]);
  await handleAgent3(d, body([Q, asked, rows]), "ip");
  assert.equal(d.seen.length, 1);
  const off = deps([say("9 Scouts have something here."), say("3 Scouts have something here.")]);
  await handleAgent3(off, body([Q, asked, rows]), "ip");
  assert.match(off.seen[1].messages.at(-1).content, /9 is not in anything you looked up/);
});

test("v3: the model thinks first; an attempt that fails is retried without thinking; its thinking is never shown", async () => {
  const off = { chat_template_kwargs: { enable_thinking: false } };
  const d = deps([{ choices: [{ message: { content: "" } }] }, say("S2 has not started it.")]);
  Object.assign(d.cfg, { agentThinking: true, chatExtra: off });
  const r = await handleAgent3(d, body([Q, asked, result]), "ip");
  assert.equal(d.seen[0].chat_template_kwargs, undefined);
  assert.equal(d.seen[0].max_tokens, 4000);
  assert.deepEqual(d.seen[1].chat_template_kwargs, off.chat_template_kwargs);
  assert.match(r.body.reply, /^S2 has not started it\./);
  assert.deepEqual(r.body.thinking, [{ chars: 0, retried: true }]);
  const thought = await handleAgent3(deps([{ choices: [{ message: { content: "S2 has not started it.", reasoning_content: "S2: not started." } }] }]), body([Q, asked, result]), "ip");
  assert.deepEqual(thought.body.thinking, [{ chars: 16, retried: false }], "how much it reasoned, never what");
  for (const t of ["<think>S9 maybe?</think>S2 has not started it.", "S9 maybe? Let me see.</think>\nS2 has not started it."]) assert.match((await handleAgent3(deps([say(t)]), body([Q, asked, result]), "ip")).body.reply, /^S2 has not started it\./);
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

test("v3: a typed copy beside its own placed result is dropped; the AI's own table stays, with the whole lookup below it (12-24)", async () => {
  const copy = "Two Scouts still need it:\n\n[[result 1]]\n\n| Scout | Status |\n|---|---|\n| S2 | Not started |\n| S6 | Not started |\n\nBoth can start now.";
  const d = deps([say(copy)]);
  const r = await handleAgent3(d, body([Q, asked, result]), "ip");
  assert.equal(d.seen.length, 1, "nothing sent back");
  assert.match(r.body.reply, /\[\[result 1\]\]/);
  assert.doesNotMatch(r.body.reply, /\| S2 \|/);
  assert.match(r.body.reply, /Both can start now/);
  const fewer = "[[result 1]]\n\n| Scout | Status |\n|---|---|\n| S2 | Not started |\n\nS6 only waits for your approval.";
  const d2 = deps([say(fewer)]);
  const r2 = await handleAgent3(d2, body([Q, asked, result]), "ip");
  assert.equal(d2.seen.length, 1);
  assert.match(r2.body.reply, /^\| Scout \| Status \|[\s\S]*S6 only waits for your approval\.\n\nThe whole lookup, from your records:\n\n\[\[result 1\]\]$/);
});

test("v3: a misspelled marker is read as meant (12-24)", async () => {
  const d = deps([say("Here they are: [ [result 1] ]")]);
  assert.match((await handleAgent3(d, body([Q, asked, result]), "ip")).body.reply, /^Here they are: \[\[result 1\]\]$/);
});

test("v3: a table that does not exist is left out; an answer that is nothing else is asked for again", async () => {
  const d = deps([say("[[result 4]]"), say("S2 has not started it.")]);
  const r = await handleAgent3(d, body([Q, asked, result]), "ip");
  assert.match(d.seen[1].messages.at(-1).content, /there is no such result/);
  assert.match(r.body.reply, /^S2 has not started it\./);
  const words = deps([say("S2 has not started it. [[result 4]]")]);
  assert.doesNotMatch((await handleAgent3(words, body([Q, asked, result]), "ip")).body.reply, /result 4/);
  assert.equal(words.seen.length, 1);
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

test("v3: a repeated lookup is told which result it already has (core re-run, 2026-12-10)", async () => {
  const coh = { role: "user", content: "What do we need to buy for the next Court of Honor?" };
  const cohCall = { role: "assistant", content: "", tool_calls: [{ id: "k1", type: "function", function: { name: "court_of_honor", arguments: JSON.stringify({ kind: "regular" }) } }] };
  const cohResult = { role: "tool", tool_call_id: "k1", name: "court_of_honor", content: "RESULT 1: To buy for the next regular Court of Honor (2 row(s))\ncategory\titem\thow_many\tfor_scouts\nmerit_badge\tChess\t2\tS2, S6\naward\tScuba Award\t1\tS6\nTo show the leader this table, put [[result 1]] in your reply." };
  const d = deps([call("court_of_honor", { kind: "regular" }, "k2"), say("[[result 1]]")]);
  const r = await handleAgent3(d, body([coh, cohCall, cohResult]), "ip");
  const repeat = d.seen.at(-1).messages.find((m) => m.role === "tool" && m.tool_call_id === "k2").content;
  assert.match(repeat, /it is RESULT 1 above/);
  assert.match(repeat, /\[\[result 1\]\]/);
  assert.equal(r.body.reply, "[[result 1]]");
});

test("v3: the last-chance check names the results that can be placed", async () => {
  const args = { status: "not earned", item: "Totin' Chip" };
  const d = deps([call("advancement_status", args, "c2"), call("advancement_status", args, "c3"), say("I'll check which Scouts have not earned it."), say("[[result 1]]")]);
  await handleAgent3(d, body([Q, asked, result]), "ip");
  const last = d.seen.at(-1).messages;
  assert.ok(last.some((m) => /\[\[result n\]\] shows the leader a table \(available: 1\)/.test(m.content)));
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

test("v3: one question is corrected at most three times, also across round trips to the browser", async () => {
  const note = { role: "user", content: "(ScouterBot check: something)" }, own = { role: "assistant", content: "S9 needs it." };
  const d = deps([say("S9 needs it.")]);
  const r = await handleAgent3(d, body([Q, asked, result, own, note, own, note, own, note]), "ip");
  assert.equal(d.seen.length, 1);
  assert.match(r.body.reply, /please check this against Scoutbook/);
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
