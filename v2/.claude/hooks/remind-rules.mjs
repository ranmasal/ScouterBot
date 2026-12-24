// UserPromptSubmit and SubagentStart hook: puts the short rules, and what is approved right now, in front of Claude at the
// start of every turn and in front of every helper agent when it starts. The checks themselves are in guard-rules.mjs.
import { reminder } from './rules-lib.mjs';

const input = await new Promise((ok) => { let s = ''; process.stdin.on('data', (d) => (s += d)); process.stdin.on('end', () => ok(s)); });
let event = 'UserPromptSubmit';
try { event = JSON.parse(input || '{}').hook_event_name || event; } catch { /* the reminder is the same */ }
process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: event, additionalContext: reminder() } }));
