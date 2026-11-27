// Post-processing of model output: citation sanitization, label enforcement, text extraction.
import { toSource } from "./retrieve.js";

export const NO_MATCH_REPLY =
  "I couldn't find this in the official Scouting America guides I have indexed, so I won't guess at policy. " +
  "Please check the current Guide to Safe Scouting and Guide to Advancement at https://www.scouting.org, " +
  "or ask your council service center or district executive.";

export const SUGGESTION_LABEL = "Suggestion (not official)";

/** Pull the text out of the various Workers AI response shapes. */
export function extractText(res) {
  if (res == null) return "";
  if (typeof res === "string") return res;
  if (typeof res.response === "string") return res.response;
  const c = res.choices?.[0];
  if (c) {
    const m = c.message?.content ?? c.text;
    if (typeof m === "string") return m;
    if (Array.isArray(m)) return m.map((p) => (typeof p === "string" ? p : p?.text ?? "")).join("");
  }
  if (Array.isArray(res.output)) { // Responses-API style
    return res.output.flatMap((o) => (o.content || []).map((p) => p?.text ?? "")).join("");
  }
  if (typeof res.result?.response === "string") return res.result.response;
  return "";
}

const CITE_RE = /\[(\s*\d+(?:\s*(?:,|;|-|–)\s*\d+)*\s*)\]/g;

/** Remove any [n] that does not refer to a provided source; return cleaned text and the set of valid ids used. */
export function sanitizeCitations(text, validIds) {
  const valid = new Set(validIds);
  const used = new Set();
  const cleaned = text.replace(CITE_RE, (_m, inner) => {
    const nums = [];
    for (const part of inner.split(/[,;]/)) {
      const r = part.split(/[-–]/).map((x) => parseInt(x, 10));
      if (r.length === 2 && r[1] >= r[0] && r[1] - r[0] <= 10) for (let i = r[0]; i <= r[1]; i++) nums.push(i);
      else nums.push(...r);
    }
    const ok = [...new Set(nums.filter((n) => valid.has(n)))];
    ok.forEach((n) => used.add(n));
    return ok.length ? ok.map((n) => `[${n}]`).join("") : "";
  });
  return { text: cleaned.replace(/[ \t]+([.,;:!?])/g, "$1").replace(/[ \t]{2,}/g, " ").trim(), used };
}

/** NO_MATCH reply plus links to the retrieved sections ("closest sections"). */
export function noMatchWithClosest(chunks) {
  if (!chunks.length) return NO_MATCH_REPLY;
  const seen = new Set();
  const links = [];
  for (const c of chunks) {
    const label = [c.title, c.section].filter(Boolean).join(" - ") || c.url;
    const line = c.url ? `- [${label.replace(/[\[\]]/g, "")}](${c.url})` : `- ${label}`;
    if (!seen.has(line)) { seen.add(line); links.push(line); }
  }
  return `${NO_MATCH_REPLY}\n\nClosest sections I found (they may not answer your question):\n${links.join("\n")}`;
}

export function finalizeAnswer({ raw, mode, chunks }) {
  let text = String(raw || "")
    .replace(/<think>[\s\S]*?<\/think>/gi, "")
    .replace(/<\/?think>/gi, "")
    .trim();
  const { text: cleaned, used } = sanitizeCitations(text, chunks.map((c) => c.id));
  text = cleaned.trim();
  // Policy answers must be grounded: with zero valid citations, show no model text at all.
  if (mode === "policy" && used.size === 0) {
    // The closest sections are already linked inside the reply; returning them as sources too listed them twice.
    return { reply: noMatchWithClosest(chunks), sources: [], ungrounded: true };
  }
  if (mode === "program_ideas" && !text.toLowerCase().includes(SUGGESTION_LABEL.toLowerCase())) {
    text = `**${SUGGESTION_LABEL}**\n\n${text}`;
  }
  const sources = chunks.filter((c) => used.has(c.id)).map(toSource);
  return { reply: text, sources };
}
