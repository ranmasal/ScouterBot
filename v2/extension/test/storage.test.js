import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getConfig, setBackendUrl, setExtraNames, setAgentVersion } from '../src/storage.js';

function fakeChrome(stored = {}) {
  const data = { ...stored };
  return { data, storage: { local: { get: async (k) => Object.fromEntries(k.filter((x) => x in data).map((x) => [x, data[x]])), set: async (o) => Object.assign(data, o) } } };
}
test('installId generated once, persisted locally; no secrets stored', async () => {
  const c = fakeChrome();
  const a = await getConfig(c), b = await getConfig(c);
  assert.match(a.installId, /^[0-9a-f-]{36}$/); assert.equal(a.installId, b.installId);
  await setBackendUrl('https://x.workers.dev', c); await setExtraNames(['A B', '', 'C D'], c);
  assert.deepEqual(Object.keys(c.data).sort(), ['backendUrl', 'extraNames', 'installId']);
  assert.deepEqual((await getConfig(c)).extraNames, ['A B', 'C D']);
});

test('agent v3 is the default; v2 only when the leader chose it (2026-12-14)', async () => {
  assert.equal((await getConfig(fakeChrome())).agentVersion, 'v3', 'nothing stored: v3');
  assert.equal((await getConfig(fakeChrome({ agentVersion: 'v3' }))).agentVersion, 'v3');
  assert.equal((await getConfig(fakeChrome({ agentVersion: 'v2' }))).agentVersion, 'v2', 'an explicit v2 choice is kept');
  assert.equal((await getConfig(fakeChrome({ agentVersion: 'something' }))).agentVersion, 'v3');
  const c = fakeChrome();
  await setAgentVersion('v2', c);
  assert.equal(c.data.agentVersion, 'v2');
  await setAgentVersion('v3', c);
  assert.equal(c.data.agentVersion, 'v3');
});
