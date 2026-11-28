// POST /api/feedback: a leader marks an answer right (up) or wrong (down). Stores ONLY counts per day, verdict, mode and
// the titles of the sections the answer cited (public guide text), so the owner can find weak passages. Never the
// question, the answer, or anything about the leader. Capped per install per day so it cannot be used to fill D1.
import { utcDay, validInstallId } from "./ratelimit.js";

export const FEEDBACK_DAILY_CAP = 50;
const MODES = new Set(["policy", "program_ideas", "page", "troop"]);

export function validateFeedback(b) {
  if (!b || typeof b !== "object" || Array.isArray(b)) return { error: "body must be a JSON object" };
  if (!validInstallId(b.installId)) return { error: "installId is required" };
  // "unsupported" = a troop question ScouterBot understood but cannot answer yet; its "section" is the name-masked need.
  if (!["up", "down", "unsupported"].includes(b.verdict)) return { error: "verdict must be up, down or unsupported" };
  const mode = MODES.has(b.mode) ? b.mode : "policy";
  const sections = Array.isArray(b.sections) ? b.sections.filter((s) => typeof s === "string").map((s) => s.slice(0, 200)).slice(0, 5) : [];
  return { value: { installId: b.installId, verdict: b.verdict, mode, sections: sections.length ? [...new Set(sections)] : [""] } };
}

export async function handleFeedback(deps, raw) {
  const v = validateFeedback(raw);
  if (v.error) return { status: 400, body: { error: { code: "bad_request", message: v.error } } };
  const { installId, verdict, mode, sections } = v.value;
  const day = utcDay(deps.now());
  const key = `f:${installId}`;
  const used = (await deps.store.getUsage(day, [key]))[key] || 0;
  if (used >= FEEDBACK_DAILY_CAP) return { status: 200, body: { ok: true, recorded: false } };
  await deps.store.bumpUsage(day, [key]);
  await deps.db.batch(sections.map((s) => deps.db.prepare(
    "INSERT INTO feedback (day, verdict, mode, section, n) VALUES (?,?,?,?,1) ON CONFLICT(day, verdict, mode, section) DO UPDATE SET n=n+1",
  ).bind(day, verdict, mode, s)));
  return { status: 200, body: { ok: true, recorded: true } };
}

/** Admin view: last 7 days, most-flagged sections first. */
export async function feedbackSummary(db, now) {
  const since = utcDay(new Date(now.getTime() - 6 * 86400000));
  const r = await db.prepare("SELECT verdict, mode, section, SUM(n) AS n FROM feedback WHERE day >= ? GROUP BY verdict, mode, section ORDER BY n DESC LIMIT 40").bind(since).all();
  const rows = r.results || [];
  const total = (v) => rows.filter((x) => x.verdict === v).reduce((a, x) => a + x.n, 0);
  return { since, up: total("up"), down: total("down"), mostFlaggedWrong: rows.filter((x) => x.verdict === "down").slice(0, 15),
    cannotDoYet: rows.filter((x) => x.verdict === "unsupported").slice(0, 15).map((x) => ({ need: x.section, n: x.n })) };
}
