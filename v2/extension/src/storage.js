// Local-only settings. Never uses chrome.storage.sync. No Scoutbook credentials, no tokens.
const KEYS = ['backendUrl', 'installId', 'extraNames'];

export async function getConfig(c = globalThis.chrome) {
  const got = await c.storage.local.get(KEYS);
  let installId = got.installId;
  if (!installId) { installId = crypto.randomUUID(); await c.storage.local.set({ installId }); }
  return { backendUrl: got.backendUrl || '', installId, extraNames: Array.isArray(got.extraNames) ? got.extraNames : [] };
}
export const setBackendUrl = (backendUrl, c = globalThis.chrome) => c.storage.local.set({ backendUrl });
export const setExtraNames = (extraNames, c = globalThis.chrome) => c.storage.local.set({ extraNames: extraNames.map(String).filter(Boolean).slice(0, 200) });
