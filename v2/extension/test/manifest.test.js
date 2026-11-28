import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const m = JSON.parse(readFileSync(join(root, 'manifest.json'), 'utf8'));
const SITES = ['https://advancements.scouting.org/*', 'https://scoutbook.scouting.org/*', 'https://www.scouting.org/*', 'https://my.scouting.org/*'];

test('MV3 basics', () => {
  assert.equal(m.manifest_version, 3); assert.equal(m.name, 'ScouterBot'); assert.equal(m.version, '2.0.0');
});
test('minimal permissions', () => {
  assert.deepEqual([...m.permissions].sort(), ['activeTab', 'scripting', 'sidePanel', 'storage']);
  // Content scripts run on SITES only; reportspd is fetch-only (the troop Advancements Export), never scripted.
  assert.deepEqual(m.host_permissions, [...SITES, 'https://reportspd.scouting.org/*', 'https://scouterbot.scouterbot.workers.dev/*']);
  assert.ok(m.content_scripts.every((c) => c.matches.every((u) => SITES.includes(u))));
  assert.deepEqual(m.optional_host_permissions, ['https://*/*']);
  assert.ok(!('optional_permissions' in m) && !('externally_connectable' in m));
  assert.ok(!m.permissions.some((p) => /tabs|history|cookies|webRequest|identity|downloads|clipboard|<all_urls>/i.test(p)));
});
test('no remote code / custom CSP, no sync storage anywhere', () => {
  // The only custom CSP allowed: local WebAssembly for the session library (sql.js, D37). No eval, inline or remote code.
  const csp = m.content_security_policy;
  assert.ok(!csp || JSON.stringify(csp) === JSON.stringify({ extension_pages: "script-src 'self' 'wasm-unsafe-eval'; object-src 'self'" }), JSON.stringify(csp));
  const walk = (d) => readdirSync(d).flatMap((f) => (f === 'node_modules' || f === 'test' ? [] : statSync(join(d, f)).isDirectory() ? walk(join(d, f)) : [join(d, f)]));
  for (const f of walk(root).filter((x) => /\.(js|html|css|json)$/.test(x))) {
    const src = readFileSync(f, 'utf8');
    if (f.endsWith('package.json') || f.endsWith('package-lock.json')) continue;
    assert.ok(!/storage\.sync|\beval\(|new Function|https?:\/\/[^'"\s]*\.(js)\b/.test(src.replace(/\/\/.*$/gm, '')), f);
    if (f.endsWith('.html')) assert.ok(!/<script(?![^>]*\bsrc=)[^>]*>/i.test(src) && !/\son\w+=/i.test(src), 'inline script in ' + f);
  }
});
test('content script matches exactly the scouting sites and is passive', () => {
  assert.equal(m.content_scripts.length, 1);
  assert.deepEqual(m.content_scripts[0].matches, SITES);
});
test('all referenced files exist', () => {
  const refs = [...Object.values(m.icons), ...Object.values(m.action.default_icon), m.side_panel.default_path, m.background.service_worker, ...m.content_scripts.flatMap((c) => c.js)];
  for (const r of refs) assert.ok(existsSync(join(root, r)), r);
  const html = readFileSync(join(root, m.side_panel.default_path), 'utf8');
  for (const [, ref] of html.matchAll(/(?:src|href)="([^"#]+)"/g)) assert.ok(existsSync(join(root, ref)), ref);
  assert.equal(m.background.type, 'module');
});
test('icons are valid PNGs of the right size', () => {
  for (const s of [16, 48, 128]) {
    const b = readFileSync(join(root, `icons/icon${s}.png`));
    assert.equal(b.subarray(1, 4).toString(), 'PNG'); assert.equal(b.readUInt32BE(16), s); assert.equal(b.readUInt32BE(20), s);
  }
});
test('all ES module imports resolve to existing files', () => {
  const walk = (d) => readdirSync(d).flatMap((f) => (statSync(join(d, f)).isDirectory() ? walk(join(d, f)) : [join(d, f)]));
  for (const f of walk(join(root, 'src')).filter((x) => x.endsWith('.js'))) {
    const src = readFileSync(f, 'utf8');
    for (const [, p] of src.matchAll(/(?:import|export)[^'"]*from\s+'(\.[^']+)'/g)) assert.ok(existsSync(join(f, '..', p)), `${f} -> ${p}`);
  }
});
test('sidepanel sets panel behaviour and uses storage.local only', () => {
  assert.match(readFileSync(join(root, 'src/background.js'), 'utf8'), /openPanelOnActionClick:\s*true/);
  assert.match(readFileSync(join(root, 'src/storage.js'), 'utf8'), /storage\.local/);
});
