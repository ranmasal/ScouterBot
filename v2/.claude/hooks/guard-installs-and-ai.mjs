// PreToolUse hook (Bash / PowerShell): two standing rules, enforced instead of remembered.
//  1. Never install packages into OneDrive (the leader's rule: install to the PC's local drive only).
//  2. Never spend Cloudflare Workers AI neurons without saying so first (free tier: 10,000 a day).
//     A command that would call the live AI is refused unless it carries AI_BUDGET_OK=<neurons> in its text,
//     or the environment Claude Code was started with has SCOUTERBOT_AI_BUDGET_OK set.
//     Claude adds AI_BUDGET_OK only after the leader has approved the run and its stated cost in chat.
// Exit 0 = allowed. Exit 2 = refused; stderr goes back to Claude.
const input = await new Promise((ok) => { let s = ''; process.stdin.on('data', (d) => (s += d)); process.stdin.on('end', () => ok(s)); });
let cmd = '', cwd = process.cwd();
try { const j = JSON.parse(input || '{}'); cmd = String((j.tool_input && j.tool_input.command) || ''); cwd = j.cwd || cwd; } catch { process.exit(0); }
if (!cmd) process.exit(0);
const refuse = (msg) => { process.stderr.write(msg + '\n'); process.exit(2); };

// ---- 1. installs into OneDrive ----
const INSTALL = /\b(npm|pnpm)\s+(install|i|ci|add)\b|\byarn\s+(add|install)\b|\byarn\s*($|[;&|])|\b(pip3?|python3?\s+-m\s+pip|py\s+-m\s+pip)\s+install\b|\bbun\s+(add|install|i)\b/i;
if (INSTALL.test(cmd) && !/\s(-g|--global)\b/.test(cmd)) {
  // Where it would install: the last cd / Set-Location / --prefix / --target / -C in the command, else the shell's folder.
  const targets = [...cmd.matchAll(/(?:\bcd|\bSet-Location|\bpushd|--prefix|--target|-t|\s-C)\s+("[^"]+"|'[^']+'|[^\s;&|]+)/gi)].map((m) => m[1].replace(/^["']|["']$/g, ''));
  const where = targets.length ? targets[targets.length - 1] : cwd;
  const relative = !/^([a-z]:|[\\/~]|\$)/i.test(where);
  if (/onedrive/i.test(where) || (relative && /onedrive/i.test(cwd))) {
    refuse(`Blocked: this would install packages into OneDrive (${relative ? cwd + ' / ' + where : where}). Project rule: install to the PC's local drive only ` +
      `(for example a folder under the scratchpad or %LOCALAPPDATA%), then copy only what the project needs.`);
  }
}

// ---- 2. live AI calls ----
// git commands only mention these names (commit messages, log searches); they never run them.
// A command made only of cd / git steps counts (the commit message is a quoted argument, so it is skipped first).
const unquoted = cmd.replace(/"(?:[^"\\]|\\.)*"|'[^']*'/gs, '""');
const onlyGit = unquoted.split(/&&|\|\|?|;|\n/).every((s) => /^\s*(git\s|cd\s|Set-Location\s|$)/.test(s));
const approved = /\bAI_BUDGET_OK=\d+/.test(cmd) || !!process.env.SCOUTERBOT_AI_BUDGET_OK || onlyGit;
const LIVE = [
  [/api\.cloudflare\.com\/client\/v4\/accounts\/[^\s"']*\/ai\/run/i, 'a direct Workers AI REST call'],
  [/\bwrangler\s+ai\s+(run|generate)/i, 'a wrangler AI run'],
  [/scouterbot[\w.-]*\.workers\.dev\/api\/(agent|chat|troop|interpret)\b/i, 'a call to the live Worker\'s AI routes'],
  // Scripts count only when run with node (reading or searching a file that mentions them is fine).
  [/\bnode\s+(?!--check\b)[^;&|\n]*\brun-unit\.mjs\b(?![^;&|\n]*--(truth|selftest|estimate|history|regrade|tools-check|check)\b)/i, 'eval/run-unit.mjs without --truth / --selftest / --estimate / --history / --regrade / --tools-check (live agent run)'],
  [/\bnode\s[^;&|\n]*\brun-interpret\.mjs\b/i, 'eval/run-interpret.mjs (live run)'],
  [/\bnode\s+(?:[^;&|\n]*?[\s\\/])?run\.mjs\b/i, 'eval/run.mjs (live run)'],
  [/(^|[\s;&|"'\\/])(call\s+|\.\\)?RUN-ME-(eval|deploy-and-test)\.cmd/i, 'a RUN-ME script that runs the live eval'],
  [/\bnode\s[^;&|\n]*\b(stump|agentlive[\w-]*|speed)\.mjs\b/i, 'a scratch live-test script'],
];
if (!approved) {
  const hit = LIVE.find(([re]) => re.test(cmd));
  if (hit) {
    refuse(`Blocked: ${hit[1]} spends Cloudflare Workers AI neurons (free allowance 10,000/day). ` +
      `Before running it: state the expected neuron cost to the leader and get a yes in chat; measure one question first. ` +
      `Then re-run with AI_BUDGET_OK=<approved neurons> in the command (for example a leading "AI_BUDGET_OK=600 " in Bash or "$env:AI_BUDGET_OK=600; " in PowerShell). ` +
      `Free alternatives: node eval/run-unit.mjs <export.csv> --truth, the worker/extension unit tests, or the session library in Node.`);
  }
}
process.exit(0);
