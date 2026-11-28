import { parseAdvancementQuestion } from './advancement/query.js';

// No mode picker: every question is routed automatically.
//  1. questions about the open page ("this page", "on my screen", "this calendar page") -> page read + privacy preview
//     (checked first: when the leader points at what they are looking at, that is what they mean)
//  2. troop advancement questions -> answered locally from the Scoutbook Plus export (advancement/query.js)
//  3. everything else -> server "auto" (it picks official policy vs program ideas)
export const PAGE_HINT = /\b(?:this|the|current|open)\s+(?:[a-z]+\s+)?(?:page|screen|list|report|table|roster|form|tab|view)\b|\bon\s+(?:the\s+|my\s+|this\s+)?screen\b|\b(?:shown|displayed|listed)\s+(?:here|on\s+(?:the\s+|this\s+)?(?:page|screen))\b|\bcurrently\s+(?:showing|open)\b|\bi'?m\s+looking\s+at\b/i;

// Whole-troop questions with no specific item ("progress report", "how are we doing", "what's pending"): only used
// when the server's interpreter can't be reached; the troop AI (D32) still writes the answer.
export const TROOP_HINT = /\bprogress\s+report\b|\bhow\s+(?:are|is)\s+(?:we|our\s+(?:troop|scouts|unit)|the\s+(?:troop|scouts|unit))\s+doing\b|\bwhat(?:'|’)?s\s+pending\b|\bwhat\s+is\s+pending\b|\b(?:our|my|the)\s+(?:troop|scouts|unit)(?:'|’)?s?\s+(?:advancements?|progress|ranks?)\b|\bmoving\s+in\s+rank\b|\bclose\s+to\s+(?:their\s+)?next\s+rank\b/i;

export function routeQuestion(text) {
  if (PAGE_HINT.test(text)) return { kind: 'page' };
  const intent = parseAdvancementQuestion(text);
  if (intent) return { kind: 'troop', intent };
  if (TROOP_HINT.test(text)) return { kind: 'troop', intent: null };
  return { kind: 'server' };
}
