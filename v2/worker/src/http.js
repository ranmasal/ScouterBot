// HTTP helpers: JSON responses, CORS (D17), constant-time admin auth.
export const jsonResponse = (status, body, headers = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...headers } });

export const errorBody = (code, message, extra = {}) => ({ error: { code, message, ...extra } });
export const errorStatus = { bad_request: 400, rate_limited: 429, upstream: 502, unauthorized: 401, not_ready: 503 };

// Chrome extension ids are 32 chars from a-p.
const EXT_ORIGIN_RE = /^chrome-extension:\/\/([a-p]{32})$/;

/** Parse the optional ALLOWED_EXTENSION_IDS var (comma/space separated) into an array of ids ([] = any well-formed id). */
export function parseAllowedIds(v) {
  return String(v ?? "").split(/[\s,]+/).map((x) => x.trim().toLowerCase()).filter(Boolean);
}

/** True when origin is a well-formed chrome-extension origin and (if an allow-list is set) its id is on it. */
export function isAllowedOrigin(origin, allowedIds = []) {
  if (typeof origin !== "string") return false;
  const m = EXT_ORIGIN_RE.exec(origin);
  if (!m) return false;
  return !allowedIds.length || allowedIds.includes(m[1]);
}

/** POST /api/* must come from an allowed extension origin and carry Content-Type: application/json (forces a CORS preflight). */
export function isJsonContentType(ct) {
  return typeof ct === "string" && /^application\/json\s*(;|$)/i.test(ct.trim());
}

/** D17: only chrome-extension:// origins, only on /api/*. Returns headers object (possibly empty). */
export function corsHeaders(origin, pathname, allowedIds = []) {
  if (!pathname.startsWith("/api/")) return {};
  if (!isAllowedOrigin(origin, allowedIds)) return {};
  return {
    "access-control-allow-origin": origin,
    "access-control-allow-methods": "GET, POST, OPTIONS",
    "access-control-allow-headers": "content-type",
    "access-control-max-age": "86400",
    vary: "Origin",
  };
}

const enc = new TextEncoder();
async function sha256(s) { return new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(s))); }

/** Constant-time comparison: compare fixed-length SHA-256 digests with no early exit. */
export async function tokenMatches(provided, expected) {
  if (!expected || typeof provided !== "string") return false;
  const [a, b] = await Promise.all([sha256(provided), sha256(expected)]);
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

export async function isAdmin(request, env) {
  const h = request.headers.get("authorization") || "";
  const m = /^Bearer (.+)$/.exec(h);
  return tokenMatches(m ? m[1] : "", env.ADMIN_TOKEN);
}

/**
 * Normalize a client IP for hashing. IPv4 stays as is; IPv6 collapses to its /64 prefix (first 4 groups),
 * because one household/network normally owns a whole /64 and can rotate addresses inside it freely.
 */
export function normalizeIp(ip) {
  let s = String(ip ?? "").trim().toLowerCase();
  if (!s.includes(":")) return s || "unknown";
  s = s.replace(/^\[|\]$/g, "").replace(/%.*$/, "");
  const mapped = /^(?:::ffff:|0:0:0:0:0:ffff:)(\d{1,3}(?:\.\d{1,3}){3})$/.exec(s);
  if (mapped) return mapped[1];
  let [head, tail] = s.split("::");
  const toGroups = (x) => (x ? x.split(":") : []);
  let groups;
  if (s.includes("::")) {
    const h = toGroups(head), t = toGroups(tail ?? "");
    groups = [...h, ...Array(Math.max(0, 8 - h.length - t.length)).fill("0"), ...t];
  } else groups = toGroups(s);
  if (groups.length < 4) return s;
  return groups.slice(0, 4).map((g) => g.replace(/^0+(?=.)/, "")).join(":") + "::/64";
}

export async function hashIp(ip, salt) {
  const d = await sha256(`${salt}|${normalizeIp(ip)}`);
  return [...d.slice(0, 16)].map((x) => x.toString(16).padStart(2, "0")).join("");
}

/** Read a JSON body with a hard byte limit: reject on Content-Length before reading, and cap streamed bytes. */
export async function readJson(request, maxBytes) {
  const cl = request.headers.get("content-length");
  if (cl !== null && /^\d+$/.test(cl.trim()) && Number(cl) > maxBytes) return { error: "request body too large" };
  let text;
  if (request.body && typeof request.body.getReader === "function") {
    const reader = request.body.getReader();
    const parts = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) { try { await reader.cancel(); } catch { /* ignore */ } return { error: "request body too large" }; }
      parts.push(value);
    }
    const all = new Uint8Array(total);
    let o = 0; for (const p of parts) { all.set(p, o); o += p.byteLength; }
    text = new TextDecoder().decode(all);
  } else {
    text = await request.text();
    if (new TextEncoder().encode(text).length > maxBytes) return { error: "request body too large" };
  }
  try { return { value: JSON.parse(text) }; } catch { return { error: "body is not valid JSON" }; }
}
