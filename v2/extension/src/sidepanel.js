import { chat, health, feedback, interpret, troop, agent, normalizeBackendUrl, ApiError } from './api.js';
import { buildDigest, maskForTroop, restoreCodes, itemRecords } from './advancement/digest.js';
import { createLibrary } from './library/db.js';
import { REPORTS, reportKind } from './library/reports.js';
import { runAgentLoop, unitLibraryTool, describeRound, AGENT_ROUNDS, unitTools3 } from './agent-loop.js';

const V3_UNIT_TOOLS = new Set(['troop_roster', 'advancement_status', 'requirement_status', 'rank_progress', 'court_of_honor', 'counts', 'eagle_progress', 'activity_totals', 'query_unit_data']);
import { runPlan } from './advancement/engine.js';
import { maskForInterpret, restorePlan } from './advancement/mask.js';
import { renderPreview } from './preview.js';
import { getConfig, setBackendUrl, setExtraNames, setAgentVersion } from './storage.js';
import { renderMarkdown } from './markdown.js';
import { buildModel, ExportFormatError, findScout } from './advancement/model.js';
import { answerAdvancement } from './advancement/query.js';
import { routeQuestion, TROOP_HINT } from './route.js';
import { pullAdvancementExport, pullExports, PullError } from './advancement/pull.js';
import { buildPagePayload, createChatContext, resetContext, beginPageRead, checkTypedMessage, finalizeMessage, addSessionNames, scanBody, buildRedactedBody } from './privacy/index.js';

const $ = (id) => document.getElementById(id);
const state = { cfg: null, ctx: createChatContext(), busy: false, remaining: null, troopOk: false, adv: null, lastAsk: null, troopHist: [], agentHist: [] };
const ADV_TTL_MS = 30 * 60 * 1000; // troop data is reused for 30 minutes, in memory only
const allExtra = () => [...state.cfg.extraNames, ...state.ctx.sessionNames];
const SITES = /^https:\/\/(advancements|scoutbook|www|my)\.scouting\.org\//;

function show(view) {
  for (const v of ['setup', 'chat', 'settings']) $(`view-${v}`).hidden = v !== view;
  $('btn-new').hidden = view !== 'chat';
  $('btn-settings').hidden = view === 'setup';
}
function setMsg(el, text, cls) { el.textContent = text; el.className = 'msg' + (cls ? ' ' + cls : ''); }
function showNotice(text) { const e = $('notice'); e.textContent = text || ''; e.hidden = !text; }
function showError(text) { const e = $('error'); e.textContent = text || ''; e.hidden = !text; }
function setBusy(b, label = 'Thinking…') { state.busy = b; $('thinking').hidden = !b; $('thinking-t').textContent = label; $('btn-send').disabled = b; }
function setRemaining(n) {
  state.remaining = n;
  const el = $('remaining');
  el.hidden = typeof n !== 'number';
  if (!el.hidden) el.textContent = `${n} left today`;
}

// ---------- backend connect (setup + settings) ----------
function connectHandler(input, msgEl, after) {
  return (ev) => {
    ev.preventDefault();
    const v = normalizeBackendUrl(input.value);
    if (!v.ok) return setMsg(msgEl, v.error, 'bad');
    // No host is trusted by default (not even *.workers.dev): the owner must confirm the exact origin.
    // chrome.permissions.request must be the first async call inside the click gesture, so it runs in the Confirm click.
    msgEl.textContent = '';
    msgEl.className = 'msg';
    msgEl.append(`Your questions and anonymized page data will be sent to exactly this server: `);
    const strong = document.createElement('strong'); strong.textContent = v.origin; msgEl.append(strong, ' ');
    const btn = document.createElement('button'); btn.type = 'button'; btn.className = 'primary'; btn.textContent = 'Yes, I trust this server';
    msgEl.append(btn);
    btn.addEventListener('click', () => {
      const asked = chrome.permissions.request({ origins: [v.origin + '/*'] });
      setMsg(msgEl, 'Waiting for permission…');
      asked.then(async (granted) => {
        if (!granted) return setMsg(msgEl, 'Permission was not granted, so ScouterBot cannot contact that address.', 'bad');
        setMsg(msgEl, 'Checking the backend…');
        try {
          const h = await health(v.origin);
          if (!h || h.ok !== true) throw new ApiError('upstream', 'The backend did not report healthy.');
          await setBackendUrl(v.origin);
          state.cfg.backendUrl = v.origin;
          const note = h.chunks ? ` Knowledge base: ${h.chunks} passages.` : ' The knowledge base is empty so far.';
          setMsg(msgEl, `Connected to ${v.origin}.` + note, 'ok');
          after();
        } catch (e) {
          setMsg(msgEl, e instanceof ApiError ? e.message : 'Could not reach that backend.', 'bad');
        }
      }, () => setMsg(msgEl, 'Could not request permission.', 'bad'));
    }, { once: true });
  };
}

