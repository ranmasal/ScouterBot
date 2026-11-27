// Preview dialog content. Renders the EXACT request body (nothing hidden, nothing redacted for display) and
// highlights residual-risk items; clicking one asks the caller to treat it as a name.
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export function renderPreview(doc, pre, body, flagged = [], onFlag = () => {}) {
  const json = JSON.stringify(body, null, 2);
  pre.textContent = '';
  const items = [...new Set(flagged)].filter((f) => f && f.length >= 2).sort((a, b) => b.length - a.length);
  if (!items.length) { pre.textContent = json; return { json, marks: 0 }; }
  const re = new RegExp(`(?<![\\p{L}\\p{N}])(?:${items.map(esc).join('|')})(?![\\p{L}\\p{N}])`, 'gu');
  let last = 0, marks = 0;
  for (const m of json.matchAll(re)) {
    if (m.index > last) pre.appendChild(doc.createTextNode(json.slice(last, m.index)));
    const mark = doc.createElement('mark');
    mark.className = 'flag';
    mark.tabIndex = 0;
    mark.setAttribute('role', 'button');
    mark.title = 'possible name — click to treat as a name';
    mark.textContent = m[0];
    const fire = () => onFlag(m[0]);
    mark.addEventListener('click', fire);
    mark.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fire(); } });
    pre.appendChild(mark);
    last = m.index + m[0].length; marks++;
  }
  if (last < json.length) pre.appendChild(doc.createTextNode(json.slice(last)));
  return { json, marks };
}
