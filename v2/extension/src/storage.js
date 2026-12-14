// Local-only settings. Never uses chrome.storage.sync. No Scoutbook credentials, no tokens.
const KEYS = ['backendUrl', 'installId', 'extraNames', 'agentVersion'];
// The shared ScouterBot server. Granted in the manifest, so leaders never have to enter or approve it. Settings can override.
export const DEFAULT_BACKEND = 'https://scouterbot.scouterbot.workers.dev';

export async function getConfig(c = globalThis.chrome) {
  const got = await c.storage.local.get(KEYS);
  let installId = got.installId;
  if (!installId) { installId = crypto.randomUUID(); await c.storage.local.set({ installId }); }
  return { backendUrl: got.backendUrl || DEFAULT_BACKEND, installId, extraNames: Array.isArray(got.extraNames) ? got.extraNames : [], agentVersion: got.agentVersion === 'v2' ? 'v2' : 'v3' }; // v3 is the default since 2026-12-14 (leader); v2 only when chosen
}
/** Agent v3 (docs/AGENT-V3-DESIGN.md) is the default since 2026-12-14 (core 11/15 right every time vs v2 4/15); v2 stays selectable. */
export const setAgentVersion = (v, c = globalThis.chrome) => c.storage.local.set({ agentVersion: v === 'v2' ? 'v2' : 'v3' });
export const setBackendUrl = (backendUrl, c = globalThis.chrome) => c.storage.local.set({ backendUrl });
export const setExtraNames = (extraNames, c = globalThis.chrome) => c.storage.local.set({ extraNames: extraNames.map(String).filter(Boolean).slice(0, 200) });