// ---------- page reading ----------
async function activeTab() {
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  return tab;
}
async function readPage() {
  const tab = await activeTab();
  if (!tab || !tab.url || !SITES.test(tab.url)) throw new ApiError('no_page', 'Open a Scoutbook or scouting.org page in the active tab first, then try again.');
  const ask = () => chrome.tabs.sendMessage(tab.id, { type: 'SB_READ_PAGE' });
  let res;
  try { res = await ask(); } catch {
    try { await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['src/content.js'] }); res = await ask(); }
    catch { throw new ApiError('no_page', 'ScouterBot could not read this page. Reload the page and try again.'); }
  }
  if (!res || !res.ok) throw new ApiError('no_page', 'ScouterBot could not read this page.');
  return res.raw;
}

// ---------- preview (ALWAYS shown in "This page" mode; the skip option was removed) ----------
// build() -> {body, flags}: body is the exact request that will be sent. Clicking a flagged item adds it to the
// session's names and rebuilds.
function confirmPreview(build, onAddName) {
  return new Promise((resolve) => {
    const dlg = $('preview');
    const draw = () => {
      const { body, flags } = build();
      const r = renderPreview(document, $('pv-json'), body, flags, (t) => { onAddName(t); draw(); });
      $('pv-flags').textContent = flags.length ? `${flags.length} possible name(s) highlighted: click to hide them.` : 'Nothing was flagged, but the check is only a helper: please still read every line.';
      $('pv-send').textContent = flags.length ? 'Send anyway' : 'Send';
      return r;
    };
    draw();
    dlg.addEventListener('close', function onClose() {
      dlg.removeEventListener('close', onClose);
      resolve(dlg.returnValue === 'send');
    });
    dlg.returnValue = 'cancel';
    dlg.showModal();
  });
}

// Blocking inline warning for a typed message that still contains name-like words after known-name replacement.
function askAboutMessage(candidates) {
  return new Promise((resolve) => {
    const box = $('warn');
    $('warn-t').textContent = `Check for names: this message may contain ${candidates.join(', ')}. Names should not be sent.`;
    box.hidden = false;
    const done = (v) => { box.hidden = true; for (const [id, fn] of fns) $(id).removeEventListener('click', fn); resolve(v); };
    const fns = [['warn-alias', () => done('alias')], ['warn-edit', () => done('edit')], ['warn-asis', () => done('asis')]];
    for (const [id, fn] of fns) $(id).addEventListener('click', fn);
    $('warn-edit').focus();
  });
}

// ---------- messages ----------
function addUser(text) {
  const d = document.createElement('div'); d.className = 'msg-user'; d.textContent = text;
  $('log').appendChild(d); d.scrollIntoView({ block: 'end' });
}
function addBot(reply, sources, mode) {
  const d = document.createElement('div'); d.className = 'msg-bot';
  const srcMap = {};
  for (const s of sources || []) if (s && typeof s.id === 'number') srcMap[s.id] = s;
  if (mode === 'program_ideas') { const t = document.createElement('div'); t.className = 'tag'; t.textContent = 'Suggestion (not official)'; d.appendChild(t); }
  d.appendChild(renderMarkdown(state.ctx.session.dealias(reply), { doc: document, sources: srcMap }));
  if (sources && sources.length) {
    const ol = document.createElement('ol'); ol.className = 'sources'; ol.setAttribute('aria-label', 'Sources');
    for (const s of sources) {
      const li = document.createElement('li'); li.value = s.id;
      const label = [s.title, s.section].filter(Boolean).join(' - ') || s.url;
      const href = (() => { try { const u = new URL(s.url); return /^https?:$/.test(u.protocol) ? u.href : null; } catch { return null; } })();
      if (href) { const a = document.createElement('a'); a.href = href; a.target = '_blank'; a.rel = 'noopener noreferrer'; a.textContent = label; li.appendChild(a); }
      else li.textContent = label;
      ol.appendChild(li);
    }
    d.appendChild(ol);
  }
  $('log').appendChild(d); d.scrollIntoView({ block: 'end' });
  return d;
}

