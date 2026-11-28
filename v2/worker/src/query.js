// D8: query parsing (decimal section ids, "Section 4" style) and D9/D10: cheap rule-based mode classification.

const ID_RE = /(?<![\d.])(\d{1,2}(?:\.\d{1,2}){1,5})(?!\d|\.\d)/g;
const CUE_RE = /(?:\bsections?\b|\bsec\.|§|\bparagraph\b|\bguide to advancement\b|\bgta\b|\btopic\b)/i;
const SEC_NUM_RE = /(?:\bsections?\b|\bsec\.?|§)\s*(\d{1,2})(?!\.?\d)/gi;

/**
 * Returns {sectionIds, prefixes}.
 * - sectionIds: exact decimal ids, e.g. ["4.2.1.2"]. A 2-3 component number (e.g. "4.2") only counts when the
 *   message also has a cue word ("section", "§", "GTA"...) so ordinary numbers like "3.5 hours" don't trigger.
 * - prefixes: strings like "4." matching every section beneath that number ("Section 4" or "Section 4.2").
 */
export function parseQuery(message) {
  const text = String(message ?? "").normalize("NFKC");
  const cue = CUE_RE.test(text);
  const ids = [];
  for (const m of text.matchAll(ID_RE)) {
    const parts = m[1].split(".").length;
    if (parts >= 4 || cue) if (!ids.includes(m[1])) ids.push(m[1]);
  }
  const prefixes = [];
  const addPrefix = (p) => { if (!prefixes.includes(p)) prefixes.push(p); };
  for (const m of text.matchAll(SEC_NUM_RE)) addPrefix(`${m[1]}.`);
  for (const id of ids) if (id.split(".").length < 4) addPrefix(`${id}.`);
  return { sectionIds: ids.slice(0, 3), prefixes: prefixes.slice(0, 2) };
}

/** Vectorize string range filter that selects every secnum starting with `prefix` (which ends in "."). */
export function prefixFilter(prefix) {
  const upper = prefix.slice(0, -1) + String.fromCharCode(prefix.charCodeAt(prefix.length - 1) + 1); // "." -> "/"
  return { secnum: { $gte: prefix, $lt: upper } };
}

const PAGE_REF = /\b(this page|this screen|this list|this report|the page|on screen|on my screen|on this|(?:my|our|the) (?:scouts?|roster|den|troop|patrol|crew|ship|pack)\b|which scouts|how many scouts|who (?:is|are|has|hasn)|currently showing|shown here|displayed)\b/i;
// "games?" alone is too broad ("who won the Chiefs game?" is out of scope, not a request for ideas).
const IDEAS = /\b(ideas?|games?\s+(?:for|to|we|that|i|our)|(?:a|an|some|fun|good|new|easy|quick|outdoor|indoor|patrol|troop|den)\s+games?|play\s+(?:a\s+)?games?|activit(?:y|ies)|icebreakers?|skits?|songs?|lesson plans?|meeting plans?|program plans?|fun way|creative|brainstorm|how (?:can|do|should) (?:i|we) (?:teach|run|plan|make)|teach(?:ing)? (?:the|a|this)|suggest(?:ions)?)\b/i;
const POLICY_STRONG = /\b(policy|required|requirement|allowed|permitted|prohibited|must|rule|guide to safe scouting|guide to advancement|ratio|two-deep|youth protection|ypt|safe scouting|insurance|approval)\b/i;

/** requested: "auto"|"policy"|"program_ideas"|"page". Returns the resolved mode without any AI call. */
export function classifyMode({ message, hasPage, requested }) {
  if (requested && requested !== "auto") return requested;
  const m = String(message ?? "");
  if (hasPage && PAGE_REF.test(m)) return "page";
  // Permission questions ("Can we play capture the flag at night?") are policy even when they mention a game.
  const asksPermission = /\b(is it (?:ok|okay|allowed|safe|legal)|are we allowed|policy)\b/i.test(m) || /^\s*(?:can|may|could|are)\s+(?:we|i|our|they|scouts?|the troop|my troop|youth)\b/i.test(m);
  if ((IDEAS.test(m) || /\b(?:what|which)\s+games?\b/i.test(m)) && !asksPermission) return "program_ideas";
  if (hasPage && !POLICY_STRONG.test(m) && !parseQuery(m).sectionIds.length) return "page";
  return "policy";
}

// Hybrid retrieval: words that carry meaning ("text", "privately", "vaping", "ATV"), as an FTS5 OR query.
const STOP = new Set(`a about above after again all also am an and any are as at be because been before being below between both but by can
could did do does doing down during each few for from further had has have having he her here hers him his how i if in into is it its
just me more most my no nor not now of off on once only or other our out over own same she should so some such than that the their them
then there these they this those through to too under until up very was we were what when where which while who whom why will with would
you your yours scout scouts scouting troop unit leader leaders guide please tell know need needs okay ok allowed allow permitted rule rules use using around get got go going`.split(/\s+/));

/** "Can I text a Scout privately about a campout?" -> '"text" OR "privately" OR "campout"' (null if nothing useful). */
export function keywordQuery(message) {
  const words = [...new Set((String(message ?? "").toLowerCase().match(/[a-z][a-z'-]{2,}/g) || [])
    .map((w) => w.replace(/'s$/, "").replace(/[^a-z-]/g, ""))
    .filter((w) => w.length >= 3 && !STOP.has(w)))].slice(0, 8);
  return words.length ? words.map((w) => `"${w}"`).join(" OR ") : null;
}
