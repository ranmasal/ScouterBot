// Local-only settings. Never uses chrome.storage.sync. No Scoutbook credentials, no tokens.
const KEYS = ['backendUrl', 'installId', 'extraNames', 'agentVersion'];
// The shared ScouterBot server. Granted in the manifest, so leaders never have to enter or approve it. Settings can override.
export const DEFAULT_BACKEND = 'https://scouterbot.scouterbot.workers.dev';

export async function getConfig(c = globalThis.chrome) {
  const got = await c.storage.local.get(KEYS);
  let installId = got.installId;
  if (!installId) { installId = crypto.randomUUID(); await c.storage.local.set({ installId }); }
  return { backendUrl: got.backendUrl || DEFAULT_BACKEND, installId, extraNames: Array.isArray(got.extraNames) ? got.extraNames : [], agentVersion: got.agentVersion === 'v3' ? 'v3' : 'v2' };
}
/** Agent v3 (docs/AGENT-V3-DESIGN.md) is opt-in for testing until the eval shows it beats v2. */
export const setAgentVersion = (v, c = globalThis.chrome) => c.storage.local.set({ agentVersion: v === 'v3' ? 'v3' : 'v2' });
export const setBackendUrl = (backendUrl, c = globalThis.chrome) => c.storage.local.set({ backendUrl });
export const setExtraNames = (extraNames, c = globalThis.chrome) => c.storage.local.set({ extraNames: extraNames.map(String).filter(Boolean).slice(0, 200) });