// ---------- troop advancement (answered locally; never sent to the server, never added to chat history) ----------
function askTroopConsent() {
  if (state.troopOk) return Promise.resolve(true);
  return new Promise((resolve) => {
    const box = $('consent');
    box.hidden = false;
    box.scrollIntoView({ block: 'center' });
    const done = (v) => { box.hidden = true; $('consent-yes').removeEventListener('click', yes); $('consent-no').removeEventListener('click', no); if (v) state.troopOk = true; resolve(v); };
    const yes = () => done(true), no = () => done(false);
    $('consent-yes').addEventListener('click', yes);
    $('consent-no').addEventListener('click', no);
    $('consent-yes').focus();
  });
}

// The chat is near the length the server accepts: the leader chooses. Resolves 'new' | 'drop'.
function askLongChat() {
  return new Promise((resolve) => {
    const box = $('longchat');
    box.hidden = false;
    box.scrollIntoView({ block: 'center' });
    const done = (v) => { box.hidden = true; $('longchat-new').removeEventListener('click', a); $('longchat-drop').removeEventListener('click', b); resolve(v); };
    const a = () => done('new'), b = () => done('drop');
    $('longchat-new').addEventListener('click', a);
    $('longchat-drop').addEventListener('click', b);
    $('longchat-new').focus();
  });
}

async function troopData(fresh) {
  if (!fresh && state.adv && Date.now() - state.adv.pulledAt.getTime() < ADV_TTL_MS) return state.adv;
  const r = await pullAdvancementExport((m) => setBusy(true, m));
  const model = buildModel(r.csv);
  state.adv = { model, csv: r.csv, unit: r.unit, pulledAt: r.pulledAt, dg: buildDigest(model, { unit: r.unit, pulledAt: r.pulledAt }) };
  if (state.lib) { state.lib.close(); state.lib = null; } // the session library is rebuilt from the new export
  state.troopHist = []; // codes may shift with a new export, so earlier troop turns are dropped
  return state.adv;
}

// The LLM decides what the question is asking. Names are replaced by "Person N" first and put back afterwards, so the
// server never sees them. Returns {kind:'troop', run} | {kind:'page'|'policy'|'ideas'} | {kind:'clarify', question} | null.
async function interpretQuestion(text) {
  const m = state.adv ? state.adv.model : null;
  const { masked, restore } = maskForInterpret(text, { scouts: m ? m.scouts : [], badgeNames: m ? [...m.meritBadges.values()] : [] });
  let plan;
  try { plan = await interpret(state.cfg.backendUrl, { installId: state.cfg.installId, message: masked, previous: state.lastAsk }); } catch { return null; }
  if (!plan || !plan.route || plan.route === 'unknown') return null;
  // Remember this turn (masked question + masked plan; no names) so the next question can be a follow-up.
  state.lastAsk = { question: masked, plan };
  // Understood as a troop question we can't answer yet: no need to open Scoutbook. The need stays name-masked when logged.
  if (plan.route === 'troop' && plan.op === 'unsupported') return { kind: 'troop', run: () => runPlan(restorePlan(plan, restore), null), need: plan.need };
  if (plan.route === 'troop') { const p = restorePlan(plan, restore); return { kind: 'troop', run: (model, meta) => runPlan(p, model, meta) }; }
  if (plan.route === 'clarify') return { kind: 'clarify', question: restore(plan.question) };
  // A clear whole-troop question ("progress report", "how are we doing") is about the troop's records even if the
  // interpreter (or its backup model) called it ideas or policy; the troop AI can still give suggestions.
  if ((plan.route === 'ideas' || plan.route === 'policy') && TROOP_HINT.test(text)) return { kind: 'troop', run: () => runPlan({ route: 'troop', op: 'unsupported', need: 'troop overview' }, null) };
  return { kind: plan.route };
}

