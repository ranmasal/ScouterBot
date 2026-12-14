import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getConfig, setAgentVersion } from '../src/storage.js';

const fakeChrome = (stored = {}) => {
  const data = { installId: 'install-1', ...stored };
  return { data, storage: { local: { get: async () => ({ ...data }), set: async (x) => Object.assign(data, x) } } };
};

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
