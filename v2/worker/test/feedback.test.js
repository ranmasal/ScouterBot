import test from "node:test";
import assert from "node:assert/strict";
import { setup } from "./helpers.js";

const INSTALL = "11111111-2222-3333-4444-555555555555";
const fb = (t, body, opts) => t.call("/api/feedback", { method: "POST", body: { installId: INSTALL, ...body }, ...opts });

test("feedback: stores only verdict/mode/section counts; shows in admin stats with today's usage", async () => {
  const t = setup();
  assert.equal((await fb(t, { verdict: "down", mode: "policy", sections: ["Aquatics Safety › Safe Swim Defense"], message: "secret question text" })).status, 200);
  await fb(t, { verdict: "down", mode: "policy", sections: ["Aquatics Safety › Safe Swim Defense"] });
  await fb(t, { verdict: "up", mode: "policy", sections: [] });
  const rows = t.db.raw.prepare("SELECT * FROM feedback").all();
  assert.ok(!JSON.stringify(rows).includes("secret question text"), "never stores question text");
  const s = await (await t.admin("/admin/stats")).json();
  assert.equal(s.feedback.down, 2); assert.equal(s.feedback.up, 1);
  assert.deepEqual(s.feedback.mostFlaggedWrong[0], { verdict: "down", mode: "policy", section: "Aquatics Safety › Safe Swim Defense", n: 2 });
  assert.equal(s.usageToday.chats, 0); assert.equal(typeof s.usageToday.globalDailyCap, "number");
});

test("feedback: bad bodies rejected; non-extension origins refused; capped per install per day", async () => {
  const t = setup();
  assert.equal((await fb(t, { verdict: "maybe" })).status, 400);
  assert.equal((await fb(t, { verdict: "up" }, { headers: { origin: "https://evil.example" } })).status, 403);
  let last;
  for (let i = 0; i < 52; i++) last = await (await fb(t, { verdict: "up", sections: ["X"] })).json();
  assert.equal(last.recorded, false);
  assert.equal(t.db.raw.prepare("SELECT n FROM feedback").get().n, 50);
});

test("feedback: 'unsupported' troop requests are counted and listed for the owner", async () => {
  const t = setup();
  for (let i = 0; i < 2; i++) await t.call("/api/feedback", { method: "POST", body: { installId: INSTALL, verdict: "unsupported", mode: "policy", sections: ["camping nights per Scout"] } });
  const s = await (await t.admin("/admin/stats")).json();
  assert.deepEqual(s.feedback.cannotDoYet, [{ need: "camping nights per Scout", n: 2 }]);
});