// D32: the AI reasons over an anonymized digest of the troop's records (Scouts are codes like S12; names, member IDs and
// the unit name stay here) and writes the answer; codes are turned back into names on this screen only. If the AI is
// unavailable (daily limit, network), the local plan from the interpreter answers instead.
async function answerTroop(text, intentOrRun, need = null) {
  const run = typeof intentOrRun === 'function' ? intentOrRun
    : intentOrRun ? (model, meta) => answerAdvancement(intentOrRun, model, meta)
    : () => runPlan({ route: 'troop', op: 'unsupported', need: 'troop overview' }, null);
  // Show the question right away so the leader sees it was received, even while the OK prompt is up.
  addUser(text);
  $('input').value = '';
  setBusy(false);
  if (!(await askTroopConsent())) { addBot('OK, I did not open Scoutbook Plus. Ask again when you want me to pull the report.', [], 'troop'); return; }
  setBusy(true, state.adv && Date.now() - state.adv.pulledAt.getTime() < ADV_TTL_MS ? 'Reading your troop’s records…' : 'Getting your troop’s advancement from Scoutbook Plus…');
  const fresh = /\b(refresh|re-?pull|latest|up[\s-]?to[\s-]?date|again)\b/i.test(text);
  const adv = await troopData(fresh);
  const local = () => { const a = run(adv.model, { unit: adv.unit, pulledAt: adv.pulledAt }); return typeof a === 'string' ? a : a.notFound; };
  setBusy(true, 'Thinking about your troop’s records…');
  const { masked } = maskForTroop(text, adv.model, adv.dg.codeOf);
  let reply;
  try {
    const data = await troop(state.cfg.backendUrl, { installId: state.cfg.installId, question: masked, digest: adv.dg.digest, history: state.troopHist });
    reply = String(data.reply || '');
    state.troopHist = [...state.troopHist, { role: 'user', content: masked }, { role: 'assistant', content: reply }].slice(-4);
    if (typeof data.remainingToday === 'number') setRemaining(data.remainingToday);
  } catch (e) {
    if (e instanceof ApiError && e.code === 'rate_limited') setRemaining(0);
    if (need) feedback(state.cfg.backendUrl, { installId: state.cfg.installId, verdict: 'unsupported', mode: 'troop', sections: [need] }).catch(() => {});
    const why = e instanceof ApiError && e.code === 'rate_limited'
      ? 'ScouterBot’s free daily AI allowance is used up (it resets at midnight UTC), so this answer came from the built-in troop reports, which can’t write overviews or suggestions.'
      : 'The AI could not be reached, so this answer came from ScouterBot’s built-in troop reports, which can’t write overviews or suggestions.';
    addBot(local() + `\n\n_(${why})_`, [], 'troop');
    return;
  }
  const note = `\n\n_From Scoutbook Plus data pulled ${adv.pulledAt.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}. Names were replaced with codes before the AI saw the records.${adv.dg.truncated ? ' Your roster was too large to send in full; totals cover everyone.' : ''}_`;
  addFeedback(addBot(restoreCodes(reply, adv.dg.nameOf) + note, [], 'troop'), 'troop', []);
}

// Right/wrong buttons under server answers. Only the verdict, mode and cited section titles are sent.
function addFeedback(el, mode, sources) {
  if (!el) return;
  const row = document.createElement('div'); row.className = 'feedback';
  const label = document.createElement('span'); label.textContent = 'Was this right?';
  row.append(label);
  for (const [verdict, text, title] of [['up', '👍', 'Yes, this answer was right'], ['down', '👎', 'No, this answer was wrong or incomplete']]) {
    const b = document.createElement('button'); b.type = 'button'; b.className = 'ghost'; b.textContent = text; b.title = title; b.setAttribute('aria-label', title);
    b.addEventListener('click', () => {
      row.textContent = verdict === 'down' ? 'Thanks. This answer was flagged for review (your question was not sent).' : 'Thanks!';
      feedback(state.cfg.backendUrl, { installId: state.cfg.installId, verdict, mode, sections: sources.map((s) => [s.title, s.section].filter(Boolean).join(' › ')) }).catch(() => {});
    }, { once: true });
    row.append(b);
  }
  el.appendChild(row);
}

function describeError(e) {
  if (e instanceof PullError) return e.message;
  if (e instanceof ExportFormatError) return 'The Scoutbook Plus advancement export has a format ScouterBot does not recognise (Scoutbook may have changed it).';
  if (e instanceof ApiError) return e.message;
  return 'Something went wrong. Please try again.';
}

