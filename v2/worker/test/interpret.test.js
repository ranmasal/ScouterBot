import test from "node:test";
import assert from "node:assert/strict";
import { setup } from "./helpers.js";
import { validatePlan, extractJson } from "../src/interpret.js";

const INSTALL = "11111111-2222-3333-4444-555555555555";
const ask = (t, message, opts) => t.call("/api/interpret", { method: "POST", body: { installId: INSTALL, message }, ...opts });

test("validatePlan: accepts each whitelisted op, rejects anything else", () => {
  assert.deepEqual(validatePlan({ route: "troop", op: "item_status", item: { kind: "rank_requirement", name: "Tenderfoot", requirement: "5a" }, focus: "not_completed" }),
    { route: "troop", op: "item_status", item: { kind: "rank_requirement", name: "Tenderfoot", requirement: "5a" }, focus: "not_completed" });
  assert.deepEqual(validatePlan({ route: "troop", op: "earned_list", scout: null, of: "merit_badge", from: "2026-06-01", to: "2026-08-31" }),
    { route: "troop", op: "earned_list", of: "merit_badge", scout: null, from: "2026-06-01", to: "2026-08-31" });
  assert.deepEqual(validatePlan({ route: "troop", op: "scout_progress", scout: "Person 1", rank: null }), { route: "troop", op: "scout_progress", scout: "Person 1", rank: null });
  assert.deepEqual(validatePlan({ route: "policy", extra: "ignored" }), { route: "policy" });
  assert.deepEqual(validatePlan({ route: "clarify", question: "Do you mean started or not earned?" }), { route: "clarify", question: "Do you mean started or not earned?" });
  for (const bad of [null, {}, { route: "hack" }, { route: "troop", op: "delete_all" }, { route: "troop", op: "item_status", item: { kind: "rank_requirement", name: "Tenderfoot" } },
    { route: "troop", op: "scout_progress", scout: "Alex Avery" }, { route: "troop", op: "totals", of: "merit_badge", from: "June", to: null },
    { route: "troop", op: "ranking", of: "merit_badge", order: "best", by: "item" }, { route: "clarify" }]) {
    assert.equal(validatePlan(bad), null, JSON.stringify(bad));
  }
});

test("extractJson: tolerates prose or fences around the object, rejects garbage", () => {
  assert.deepEqual(extractJson('Sure!\n```json\n{"route":"policy"}\n```'), { route: "policy" });
  assert.equal(extractJson("no json here"), null);
});

test("/api/interpret: returns the validated plan; malformed model output -> unknown; extension-only", async () => {
  const t = setup({ chatImpl: () => ({ response: '{"route":"troop","op":"ranking","of":"merit_badge","order":"most","by":"item","limit":5}' }) });
  const j = await (await ask(t, "What is our most popular merit badge?")).json();
  assert.deepEqual(j, { route: "troop", op: "ranking", of: "merit_badge", order: "most", by: "item", limit: 5, status: "completed" });
  const t2 = setup({ chatImpl: () => ({ response: '{"route":"troop","op":"run_sql","sql":"DROP"}' }) });
  assert.deepEqual(await (await ask(t2, "x")).json(), { route: "troop", op: "unsupported", need: "a troop records question ScouterBot could not map" });
  const t3 = setup({ chatImpl: () => ({ response: "not json at all" }) });
  assert.deepEqual(await (await ask(t3, "x")).json(), { route: "unknown", reason: "unparsed" });
  assert.equal((await ask(t, "x", { headers: { origin: "https://evil.example" } })).status, 403);
  assert.equal((await ask(t, "")).status, 400);
});

test("/api/interpret: has its own daily cap and never logs the question", async () => {
  const t = setup({ env: { DAILY_CAP: "1" }, chatImpl: () => ({ response: '{"route":"policy"}' }) });
  const logs = []; const orig = console.log; console.log = (s) => logs.push(String(s));
  try {
    for (let i = 0; i < 3; i++) assert.equal((await (await ask(t, "SECRETQUESTION about policy")).json()).route, "policy");
    assert.equal((await (await ask(t, "SECRETQUESTION")).json()).reason, "limit");
  } finally { console.log = orig; }
  assert.ok(!logs.some((l) => l.includes("SECRETQUESTION")));
});

test("/api/interpret: follow-up context is passed to the model; an echoed clarify question is replaced", async () => {
  let seen = "";
  const t = setup({ chatImpl: (model, input) => { seen = input.messages[1].content; return { response: '{"route":"clarify","question":"What is the least popular one?"}' }; } });
  const j = await (await t.call("/api/interpret", { method: "POST", body: { installId: INSTALL, message: "What is the least popular one?",
    previous: { question: "What is the most popular merit badge?", plan: { route: "troop", op: "ranking", of: "merit_badge", order: "most", by: "item", limit: 10 } } } })).json();
  assert.match(seen, /PREVIOUS Q: What is the most popular merit badge\?\nPREVIOUS PLAN: \{"route":"troop","op":"ranking"/);
  assert.equal(j.route, "clarify");
  assert.notEqual(j.question, "What is the least popular one?");
});

test("validatePlan: ranking/totals carry a status filter (default completed)", () => {
  assert.equal(validatePlan({ route: "troop", op: "ranking", of: "merit_badge", order: "most", by: "item", limit: 5, status: "awarded" }).status, "awarded");
  assert.equal(validatePlan({ route: "troop", op: "totals", of: "rank", from: null, to: null }).status, "completed");
  assert.equal(validatePlan({ route: "troop", op: "ranking", of: "merit_badge", order: "most", by: "item", status: "bogus" }).status, "completed");
});

test("validatePlan: in_progress_list and unsupported", () => {
  assert.deepEqual(validatePlan({ route: "troop", op: "in_progress_list", of: "award", scout: null, by: "scout" }), { route: "troop", op: "in_progress_list", of: "award", scout: null, by: "scout" });
  assert.deepEqual(validatePlan({ route: "troop", op: "unsupported", need: "camping nights per Scout" }), { route: "troop", op: "unsupported", need: "camping nights per Scout" });
  assert.equal(validatePlan({ route: "troop", op: "unsupported" }), null);
  assert.equal(validatePlan({ route: "troop", op: "in_progress_list", of: "hats" }), null);
});

test("/api/interpret: an invalid troop plan becomes 'unsupported', never unknown (so it can't fall through to policy)", async () => {
  const t = setup({ chatImpl: () => ({ response: '{"route":"troop","op":"earned_list","of":"everything","from":"this year"}' }) });
  const j = await (await t.call("/api/interpret", { method: "POST", body: { installId: INSTALL, message: "Which Scouts haven't earned anything this year?" } })).json();
  assert.equal(j.route, "troop"); assert.equal(j.op, "unsupported"); assert.ok(j.need);
});
