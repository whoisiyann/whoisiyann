#!/usr/bin/env node
// profile/preview.mjs — tiny local preview server (no dependencies).
// Serves a page that shows the generated README at GitHub's README column width
// in light and dark, using the light/dark variants of every card.

import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const PORT = Number(process.env.PORT) || 4173;
const HOST = process.env.HOST || '127.0.0.1';
const GITHUB_README_WIDTH = 888; // GitHub's README column (px) at desktop width

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ttf': 'font/ttf',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
};

// Turn every <picture> into a plain <img> for one forced theme:
// - two <source>s (dark + light): pick the one for the theme
// - one dark <source> + light fallback <img>: dark uses the source, light the fallback
// - no <source> (banner): keep the <img> as is
function forceTheme(html, theme) {
  return html.replace(/<picture>([\s\S]*?)<\/picture>/g, (match, inner) => {
    const img = inner.match(/<img\b([^>]*?)\/?>/);
    if (!img) return match;
    const fallback = (img[1].match(/\ssrc="([^"]+)"/) || [])[1] || '';
    const sources = [
      ...inner.matchAll(
        /<source\s+media="\(prefers-color-scheme:\s*(dark|light)\)"\s+srcset="([^"]+)"\s*\/?>/g,
      ),
    ];
    const picked = sources.find(([, scheme]) => scheme === theme);
    const src = sources.length === 0 ? fallback : picked ? picked[2] : theme === 'light' ? fallback : '';
    if (!src) return match;
    const rest = img[1].replace(/\ssrc="[^"]+"/, '').trimEnd();
    return `<img src="${src}"${rest ? ` ${rest}` : ''} />`;
  });
}

const escapeHtml = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

const PAGE_CSS = `
@font-face{font-family:"Geist Mono";src:url("/profile/fonts/GeistMono-Medium.ttf") format("truetype");font-display:swap}
@font-face{font-family:"Geist Pixel";src:url("/profile/fonts/GeistPixel-Square.ttf") format("truetype");font-display:swap}
:root{
  --bg:#FFFFFF;--ink:#0A0A0A;--g50:#FAFAFA;--g100:#F5F5F5;--g200:#E9E9E9;--g300:#D4D4D4;--g400:#A3A3A3;--g500:#737373;
  --mono:"Geist Mono",ui-monospace,SFMono-Regular,Menlo,monospace;
  --pixel:"Geist Pixel","Geist Mono",ui-monospace,monospace;
}
*{box-sizing:border-box}
html{background:var(--bg);color:var(--ink)}
body{margin:0;font-family:var(--mono);font-size:13px;line-height:1.6;-webkit-font-smoothing:antialiased}
#w888,#w380{position:absolute;opacity:0;pointer-events:none}
.page{--col:888px;position:relative;overflow:hidden;padding:0 24px 80px}
.page::before{content:"";position:absolute;inset:0;pointer-events:none;background-image:radial-gradient(var(--ink) 1px,transparent 1.2px);background-size:9px 9px;opacity:.28;-webkit-mask-image:radial-gradient(620px 340px at 88% 0%,#000 0%,transparent 72%);mask-image:radial-gradient(620px 340px at 88% 0%,#000 0%,transparent 72%)}
.wrap{max-width:1000px;margin:0 auto;position:relative}
.top{padding:44px 0 28px}
.micro{font-size:10px;letter-spacing:2.2px;text-transform:uppercase;color:var(--g500)}
h1{font-family:var(--pixel);font-weight:400;font-size:48px;line-height:1;letter-spacing:-.01em;margin:18px 0 14px}
.sub{margin:0;color:var(--g500);max-width:60ch}
.controls{display:flex;flex-wrap:wrap;align-items:center;gap:10px 18px;margin-top:24px;padding-top:16px;border-top:1px solid var(--g200)}
.controls input{position:absolute;opacity:0;pointer-events:none}
.controls label{cursor:pointer;font-size:10px;letter-spacing:1.6px;text-transform:uppercase;color:var(--g500);padding:3px 10px;border:1px solid var(--g300);border-radius:999px;transition:color .2s,border-color .2s}
.controls label:hover{color:var(--ink);border-color:var(--ink)}
#w888:checked ~ .page label[for="w888"],#w380:checked ~ .page label[for="w380"]{background:var(--ink);color:var(--bg);border-color:var(--ink)}
#w380:checked ~ .page{--col:380px}
.controls .reload{margin-left:auto;font-size:10px;letter-spacing:1.6px;text-transform:uppercase;color:var(--g500);text-decoration:none;border-bottom:1px solid color-mix(in srgb,var(--ink) 25%,transparent);padding-bottom:2px}
.controls .reload:hover{color:var(--ink);border-bottom-color:var(--ink)}
section{margin-top:40px}
.sec{display:flex;align-items:center;gap:14px;margin-bottom:14px}
.sec .line{flex:1;height:1px;background:var(--g200)}
.sec .num{font-family:var(--pixel);font-size:14px;letter-spacing:0;color:var(--g500)}
.frame{border:1px solid var(--g200);border-radius:16px;padding:24px 0;transition:background .4s ease}
.frame.light{background:#FFFFFF}
.frame.dark{background:#0D1117}
.gh{width:min(var(--col),100%);margin:0 auto;padding:0 16px;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","Noto Sans",Helvetica,Arial,sans-serif;font-size:16px;line-height:1.5;transition:width .35s cubic-bezier(.16,1,.3,1)}
.frame.light .gh{color:#1F2328}
.frame.dark .gh{color:#E6EDF3}
.gh > :first-child{margin-top:0}
.gh > :last-child{margin-bottom:0}
.gh div[align="center"]{text-align:center}
.gh picture{display:inline}
.gh img{max-width:100%;border-style:none;vertical-align:middle}
.gh p{margin:0 0 16px}
.gh hr{border:0;border-top:1px solid var(--g200);margin:24px 0}
.gh .meta{font-family:var(--mono);font-size:10px;letter-spacing:1.6px;text-transform:uppercase;color:var(--g500);margin:0 0 12px}
.foot{margin-top:44px;padding-top:16px;border-top:1px solid var(--g200);display:flex;justify-content:space-between;gap:16px;flex-wrap:wrap}
code{font-family:var(--mono);font-size:11px;background:var(--g100);border:1px solid var(--g200);border-radius:6px;padding:1px 6px}
@media (prefers-reduced-motion:reduce){*{transition:none!important}}
`;