// ---------- D35: the agent. The model decides which tools it needs; browser tools run here on anonymized data. ----------
// D37: the session library (in-memory SQLite) of Scoutbook reports pulled this session. Built on first use; destroyed by
// New chat, a new export, LIB_IDLE_MS without use, or closing the side panel. Nothing is written to disk.
const LIB_IDLE_MS = 30 * 60 * 1000;
let libTimer = null;
// Other Scoutbook reports: files the leader added (Settings), or fetched from Scoutbook Plus (auto: true) when the session
// library is built. A file the leader added is never replaced by a fetched one. In memory only, until the panel closes.
const reports = new Map(); // kind -> { csv, file, date, result, auto? }
// The reports fetched automatically. The Merit Badge In-Progress Report takes several steps in Scoutbook (not built yet), so
// it is still added as a file.
const AUTO_REPORTS = ['members', 'activities'];
let fetchNotes = []; // what could not be fetched, shown with the reports list
function useReport(kind) {
  const r = reports.get(kind);
  try { r.result = state.lib.loadReport(kind, r.csv, r.date); } catch { r.result = { used: 0, others: 0, problems: ['this file could not be read'] }; }
  showReports();
}
function showReports(extra = []) {
  const line = (t) => { const li = document.createElement('li'); li.textContent = t; return li; };
  const what = { members: 'Scouts', activities: 'activity entries', in_progress: 'merit badges in progress' };
  $('reports-list').replaceChildren(...[...reports].map(([kind, r]) => line(`${REPORTS[kind].label}, ${r.auto ? `fetched from Scoutbook Plus at ${r.date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}` : `file of ${r.date.toLocaleDateString()}`}: ${r.result
    ? `${r.result.used} ${what[kind]} read${r.result.others ? `; ${r.result.others} people in it are not on your Scout roster (adults or former Scouts) and were not read` : ''}${r.result.problems.length ? `. Check: ${r.result.problems.join('; ')}` : ''}.`
    : 'ready; it is read with your next question about the unit.'}`)), ...fetchNotes.map(line), ...extra.map(line));
}
async function addReports(files) {
  const extra = [];
  for (const f of files) {
    const csv = await f.text();
    const kind = reportKind(csv);
    if (kind === 'advancements') { extra.push(`${f.name}: not needed, ScouterBot gets the Advancements Export from Scoutbook Plus itself.`); continue; }
    if (!kind) { extra.push(`${f.name}: not one of the reports ScouterBot can read yet, so it was not used.`); continue; }
    reports.set(kind, { csv, file: f.name, date: new Date(f.lastModified), result: null });
    fetchNotes = fetchNotes.filter((n) => !n.startsWith(REPORTS[kind].label));
    if (state.lib) useReport(kind);
  }
  showReports(extra);
}
async function unitLibrary(text) {
  if (!(await askTroopConsent())) return null;
  setBusy(true, state.adv && Date.now() - state.adv.pulledAt.getTime() < ADV_TTL_MS ? 'Reading your unit’s records…' : 'Getting your unit’s advancement from Scoutbook Plus…');
  const adv = await troopData(/\b(refresh|re-?pull|latest|up[\s-]?to[\s-]?date)\b/i.test(text));
  if (!state.lib) {
    const SQL = await globalThis.initSqlJs({ locateFile: (f) => chrome.runtime.getURL('vendor/sqljs/' + f) });
    state.lib = createLibrary(SQL);
    state.lib.loadAdvancements(adv.csv, adv.pulledAt);
    for (const [kind, r] of [...reports]) if (r.auto) reports.delete(kind); // fetched again below, with this export
    for (const kind of reports.keys()) useReport(kind); // the reports the leader added join on this export's Scouts
    await fetchOtherReports(adv);
  }
  clearTimeout(libTimer);
  libTimer = setTimeout(() => { if (state.lib) { state.lib.close(); state.lib = null; } }, LIB_IDLE_MS);
  return state.lib;
}
// Fetch the other reports from the same Scoutbook Plus page as the Advancements Export. Each one is checked twice for the
// unit: the unit on screen must be the one the Advancements Export came from, and the people in it must be this unit's Scouts
// (loadReport). A report that fails is named for the leader; the question goes on without it, and adding the file still works.
async function fetchOtherReports(adv) {
  const kinds = AUTO_REPORTS.filter((k) => !reports.has(k));
  fetchNotes = [];
  if (!kinds.length) return;
  setBusy(true, 'Getting your unit’s other reports from Scoutbook Plus…');
  let got;
  try { got = await pullExports(kinds.map((k) => ({ key: k, label: REPORTS[k].label, accept: (csv) => reportKind(csv) === k })), (m) => setBusy(true, m)); }
  catch { got = new Map(kinds.map((k) => [k, { error: new PullError('failed', 'Scoutbook Plus could not be opened.') }])); }
  const failed = [];
  for (const k of kinds) {
    const r = got.get(k);
    let why = r && r.error ? r.error.message : null;
    if (!why && adv.unit && r.unit && r.unit !== adv.unit) why = `Scoutbook Plus showed ${r.unit} instead of ${adv.unit}, so it was not used.`;
    if (!why) {
      reports.set(k, { csv: r.csv, file: REPORTS[k].label, date: r.pulledAt, result: null, auto: true });
      useReport(k);
      const res = reports.get(k).result;
      if (res && (res.wrongUnit || (!res.used && res.problems.length))) { reports.delete(k); why = res.problems.join('; '); }
    }
    if (why) failed.push(`${REPORTS[k].label}: not fetched. ${why} You can still add the file in Settings > Scoutbook reports.`);
  }
  fetchNotes = failed;
  showReports();
  if (failed.length) {
    const n = document.createElement('div'); n.className = 'tag';
    n.textContent = `Not available for this answer: ${failed.join(' ')}`;
    $('log').appendChild(n);
  }
}

