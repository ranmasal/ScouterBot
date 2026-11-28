// D16: daily caps per installId, per IP-hash and (optionally) globally, checked BEFORE any AI call.
//
// Backing store: D1 (free: 100k rows written/day, 5M read/day). One tiny row per (day, key).
// A request costs 1 read query + (if allowed) 2-3 row writes. Blocked requests cost reads only, so a flood of
// rejected calls cannot burn the D1 write quota. Concurrent requests can overshoot a cap by a few (read-then-write,
// not a transaction); that is acceptable for a courtesy/free-tier guard.
// Failure policy (decided deliberately): FAIL CLOSED. If D1 is unreachable or over quota the caller returns 503
// `not_ready` rather than serving unmetered AI calls, because the point of the limiter is to protect the shared
// free AI budget.

export const NEURON_KEY = "gn"; // neurons spent today (whole service)
export const utcDay = (d) => d.toISOString().slice(0, 10);

export function secondsToReset(now) {
  const next = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1);
  return Math.max(1, Math.ceil((next - now.getTime()) / 1000));
}

export async function checkAndConsume({ store, now, installId, ipHash, cfg }) {
  const day = utcDay(now);
  const ki = `i:${installId}`;
  const kp = `p:${ipHash}`;
  const caps = { [ki]: cfg.dailyCap, [kp]: cfg.ipDailyCap };
  if (cfg.globalDailyCap > 0) caps.g = cfg.globalDailyCap;
  const keys = Object.keys(caps);
  const counts = await store.getUsage(day, cfg.neuronBudget > 0 ? [...keys, NEURON_KEY] : keys);
  // D33: the real shared limit is Workers AI neurons (10,000/day free), metered from the model's own token counts.
  if (cfg.neuronBudget > 0 && (counts[NEURON_KEY] || 0) >= cfg.neuronBudget) return { ok: false, scope: "global", retryAfterSeconds: secondsToReset(now) };
  for (const k of keys) {
    if ((counts[k] || 0) >= caps[k]) {
      return { ok: false, scope: k === "g" ? "global" : k === kp ? "network" : "install", retryAfterSeconds: secondsToReset(now) };
    }
  }
  const after = await store.bumpUsage(day, keys);
  const remaining = Math.max(0, Math.min(cfg.dailyCap - (after[ki] ?? 0), cfg.ipDailyCap - (after[kp] ?? 0)));
  return { ok: true, remaining };
}

export function validInstallId(s) {
  return typeof s === "string" && /^[A-Za-z0-9_-]{8,64}$/.test(s);
}