function renderPage(readme, narrow = false) {
  const light = forceTheme(readme, 'light');
  const dark = forceTheme(readme, 'dark');
  const w888 = narrow ? '' : ' checked';
  const w380 = narrow ? ' checked' : '';
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>profile readme — local preview</title>
<style>${PAGE_CSS}</style>
</head>
<body>
<input type="radio" name="w" id="w888"${w888}>
<input type="radio" name="w" id="w380"${w380}>
<div class="page">
  <div class="wrap">
    <header class="top">
      <div class="micro">Local preview — not committed</div>
      <h1>profile readme</h1>
      <p class="sub">The generated README at GitHub's README column width (${GITHUB_README_WIDTH}px), with every picture forced to its light or dark variant. Switch width to check how the stats cards wrap.</p>
      <div class="controls">
        <span class="micro">Width</span>
        <label for="w888" onclick="history.replaceState(null,'','/')">${GITHUB_README_WIDTH} — github readme</label>
        <label for="w380" onclick="history.replaceState(null,'','/?w=380')">380 — narrow</label>
        <a class="reload" href="/">reload ↻</a>
      </div>
    </header>

    <section>
      <div class="sec"><span class="num">01</span><span class="micro">light</span><span class="line"></span><span class="micro">prefers-color-scheme: light</span></div>
      <div class="frame light">
        <article class="gh">
${light}
        </article>
      </div>
    </section>

    <section>
      <div class="sec"><span class="num">02</span><span class="micro">dark</span><span class="line"></span><span class="micro">prefers-color-scheme: dark</span></div>
      <div class="frame dark">
        <article class="gh">
${dark}
        </article>
      </div>
    </section>

    <div class="foot">
      <span class="micro">Served from <code>README.md</code> + <code>profile/cards/</code></span>
      <span class="micro">Edit <code>profile/config.json</code>, run <code>npm run render</code>, then reload</span>
    </div>
  </div>
</div>
</body>
</html>`;
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    if (url.pathname === '/' || url.pathname === '/index.html') {
      const readme = await fs.readFile(path.join(ROOT, 'README.md'), 'utf8');
      const narrow = url.searchParams.get('w') === '380';
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(renderPage(readme, narrow));
      return;
    }
    // static files from the repo root only
    const relPath = decodeURIComponent(url.pathname).replace(/^\/+/, '');
    const filePath = path.resolve(ROOT, relPath);
    if (filePath !== ROOT && !filePath.startsWith(ROOT + path.sep)) {
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Forbidden');
      return;
    }
    const data = await fs.readFile(filePath);
    const type = MIME[path.extname(filePath).toLowerCase()] || 'application/octet-stream';
    res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-store' });
    res.end(data);
  } catch (error) {
    const code = error.code === 'ENOENT' || error.code === 'EISDIR' ? 404 : 500;
    res.writeHead(code, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end(code === 404 ? 'Not found' : `Preview error: ${escapeHtml(error.message)}`);
  }
});

server.listen(PORT, HOST, () => {
  console.log(`preview: http://localhost:${PORT}/`);
  console.log('preview: showing README.md at GitHub README width in light and dark (Ctrl+C to stop)');
});