async function askAgent(text) {
  const ctx = state.ctx;
  const m = state.adv ? state.adv.model : null;
  // Names never go to the server: roster names become Scout codes, other name-like words "Person N".
  const masking = m ? maskForTroop(text, m, state.adv.dg.codeOf) : maskForInterpret(text, {});
  const show = (s) => masking.restore(state.adv ? restoreCodes(s, state.adv.dg.nameOf) : s);
  addUser(text);
  // Say what was hidden as a possible name, so a wrongly hidden word (an item, a patrol) is visible, not silent.
  if (masking.hidden && masking.hidden.length) {
    const n = document.createElement('div'); n.className = 'tag';
    n.textContent = `Hidden from the AI as possible names: ${masking.hidden.map((h) => `"${h.original}"`).join(', ')}. If one of these is not a person, rephrase it (for example add "merit badge" or "patrol" after it).`;
    $('log').appendChild(n);
  }
  $('input').value = '';
  let histLeft = state.agentHist.length; // earlier-chat messages at the front, which may be trimmed
  let usedTroop = false;
  const steps = []; // what the agent tried, shown if it cannot finish
  const declined = 'The leader declined to open Scoutbook Plus, so the unit records are not available.';
  const v3 = state.cfg.agentVersion === 'v3' ? { tools: null } : null;

  // Near the server's limits (80 messages, 140,000 characters)? The leader decides: new chat, or leave out the
  // earliest earlier-chat turns. Nothing is dropped without asking. The current question is never cut.
  async function beforeRound(messages, round) {
    setBusy(true, round ? 'Thinking it through…' : 'Thinking…');
    const size = (ms) => ms.reduce((a, x) => a + String(x.content || '').length + 200, 0);
    const tooBig = () => messages.length > 76 || size(messages) > 120000;
    if (!tooBig()) return null;
    if (histLeft <= 0) { addBot('This question needed more back-and-forth than ScouterBot can send at once. Please ask it in smaller parts (for example one rank or one Scout at a time).', [], 'agent'); return { stop: 'too big' }; }
    setBusy(false);
    const choice = await askLongChat();
    if (choice === 'new') { newChat(); $('input').value = text; showNotice('Started a new chat. Your question is back in the box: press Send to ask it again.'); return { stop: 'new chat' }; }
    while (histLeft > 0 && tooBig()) { messages = messages.slice(2); histLeft -= 2; }
    setBusy(true, 'Thinking…');
    return { messages };
  }

  async function runTool(call, a) {
    // Agent v3 (Settings, testing): purpose-built tools computed here; results kept whole for the leader's tables.
    if (v3 && V3_UNIT_TOOLS.has(call.name)) {
      setBusy(false);
      const lib = await unitLibrary(text);
      if (!lib) return declined;
      if (!v3.tools) v3.tools = unitTools3(lib);
      usedTroop = true;
      setBusy(true, 'Checking your unit’s records…');
      return v3.tools.run(call.name, a) ?? 'Unknown tool.';
    }
    if (call.name === 'query_unit_data_checked' || call.name === 'query_unit_data') {
      setBusy(false);
      const lib = await unitLibrary(text);
      if (!lib) return declined;
      usedTroop = true;
      setBusy(true, call.name === 'query_unit_data_checked' ? 'Checking your unit’s records two ways…' : 'Checking your unit’s records…');
      const content = unitLibraryTool(lib, call.name, a);
      if (call.name === 'query_unit_data_checked') steps.push(`  → ${show(content.split('\n')[0])}`);
      return content;
    }
    if (call.name === 'get_requirement_records') {
      setBusy(false);
      if (!(await askTroopConsent())) return 'The leader declined to open Scoutbook Plus, so the records are not available.';
      setBusy(true, 'Looking up requirement records…');
      const adv = await troopData(false);
      usedTroop = true;
      return itemRecords(adv.model, adv.dg.codeOf, String(a.item || ''), /^S\d{1,3}$/.test(String(a.scout || '')) ? String(a.scout) : null);
    }
    if (call.name === 'get_troop_advancement') {
      setBusy(false);
      if (!(await askTroopConsent())) return 'The leader declined to open Scoutbook Plus, so the records are not available.';
      setBusy(true, state.adv && Date.now() - state.adv.pulledAt.getTime() < ADV_TTL_MS ? 'Reading your troop’s records…' : 'Getting your troop’s advancement from Scoutbook Plus…');
      const adv = await troopData(/\b(refresh|re-?pull|latest|up[\s-]?to[\s-]?date)\b/i.test(text));
      usedTroop = true;
      // Names the question mentioned before the roster was loaded ("Person 1") -> their Scout codes.
      const links = [];
      for (let n = 1; n <= 9; n++) {
        const name = masking.restore(`Person ${n}`);
        if (name === `Person ${n}`) break;
        const f = findScout(adv.model, name);
        if (f && f.scout) links.push(`Person ${n} = ${adv.dg.codeOf.get(f.scout)}`);
        else if (f && f.ambiguous) links.push(`Person ${n} = one of ${f.ambiguous.map((s) => adv.dg.codeOf.get(s)).join(', ')}`);
      }
      return (links.length ? `In the leader's question: ${links.join('; ')}.\n` : '') + adv.dg.digest;
    }
    if (call.name === 'read_current_page') {
      try {
        const raw = await readPage();
        if (beginPageRead(ctx, raw).reset) showNotice('New page: names were re-aliased.');
        let page;
        const build = () => { page = buildPagePayload(raw, ctx.session, { question: masking.masked, extraNames: allExtra() }).page; const body = { page }; return { body, flags: scanBody(body) }; };
        setBusy(false);
        return (await confirmPreview(build, (t) => addSessionNames(ctx, [t]))) ? JSON.stringify(page) : 'The leader chose not to share the page.';
      } catch (e) { return e instanceof ApiError ? e.message : 'The page could not be read.'; }
    }
    return 'Unknown tool.';
  }

  const out = await runAgentLoop({
    post: (body) => agent(state.cfg.backendUrl, { installId: state.cfg.installId, ...body }, { version: state.cfg.agentVersion }),
    messages: [...state.agentHist, { role: 'user', content: masking.masked }],
    runTool,
    beforeRound,
    onRound: (res, step) => { if (typeof res.remainingToday === 'number') setRemaining(res.remainingToday); steps.push(...describeRound(step.added, show)); },
  });
  if (out.stopped) return;
  if (!out.exhausted) {
    // v3: [[result n]] markers become tables drawn from the records (codes here; show() restores names on screen).
    if (v3 && v3.tools) out.reply = v3.tools.place(out.reply);
    state.agentHist = [...state.agentHist, { role: 'user', content: masking.masked }, { role: 'assistant', content: out.reply }].slice(-8);
    const note = usedTroop && state.adv ? `\n\n_Used Scoutbook Plus data pulled ${state.adv.pulledAt.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}; Scouts' names were replaced with codes before the AI saw it._` : '';
    addFeedback(addBot(show(out.reply) + note, out.sources, 'agent'), 'agent', out.sources);
    return;
  }
  // Never a silent failure: show what was tried, so the leader (and the developer) can see where it went wrong.
  addBot(`I could not finish working that out in ${AGENT_ROUNDS} steps, so I am not going to guess. Here is what I tried:\n\n${steps.map((s) => (s.startsWith('  →') ? `   ${s.trim()}` : `- ${s}`)).join('\n') || '- (nothing completed)'}\n\nTry asking it in a narrower way (one badge, one rank or one Scout), or tell me which reading you meant.`, [], 'agent');
}

