import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getConfig, setBackendUrl, setExtraNames } from '../src/storage.js';

function fakeChrome() {
  const data = {};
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
