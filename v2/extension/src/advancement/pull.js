// Gets the unit's "Advancements Export" from Scoutbook Plus, the same way a leader does: open Reports, click Export.
// Runs only when the leader asks a troop question (and has confirmed it once this session). Read-only: the ONLY control
// ever clicked is the Export button on the "Advancements Export" row. The export address the button would open is
// caught instead of opened (so no file is saved and no window appears), checked against a strict allow-list, fetched
// here, and kept in memory only. It may contain the leader's login, so it is never logged, stored or sent anywhere else.

export const REPORTS_URL = 'https://advancements.scouting.org/reports';
const LOAD_TIMEOUT_MS = 30000;
const FIND_TIMEOUT_MS = 25000;
const CAPTURE_TIMEOUT_MS = 20000;

export class PullError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

/** Only the Scoutbook report service may be fetched with the captured address. */
export function isAllowedExportUrl(u) {
  try {
    const x = new URL(u);
    return x.protocol === 'https:' && x.host === 'reportspd.scouting.org' && /\/sbreports\.aspx$/i.test(x.pathname)
      && x.searchParams.get('method') === 'ExecuteContainerAPI';
  } catch { return false; }
}

/** First line of the CSV must be the export header. */
export function looksLikeAdvancementExport(text) {
  const first = String(text || '').replace(/^﻿/, '').split(/\r?\n/, 1)[0] || '';
  return /BSA Member ID/i.test(first) && /Advancement Type/i.test(first);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function waitForLoad(tabId) {
  return new Promise((resolve, reject) => {
    let done = false;
    const finish = (tab) => { if (done) return; done = true; clearTimeout(t); chrome.tabs.onUpdated.removeListener(fn); resolve(tab); };
    const t = setTimeout(() => { if (done) return; done = true; chrome.tabs.onUpdated.removeListener(fn); reject(new PullError('timeout', 'Scoutbook Plus took too long to load.')); }, LOAD_TIMEOUT_MS);
    function fn(id, info, tab) { if (id === tabId && info.status === 'complete') finish(tab); }
    chrome.tabs.onUpdated.addListener(fn);
    // The page may already have finished loading before the listener was attached (fast/cached load).
    chrome.tabs.get(tabId).then((tab) => { if (tab && tab.status === 'complete') finish(tab); }, () => {});
  });
}

// ---- functions injected into the Scoutbook Plus page (MAIN world). They must be self-contained. ----

/** Find the Export button of the row named rowLabel; hook window.open; click it. */
function pageClickExport(rowLabel) {
  if (location.pathname.startsWith('/login')) return { state: 'login' };
  const labels = [...document.querySelectorAll('body *')].filter((el) => el.children.length === 0 && el.textContent.trim() === rowLabel);
  let button = null;
  for (const label of labels) {
    let box = label.parentElement;
    for (let up = 0; up < 5 && box && !button; up++, box = box.parentElement) {
      const btns = [...box.querySelectorAll('button, a, [role="button"]')].filter((b) => b.textContent.trim().toLowerCase() === 'export');
      if (btns.length === 1) button = btns[0];
      else if (btns.length > 1) break; // reached a container holding several rows: wrong level
    }
    if (button) break;
  }
  if (!button) return { state: 'not_ready' };
  const viewing = (/Currently viewing:?\s*\n?\s*([^\n]+)/.exec(document.body.innerText) || [])[1] || '';
  window.__sbExportUrl = null;
  const orig = window.open;
  window.open = function (u) {
    try { window.__sbExportUrl = String(new URL(u, location.href)); } catch { window.__sbExportUrl = ''; }
    window.open = orig;
    // A harmless stand-in so the page does not navigate or download anything.
    return { closed: false, close() {}, focus() {}, blur() {}, location: {}, document: { write() {}, close() {} } };
  };
  button.click();
  return { state: 'clicked', unit: viewing.trim().slice(0, 80) };
}

function pageReadCaptured() {
  return window.__sbExportUrl === undefined ? { state: 'lost' } : { state: window.__sbExportUrl ? 'ok' : 'waiting', url: window.__sbExportUrl || null };
}

async function runInPage(tabId, func, args = []) {
  const [res] = await chrome.scripting.executeScript({ target: { tabId }, world: 'MAIN', func, args });
  return res && res.result;
}

/** Click one row's Export (the page is already open) and fetch what it points to. Throws PullError. */
async function exportRow(tabId, label, accept, onProgress) {
  const t0 = Date.now();
  let r;
  for (;;) {
    r = await runInPage(tabId, pageClickExport, [label]).catch(() => ({ state: 'not_ready' }));
    if (r.state === 'login') throw new PullError('not_logged_in', 'You are not logged in to Scoutbook Plus. Log in at advancements.scouting.org in this browser, then ask again.');
    if (r.state === 'clicked') break;
    if (Date.now() - t0 > FIND_TIMEOUT_MS) throw new PullError('no_button', `I could not find the "${label}" button on the Scoutbook Plus Reports page. Scoutbook may have changed, or your role may not have access to it.`);
    await sleep(700);
  }
  onProgress(`Requesting the ${label}…`);
  let url = null;
  const t1 = Date.now();
  for (;;) {
    const c = await runInPage(tabId, pageReadCaptured).catch(() => ({ state: 'lost' }));
    if (c.state === 'ok') { url = c.url; break; }
    if (c.state === 'lost' || Date.now() - t1 > CAPTURE_TIMEOUT_MS) throw new PullError('no_export', `Scoutbook Plus did not start the ${label}. Please try again in a moment.`);
    await sleep(400);
  }
  if (!isAllowedExportUrl(url)) throw new PullError('unexpected_url', 'Scoutbook Plus pointed the export somewhere unexpected, so ScouterBot did not follow it.');
  let res;
  try { res = await fetch(url, { credentials: 'include', cache: 'no-store' }); }
  catch { throw new PullError('fetch_failed', `ScouterBot could not download the ${label} from Scoutbook Plus.`); }
  const csv = await res.text();
  url = null; // drop the address (it may carry the login) as soon as it has been used
  if (!res.ok || !accept(csv)) throw new PullError('bad_export', `Scoutbook Plus did not return the ${label} (you may need to log in again).`);
  return { csv, unit: r.unit || '' };
}

/**
 * Pull several Export rows from one background tab of the Reports page. Each row succeeds or fails on its own.
 * @param {{key:string, label:string, accept:(csv:string)=>boolean}[]} rows
 * @returns {Promise<Map<string, {csv:string, unit:string, pulledAt:Date} | {error:PullError}>>}
 */
export async function pullExports(rows, onProgress = () => {}) {
  onProgress('Opening Scoutbook Plus Reports in a background tab…');
  const tab = await chrome.tabs.create({ url: REPORTS_URL, active: false });
  const out = new Map();
  try {
    await waitForLoad(tab.id);
    onProgress('Waiting for the Reports page…');
    for (const row of rows) {
      try { out.set(row.key, { ...(await exportRow(tab.id, row.label, row.accept, onProgress)), pulledAt: new Date() }); }
      catch (e) {
        const err = e instanceof PullError ? e : new PullError('failed', `The ${row.label} could not be read.`);
        out.set(row.key, { error: err });
        if (err.code === 'not_logged_in') { for (const r of rows) if (!out.has(r.key)) out.set(r.key, { error: err }); break; }
      }
    }
  } catch (e) {
    for (const r of rows) if (!out.has(r.key)) out.set(r.key, { error: e instanceof PullError ? e : new PullError('failed', `The ${r.label} could not be read.`) });
  } finally {
    chrome.tabs.remove(tab.id).catch(() => {});
  }
  return out;
}

/**
 * @param {(msg:string)=>void} onProgress
 * @returns {Promise<{csv:string, unit:string, pulledAt:Date}>}
 */
export async function pullAdvancementExport(onProgress = () => {}) {
  const r = (await pullExports([{ key: 'advancements', label: 'Advancements Export', accept: looksLikeAdvancementExport }], onProgress)).get('advancements');
  if (r.error) throw r.error;
  return r;
}
