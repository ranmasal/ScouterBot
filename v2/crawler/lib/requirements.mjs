// Official requirement text as two extra source types:
//  - "rankapi": Scouts BSA rank requirements from Scouting America's public advancement data (the same definitions
//    Scoutbook Plus shows). Newest version of each rank.
//  - "mbpages": merit badge requirements from each badge's scouting.org page (the list of current badges comes from
//    the same public advancement data). "Resources" links are dropped: they are not requirement text.
// One chunk per numbered requirement, with its lettered parts, so "Tenderfoot 5a" retrieves "Tenderfoot requirement 5".
import * as cheerio from 'cheerio';

const clean = (s) => String(s ?? '').replace(/ /g, ' ').replace(/[ \t\r\f\v]+/g, ' ').replace(/\s*\n\s*/g, '\n').trim();
const json = (buf) => JSON.parse(buf.toString('utf8'));

/** "5a" -> "5", "10" -> "10", "" -> "" */
export const topNumber = (n) => (/^(\d{1,2})/.exec(String(n ?? '').trim()) || [])[1] || '';

/** Pick the newest version: latest version year, then highest versionId. */
export function newestVersion(entries) {
  return [...entries].sort((a, b) => String(b.version).localeCompare(String(a.version)) || Number(b.versionId) - Number(a.versionId))[0];
}

/** Rank requirements JSON -> [{number, paras}] grouped by top-level number, in sortOrder. */
export function groupRankRequirements(reqs) {
  const sorted = [...reqs].sort((a, b) => String(a.sortOrder).localeCompare(String(b.sortOrder), undefined, { numeric: true }));
  const groups = new Map();
  for (const r of sorted) {
    const num = String(r.requirementNumber || r.listNumber || '').trim().replace(/\.$/, '');
    const text = clean(r.name);
    if (!text) continue;
    const top = topNumber(num) || num || 'Other';
    if (!groups.has(top)) groups.set(top, []);
    groups.get(top).push(num ? `${num}. ${text}` : text);
  }
  return [...groups].map(([number, paras]) => ({ number, paras }));
}

export async function buildRankApi(src, { loader, builder, log, warnings }) {
  const base = src.api.replace(/\/+$/, '');
  const programs = src.programs || ['Scouts BSA'];
  const listBuf = await loader.get(`${base}/ranks?status=active`, 'json');
  if (!listBuf) throw new Error(`Rank list not found at ${base}/ranks`);
  const all = (json(listBuf).ranks || []).filter((r) => programs.includes(r.program));
  const byRank = new Map();
  for (const r of all) (byRank.get(r.id) || byRank.set(r.id, []).get(r.id)).push(r);
  let pages = 1;
  const order = [...byRank.values()].map(newestVersion).sort((a, b) => Number(a.level ?? a.id) - Number(b.level ?? b.id));
  for (const rank of order) {
    const url = `${base}/v2/ranks/${rank.id}/requirements?versionId=${rank.versionId}`;
    log(`  fetching ${rank.name} requirements (${rank.version})`);
    const buf = await loader.get(url, 'json');
    if (!buf) { warnings.push(`no requirements for ${rank.name} (${url})`); continue; }
    pages++;
    const reqs = json(buf).requirements || [];
    const name = rank.name.replace(/\s+Scout$/, '') === 'Scout' ? 'Scout' : rank.name.replace(/\s+Scout$/, '');
    for (const g of groupRankRequirements(reqs)) {
      builder.add({ section: `${name} rank (${rank.version} requirements) › Requirement ${g.number}`, url: src.citeUrl, paras: g.paras });
    }
    const footer = clean(cheerio.load(`<div>${rank.footer || ''}</div>`).text());
    if (footer) builder.add({ section: `${name} rank (${rank.version} requirements) › Notes`, url: src.citeUrl, paras: [footer] });
  }
  return pages;
}

