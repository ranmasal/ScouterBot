import { PDFDocument, StandardFonts } from 'pdf-lib';

const NOISE_NAV = Array.from({ length: 400 }, (_, i) => `<li><a href="/menu/${i}">Mega menu item ${i}</a></li>`).join('');

export function gssHtml({ title = 'Camping', topics = [], extraNoise = true } = {}) {
  const body = topics
    .map((t) => {
      const subs = (t.subs || [])
        .map((s) => `<h3 id="${s.id || ''}">${s.title}</h3>${s.html}`)
        .join('');
      return `<h2 id="${t.id || ''}">${t.title}</h2>${t.html || ''}${subs}`;
    })
    .join('\n');
  return `<!doctype html><html><head><title>${title} | Scouting America</title>
<script>var x = "SHOULD NOT APPEAR SCRIPT";</script><style>.a{color:red}</style></head>
<body>
<a href="#main" class="skip-link">Skip to main content</a>
<header class="site-header"><div class="mega-menu"><h2>Programs MENU HEADING</h2><ul>${extraNoise ? NOISE_NAV : ''}</ul></div>
<div class="search-box"><h1>Site Logo H1</h1></div></header>
<nav aria-label="Primary"><ul><li>Primary Nav Link</li></ul></nav>
<div class="breadcrumb">Home / Health and Safety / ${title}</div>
<div id="chat-widget" class="chatbot">Chat with us! CHAT WIDGET</div>
<main id="main"><article>
<h1>${title}</h1>
${body}
<p>Back to top</p>
</article></main>
<aside class="sidebar"><h2>Related SIDEBAR</h2><p>Sidebar promo</p></aside>
<footer><h2>Footer FOOTER HEADING</h2><ul>${extraNoise ? NOISE_NAV : ''}</ul><p>Copyright Scouting America FOOTER</p></footer>
<script>window.chat = "SCRIPT TWO";</script>
</body></html>`;
}

export const tocHtml = `<html><body><main><h1>Table of Contents</h1><ul>
<li><a href="/gss/gss07/#a">Lightning Risk Reduction</a></li>
<li><a href="/gss/gss07/#b">Tent Camping</a></li></ul></main></body></html>`;

/** pages: array of {header?, footer?, lines: [string | {text, x?, size?}], sidebar?: string[] } */
export async function makePdf(pages) {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (const p of pages) {
    const page = doc.addPage([612, 792]);
    if (p.header) page.drawText(p.header, { x: p.headerX ?? 50, y: 760, size: 9, font });
    if (p.footer) page.drawText(p.footer, { x: 50, y: 30, size: 9, font });
    let y = 720;
    for (const l of p.lines) {
      const t = typeof l === 'string' ? l : l.text;
      page.drawText(t, { x: 50, y, size: 11, font });
      y -= typeof l === 'object' && l.gap ? l.gap : 15;
    }
    let sy = 720;
    for (const s of p.sidebar || []) {
      page.drawText(s, { x: 430, y: sy, size: 10, font });
      sy -= 14;
    }
  }
  return Buffer.from(await doc.save());
}

export const longText = (n, word = 'lorem') => Array.from({ length: n }, (_, i) => `Sentence number ${i} about ${word} safety in the program.`).join(' ');