async function send(text) {
  const ctx = state.ctx;
  showError(''); showNotice('');
  setBusy(true);
  try {
    // 1) The LLM interprets the question (names hidden). 2) If the server can't be reached, the built-in patterns decide.
    try { return await askAgent(text); }
    catch (e) {
      if (e instanceof PullError || e instanceof ExportFormatError) throw e;
      if (e instanceof ApiError && (e.code === 'rate_limited' || e.code === 'bad_request')) throw e;
      // Agent unavailable (network or model): fall back to the routed path below, and say why (no silent switch).
      $('log').lastElementChild?.remove();
      const why = e instanceof ApiError ? `${e.code}: ${e.message}` : `${(e && e.name) || 'Error'}: ${String((e && e.message) || e).slice(0, 160)}`;
      console.warn('[ScouterBot] agent failed, using the basic path:', why);
      showNotice(`The AI agent could not answer this one (${why}). ScouterBot used its basic question path instead.`);
    }
    const llm = await interpretQuestion(text);
    let mode;
    if (llm) {
      if (llm.kind === 'troop') return await answerTroop(text, llm.run, llm.need || null);
      if (llm.kind === 'clarify') { addUser(text); $('input').value = ''; addBot(llm.question, [], 'troop'); return; }
      mode = llm.kind === 'page' ? 'page' : llm.kind === 'ideas' ? 'program_ideas' : 'policy';
    } else {
      const route = routeQuestion(text);
      if (route.kind === 'troop') return await answerTroop(text, route.intent);
      mode = route.kind === 'page' ? 'page' : 'auto';
    }
    let raw = null;
    if (mode === 'page') {
      raw = await readPage();
      // a different page starts a fresh alias session; history holds aliases, so it is cleared with it
      if (beginPageRead(ctx, raw).reset) showNotice('New page: names were re-aliased and the earlier chat history was cleared so aliases are never reused for a different person.');
    }
    // typed message (all modes): known names replaced; unknown name-like words block until the user decides
    const chk = checkTypedMessage(ctx, text, state.cfg.extraNames);
    let choice = 'asis';
    if (chk.candidates.length) {
      setBusy(false);
      choice = await askAboutMessage(chk.candidates);
      if (choice === 'edit') return;
      setBusy(true);
    }
    const msg = finalizeMessage(ctx, text, choice, state.cfg.extraNames);
    let body;
    if (mode === 'page') {
      const build = () => {
        const p = buildPagePayload(raw, ctx.session, { question: msg, extraNames: allExtra() });
        const b = buildRedactedBody({ installId: state.cfg.installId, message: p.message, history: ctx.history, mode, page: p.page, session: ctx.session });
        body = b;
        return { body: b, flags: scanBody(b) };
      };
      setBusy(false);
      const ok = await confirmPreview(build, (t) => addSessionNames(ctx, [t]));
      if (!ok) return;
      setBusy(true);
    } else {
      body = buildRedactedBody({ installId: state.cfg.installId, message: msg, history: ctx.history, mode, session: ctx.session });
    }
    addUser(text);
    $('input').value = '';
    const data = await chat({ baseUrl: state.cfg.backendUrl, body });
    ctx.history.push({ role: 'user', content: body.message }, { role: 'assistant', content: String(data.reply || '') });
    ctx.history = ctx.history.slice(-12);
    const srcs = Array.isArray(data.sources) ? data.sources : [];
    addFeedback(addBot(String(data.reply || ''), srcs, data.mode), data.mode, srcs);
    if (typeof data.remainingToday === 'number') setRemaining(data.remainingToday);
  } catch (e) {
    showError(describeError(e));
    if (e instanceof ApiError && e.code === 'rate_limited') setRemaining(0);
  } finally {
    setBusy(false);
  }
}