/** "Citizenship in the Nation" -> "citizenship-in-the-nation" */
export const badgeSlug = (name) => String(name).toLowerCase().replace(/&/g, 'and').replace(/['’.]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

/** Page addresses to try, in order: "Artificial Intelligence (AI)" -> artificial-intelligence-ai, artificial-intelligence;
 *  "Fish and Wildlife Management" -> ..., fish-wildlife-management. */
export function badgeSlugCandidates(name) {
  const noParen = String(name).replace(/\s*\([^)]*\)\s*/g, ' ').trim();
  const c = [badgeSlug(name), badgeSlug(noParen)];
  c.push(c[1].replace(/-and-/g, '-'));
  return [...new Set(c)];
}

/** Requirement text only: drop "Resource(s):" link lists, join the lines of one item. */
const stripResources = (t) => {
  const r = String(t).search(/\bResources?:/);
  return (r >= 0 ? String(t).slice(0, r) : String(t)).replace(/\s+/g, ' ').trim();
};

function itemText($, el) {
  const c = $(el).clone();
  c.find('ul, ol').remove();
  return stripResources(c.text());
}

/** scouting.org merit badge page HTML -> [{number, paras}] */
export function parseBadgePage(html) {
  const $ = cheerio.load(html);
  const out = [];
  $('.mb-requirement-item').each((_, item) => {
    const parent = $(item).children('.mb-requirement-parent').first();
    const num = clean(parent.find('.mb-requirement-listnumber').first().text()).replace(/\.$/, '');
    const head = stripResources(parent.clone().find('.mb-requirement-listnumber').remove().end().text());
    if (!num || !/^\d{1,2}[a-z]?$/i.test(num)) return; // skips the pamphlet NOTE and other unnumbered blocks
    const paras = [`${num}. ${head}`];
    const walk = (list, prefix, depth) => {
      list.children('li').each((__, li) => {
        const t = itemText($, li);
        if (t) paras.push(`${'  '.repeat(depth)}${prefix}${t}`);
        $(li).children('ul, ol').each((___, sub) => walk($(sub), prefix, depth + 1));
      });
    };
    $(item).children('ul, ol').each((__, l) => walk($(l), `${num}`, 0));
    out.push({ number: num, paras });
  });
  return out;
}

export async function buildMeritBadgePages(src, { loader, builder, log, warnings }) {
  const base = src.api.replace(/\/+$/, '');
  const listBuf = await loader.get(`${base}/meritBadges`, 'json');
  if (!listBuf) throw new Error(`Merit badge list not found at ${base}/meritBadges`);
  const badges = (json(listBuf).meritBadges || [])
    .filter((b) => !String(b.dateDiscontinued || '').trim())
    .sort((a, b) => a.name.localeCompare(b.name));
  const only = src.only ? new Set(src.only.map((s) => s.toLowerCase())) : null;
  let pages = 1;
  for (const b of badges) {
    if (only && !only.has(b.name.toLowerCase())) continue;
    let url = null, buf = null;
    for (const slug of badgeSlugCandidates(b.name)) {
      url = src.pagePattern.replace('{slug}', slug);
      log(`  fetching ${b.name}`);
      buf = await loader.get(url, 'html');
      if (buf) break;
    }
    if (!buf) { warnings.push(`no scouting.org page for ${b.name} (tried ${badgeSlugCandidates(b.name).join(', ')})`); continue; }
    pages++;
    const reqs = parseBadgePage(buf.toString('utf8'));
    if (!reqs.length) { warnings.push(`no requirements found on ${url}`); continue; }
    const eagle = /^true$/i.test(String(b.eagleRequired)) ? ' (Eagle-required)' : '';
    for (const r of reqs) builder.add({ section: `${b.name} merit badge${eagle} › Requirement ${r.number}`, url, paras: r.paras });
  }
  return pages;
}

//  - "awardapi": requirements of Scouts BSA youth awards (Totin' Chip, National Outdoor Achievement Awards, World
//    Conservation, Eagle Palms...) from the same public advancement data. One chunk per award.
const NOT_YOUTH_AWARD = /council|district|lodge|cub scout|webelos|\blion\b|tiger|venturing|venturer|sea scout|adult|scouter|leader|volunteer|unit award|journey to excellence|most connected|retired/i;
export async function buildAwardApi(src, { loader, builder, log, warnings }) {
  const base = src.api.replace(/\/+$/, '');
  const listBuf = await loader.get(`${base}/awards`, 'json');
  if (!listBuf) throw new Error(`Award list not found at ${base}/awards`);
  const today = new Date().toISOString().slice(0, 10);
  const awards = (json(listBuf).awards || []).filter((a) => a.adultAward !== 'True' && ['Scouts BSA', 'All'].includes(a.program)
    && (!a.expiredDate || a.expiredDate > today) && !NOT_YOUTH_AWARD.test(a.name || ''));
  let pages = 1;
  for (const a of awards) {
    const buf = await loader.get(`${base}/awards/${a.id}/requirements`, 'json');
    if (!buf) { warnings.push(`no requirements for ${a.name}`); continue; }
    pages++;
    const j = json(buf);
    const reqs = (j.requirements || []).filter((r) => clean(r.name));
    if (!reqs.length) continue;
    log(`  ${a.name}: ${reqs.length} requirement lines`);
    const paras = groupRankRequirements(reqs).flatMap((g) => g.paras);
    builder.add({ section: `${a.name} award (${j.version || 'current'} requirements)`, url: src.citeUrl, paras });
  }
  return pages;
}