function newChat() {
  resetContext(state.ctx); // alias map, history and session names are dropped together
  state.lastAsk = null;
  state.troopHist = [];
  state.agentHist = [];
  if (state.lib) { state.lib.close(); state.lib = null; } // the session library is destroyed with the chat
  $('log').textContent = '';
  showError(''); showNotice('');
}

async function init() {
  state.cfg = await getConfig();
  $('setup-url').value = '';
  $('form-setup').addEventListener('submit', connectHandler($('setup-url'), $('setup-msg'), () => setTimeout(() => show('chat'), 600)));
  $('form-backend').addEventListener('submit', connectHandler($('set-url'), $('set-msg'), () => {}));
  $('form-names').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const names = $('set-names').value.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
    await setExtraNames(names);
    state.cfg.extraNames = names;
    resetContext(state.ctx); // aliases are re-assigned, so the history (which contains old aliases) must go
    showNotice('Names saved. The alias session was reset and the chat history cleared.');
  });
  $('btn-settings').addEventListener('click', () => { $('set-url').value = state.cfg.backendUrl; $('set-names').value = state.cfg.extraNames.join('\n'); $('set-agent-v3').checked = state.cfg.agentVersion === 'v3'; setMsg($('set-msg'), ''); show('settings'); });
  $('set-reports').addEventListener('change', async (ev) => { const files = [...ev.target.files]; ev.target.value = ''; await addReports(files); });
  $('set-agent-v3').addEventListener('change', async (ev) => {
    state.cfg.agentVersion = ev.target.checked ? 'v3' : 'v2';
    await setAgentVersion(state.cfg.agentVersion);
    newChat(); // a conversation never mixes the two agents
  });
  $('btn-back').addEventListener('click', () => show(state.cfg.backendUrl ? 'chat' : 'setup'));
  $('btn-new').addEventListener('click', newChat);
  $('form-chat').addEventListener('submit', (ev) => {
    ev.preventDefault();
    const t = $('input').value.trim();
    if (t && !state.busy) { $('typed-note').classList.add('collapsed'); send(t); }
  });
  // The note about names shrinks to one line after the first question (it took space under every answer); a click opens it.
  $('typed-note').title = 'Click to show or hide the full note';
  $('typed-note').addEventListener('click', () => $('typed-note').classList.toggle('collapsed'));
  $('input').addEventListener('keydown', (ev) => { if (ev.key === 'Enter' && !ev.shiftKey && !ev.isComposing) { ev.preventDefault(); $('form-chat').requestSubmit(); } });
  show(state.cfg.backendUrl ? 'chat' : 'setup');
}
init();
