#!/usr/bin/env node
// profile/render.mjs
// Draws every profile card twice (light + dark) into profile/cards/.
// Pass --write-readme to replace the custom README with the card layout.
// Styling follows the bryl-minimal design language: monochrome,
// typography first, tiny tracked uppercase mono labels, hairline borders,
// soft large-radius cards, a subtle halftone dot texture.
//
// Everything you might want to change lives in profile/config.json.

import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import subsetFont from 'subset-font';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const CARDS_DIR = path.join(HERE, 'cards');
const DATA_FILE = path.join(HERE, 'data', 'github.json');
const FONT_MONO = path.join(HERE, 'fonts', 'GeistMono-Medium.ttf');
const FONT_PIXEL = path.join(HERE, 'fonts', 'GeistPixel-Square.ttf');

const config = JSON.parse(await fs.readFile(path.join(HERE, 'config.json'), 'utf8'));
const W = Number(config.cards?.width) || 1280;
const HEADER_H = Number(config.cards?.headerHeight) || 420;
const ACTIVITY_H = Number(config.cards?.activityHeight) || 440;
const STATS_H = Number(config.cards?.statsHeight) || 404;
const FOOTER_H = Number(config.cards?.footerHeight) || 220;
const PORTFOLIO_H = Number(config.cards?.portfolioHeight) || 810;
const PORTFOLIO_IMG = { x: 48, y: 96, w: 1184, h: 666, r: 14 };
const T = Number(config.cards?.loopSeconds) || 12;

const USERNAME = String(config.username || '').trim();
const NAME = String(config.name || '').trim();
const ROLE = String(config.role || '').trim();
const LOCATION = String(config.location || '').trim();

// ---------------------------------------------------------------------------
// palette (bryl-minimal, light / dark)
// ---------------------------------------------------------------------------

const THEMES = {
  light: {
    name: 'light',
    bg: '#FFFFFF',
    border: '#E9E9E9',
    ink: '#0A0A0A',
    secondary: '#737373',
    muted: '#A3A3A3',
    levels: ['#F5F5F5', '#D4D4D4', '#A3A3A3', '#525252', '#0A0A0A'],
  },
  dark: {
    name: 'dark',
    bg: '#0C0C0F',
    border: '#2A2A30',
    ink: '#F4F4F5',
    secondary: '#A0A0A8',
    muted: '#8A8A92',
    levels: ['#1E1E22', '#3A3A42', '#66666E', '#A0A0A8', '#F4F4F5'],
  },
};

// Seven shades for the portrait squares. Light: highlight -> black.
// Dark: the mapping is inverted so black hair turns bright against the card.
const PORTRAIT_SHADES = {
  light: ['#D4D4D4', '#ABABAB', '#848484', '#626262', '#424242', '#262626', '#0A0A0A'],
  dark: ['#2E2E34', '#44444C', '#5E5E66', '#7A7A82', '#98989F', '#BCBCC2', '#F4F4F5'],
};
const PORTRAIT_TONE = {
  light: { gamma: 0.7, lo: 0.035, hi: 0.98 },
  dark: { gamma: 0.66, lo: 0.02, hi: 0.97 },
};

const CARD_RADIUS = 16;
const LABEL_TRACK = 2.2; // wide tracking for tiny uppercase mono labels

// ---------------------------------------------------------------------------
// small helpers
// ---------------------------------------------------------------------------

const n = (v) => {
  const r = Math.round(v * 100) / 100;
  return Object.is(r, -0) ? '0' : String(r);
};
const esc = (s) =>
  String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const pct = (sec) => `${n((Math.max(0, Math.min(T, sec)) / T) * 100)}%`;
const fmtInt = (v) => new Intl.NumberFormat('en-US').format(v);

function keyframes(name, frames) {
  return `@keyframes ${name}{${frames.map(([t, d]) => `${pct(t)}{${d}}`).join('')}}`;
}

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function hashString(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

// ---------------------------------------------------------------------------
// fonts: embedded per card as base64 woff2, subset to the glyphs that card uses
// ---------------------------------------------------------------------------

const FONT_CACHE = new Map();
async function subsetBase64(fontPath, chars) {
  const text = [...new Set(chars)].sort().join('');
  const key = `${fontPath}\u0000${text}`;
  if (!FONT_CACHE.has(key)) {
    const source = await fs.readFile(fontPath);
    const subset = await subsetFont(source, text, { targetFormat: 'woff2' });
    FONT_CACHE.set(key, subset.toString('base64'));
  }
  return FONT_CACHE.get(key);
}

function makeTextKit(pixelAvailable) {
  const used = { m: new Set(), p: new Set() };
  const track = (set, str) => {
    for (const ch of str) set.add(ch);
  };
  function el({ x, y, str, cls, size, fill, anchor, spacing, opacity }) {
    return (
      `<text x="${n(x)}" y="${n(y)}" class="${cls}" font-size="${n(size)}" fill="${fill}"` +
      (anchor && anchor !== 'start' ? ` text-anchor="${anchor}"` : '') +
      (spacing ? ` letter-spacing="${n(spacing)}"` : '') +
      (opacity != null ? ` opacity="${n(opacity)}"` : '') +
      `>${esc(str)}</text>`
    );
  }
  return {
    used,
    // tiny uppercase mono label / any mono text
    m({ x, y, str, size = 10, fill, anchor, spacing = 0, opacity }) {
      track(used.m, str);
      return el({ x, y, str, cls: 'm', size, fill, anchor, spacing, opacity });
    },
    // display / pixel text; falls back to uppercase Geist Mono when Geist Pixel is unavailable
    p({ x, y, str, size, fill, anchor, opacity }) {
      const out = pixelAvailable ? str : String(str).toUpperCase();
      track(pixelAvailable ? used.p : used.m, out);
      return el({ x, y, str: out, cls: 'p', size, fill, anchor, spacing: 0, opacity });
    },
  };
}

async function styleBlock(kit, pixelAvailable, css, anim) {
  const faces = [];
  if (kit.used.m.size) {
    faces.push(
      `@font-face{font-family:"Geist Mono";src:url(data:font/woff2;base64,${await subsetBase64(
        FONT_MONO,
        kit.used.m,
      )}) format("woff2")}`,
    );
  }
  if (pixelAvailable && kit.used.p.size) {
    faces.push(
      `@font-face{font-family:"Geist Pixel";src:url(data:font/woff2;base64,${await subsetBase64(
        FONT_PIXEL,
        kit.used.p,
      )}) format("woff2")}`,
    );
  }
  const textCss = pixelAvailable
    ? '.m{font-family:"Geist Mono",ui-monospace,monospace}.p{font-family:"Geist Pixel","Geist Mono",ui-monospace,monospace}'
    : '.m,.p{font-family:"Geist Mono",ui-monospace,monospace}.p{letter-spacing:1.2px}';
  const body = `${faces.join('')}${textCss}${css}`;
  return `<style><![CDATA[${body}${anim ? `@media (prefers-reduced-motion: no-preference){${anim}}` : ''}]]></style>`;
}

function svgDoc({ width, height, title, desc, style, defs = '', body }) {
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-labelledby="ttl dsc">`,
    `<title id="ttl">${esc(title)}</title>`,
    `<desc id="dsc">${esc(desc)}</desc>`,
    style,
    defs ? `<defs>${defs}</defs>` : '',
    body,
    '</svg>',
    '',
  ]
    .filter((line) => line !== '')
    .join('\n');
}

// ---------------------------------------------------------------------------
// shared svg building blocks
// ---------------------------------------------------------------------------

function cardShell(width, height, th) {
  return `<rect x="0.5" y="0.5" width="${n(width - 1)}" height="${n(height - 1)}" rx="${CARD_RADIUS}" fill="${th.bg}" stroke="${th.border}" stroke-width="1"/>`;
}

// Soft halftone dot field: 1px dots on a 9px grid, faded out with a radial mask.
function halftone({ id, th, x, y, w, h, cx, cy, r, opacity, dot = 1.05, cell = 9 }) {
  const c = cell / 2;
  return {
    defs:
      `<pattern id="${id}p" width="${cell}" height="${cell}" patternUnits="userSpaceOnUse"><circle cx="${c}" cy="${c}" r="${dot}" fill="${th.ink}"/></pattern>` +
      `<radialGradient id="${id}g" gradientUnits="userSpaceOnUse" cx="${cx}" cy="${cy}" r="${r}">` +
      `<stop offset="0" stop-color="#fff" stop-opacity="${opacity}"/><stop offset="0.5" stop-color="#fff" stop-opacity="${n(opacity * 0.45)}"/><stop offset="1" stop-color="#fff" stop-opacity="0"/>` +
      `</radialGradient>` +
      `<mask id="${id}m" maskUnits="userSpaceOnUse" x="${x}" y="${y}" width="${w}" height="${h}"><rect x="${x}" y="${y}" width="${w}" height="${h}" fill="url(#${id}g)"/></mask>`,
    rect: `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="url(#${id}p)" mask="url(#${id}m)"/>`,
  };
}

// ---------------------------------------------------------------------------
// portrait: photo.png -> 40x40 grid of rounded squares in 7 shades (+ empty)
// ---------------------------------------------------------------------------

function portraitTone(themeName, lum) {
  const { gamma, lo, hi } = PORTRAIT_TONE[themeName];
  const darkness = Math.max(0, Math.min(1, (1 - lum - lo) / (hi - lo)));
  return Math.round(Math.pow(darkness, gamma) * 6);
}

async function buildPortrait() {
  const photoPath = path.join(ROOT, config.photo || 'profile/photo.png');
  // Respect EXIF orientation first so the crop math always sees upright pixels.
  const upright = await sharp(photoPath).rotate().png().toBuffer({ resolveWithObject: true });
  const { width: iw, height: ih } = upright.info;

  // Square crop around the face (tuned for a centred head-and-shoulders portrait
  // on a plain white background; keeps the hair at the top and the chin at the bottom).
  const size = Math.round(Math.min(iw * 0.63, ih * 0.62));
  const left = Math.max(0, Math.min(iw - size, Math.round((iw - size) / 2 - iw * 0.021)));
  const top = Math.max(0, Math.min(ih - size, Math.round(ih * 0.032)));

  const N = 40;
  const { data, info } = await sharp(upright.data)
    .extract({ left, top, width: size, height: size })
    .resize(N, N, { fit: 'fill', kernel: 'lanczos3' })
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });

  const cells = [];
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      const i = (y * N + x) * info.channels;
      const r = data[i];
      const g = data[i + 1];
      const b = data[i + 2];
      const lum = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
      const chroma = (Math.max(r, g, b) - Math.min(r, g, b)) / 255;
      const empty = lum > 0.915 && chroma < 0.09; // plain white background -> empty square
      cells.push({
        empty,
        level: { light: empty ? 0 : portraitTone('light', lum), dark: empty ? 0 : portraitTone('dark', lum) },
      });
    }
  }
  return { cells, size: N };
}

// ---------------------------------------------------------------------------
// 5x7 pixel font for the header name (drawn as squares, not as text)
// ---------------------------------------------------------------------------

const GLYPHS = {
  A: ['.###.', '#...#', '#...#', '#####', '#...#', '#...#', '#...#'],
  B: ['####.', '#...#', '#...#', '####.', '#...#', '#...#', '####.'],
  C: ['.###.', '#...#', '#....', '#....', '#....', '#...#', '.###.'],
  D: ['####.', '#...#', '#...#', '#...#', '#...#', '#...#', '####.'],
  E: ['#####', '#....', '#....', '####.', '#....', '#....', '#####'],
  F: ['#####', '#....', '#....', '####.', '#....', '#....', '#....'],
  G: ['.###.', '#...#', '#....', '#.###', '#...#', '#...#', '.###.'],
  H: ['#...#', '#...#', '#...#', '#####', '#...#', '#...#', '#...#'],
  I: ['#####', '..#..', '..#..', '..#..', '..#..', '..#..', '#####'],
  J: ['..###', '...#.', '...#.', '...#.', '...#.', '#..#.', '.##..'],
  K: ['#...#', '#..#.', '#.#..', '##...', '#.#..', '#..#.', '#...#'],
  L: ['#....', '#....', '#....', '#....', '#....', '#....', '#####'],
  M: ['#...#', '##.##', '#.#.#', '#.#.#', '#...#', '#...#', '#...#'],
  N: ['#...#', '##..#', '#.#.#', '#..##', '#...#', '#...#', '#...#'],
  O: ['.###.', '#...#', '#...#', '#...#', '#...#', '#...#', '.###.'],
  P: ['####.', '#...#', '#...#', '####.', '#....', '#....', '#....'],
  Q: ['.###.', '#...#', '#...#', '#...#', '#.#.#', '#..#.', '.##.#'],
  R: ['####.', '#...#', '#...#', '####.', '#.#..', '#..#.', '#...#'],
  S: ['.####', '#....', '#....', '.###.', '....#', '....#', '####.'],
  T: ['#####', '..#..', '..#..', '..#..', '..#..', '..#..', '..#..'],
  U: ['#...#', '#...#', '#...#', '#...#', '#...#', '#...#', '.###.'],
  V: ['#...#', '#...#', '#...#', '#...#', '#...#', '.#.#.', '..#..'],
  W: ['#...#', '#...#', '#...#', '#.#.#', '#.#.#', '##.##', '#...#'],
  X: ['#...#', '#...#', '.#.#.', '..#..', '.#.#.', '#...#', '#...#'],
  Y: ['#...#', '#...#', '.#.#.', '..#..', '..#..', '..#..', '..#..'],
  Z: ['#####', '....#', '...#.', '..#..', '.#...', '#....', '#####'],
  0: ['.###.', '#...#', '#..##', '#.#.#', '##..#', '#...#', '.###.'],
  1: ['..#..', '.##..', '..#..', '..#..', '..#..', '..#..', '.###.'],
  2: ['.###.', '#...#', '....#', '...#.', '..#..', '.#...', '#####'],
  3: ['####.', '....#', '....#', '.###.', '....#', '....#', '####.'],
  4: ['...#.', '..##.', '.#.#.', '#..#.', '#####', '...#.', '...#.'],
  5: ['#####', '#....', '####.', '....#', '....#', '#...#', '.###.'],
  6: ['.###.', '#....', '#....', '####.', '#...#', '#...#', '.###.'],
  7: ['#####', '....#', '...#.', '..#..', '.#...', '.#...', '.#...'],
  8: ['.###.', '#...#', '#...#', '.###.', '#...#', '#...#', '.###.'],
  9: ['.###.', '#...#', '#...#', '.####', '....#', '....#', '.###.'],
  '-': ['.....', '.....', '.....', '#####', '.....', '.....', '.....'],
  '.': ['.....', '.....', '.....', '.....', '.....', '.##..', '.##..'],
  ' ': ['.....', '.....', '.....', '.....', '.....', '.....', '.....'],
};

// Returns one entry per grid column: array of 7 booleans, or null for a spacer column.
function nameColumns(name) {
  const text = String(name || '').trim() || 'YAN';
  const cols = [];
  [...text].forEach((ch, i) => {
    if (i > 0) cols.push(null, null);
    const glyph = GLYPHS[ch.toUpperCase()] || GLYPHS[' '];
    for (let cx = 0; cx < 5; cx++) cols.push(glyph.map((row) => row[cx] === '#'));
  });
  return cols;
}

// ---------------------------------------------------------------------------
// card 1: header (1280x420) — portrait grid left, YAN pixel grid right
// ---------------------------------------------------------------------------

async function renderHeader(themeName, photo, pixelAvailable) {
  const th = THEMES[themeName];
  const kit = makeTextKit(pixelAvailable);
  const defs = [];
  const body = [];

  body.push(cardShell(W, HEADER_H, th));

  const hal = halftone({
    id: 'ht',
    th,
    x: 720,
    y: 0,
    w: 560,
    h: 300,
    cx: 1224,
    cy: 24,
    r: 330,
    opacity: themeName === 'light' ? 0.5 : 0.4,
  });
  defs.push(hal.defs);
  body.push(hal.rect);

  // --- portrait grid (40x40) ---
  const P = 8.5;
  const S = 7;
  const RX = 1.75;
  const gridSpan = 40 * P - (P - S);
  const px0 = 48;
  const py0 = (HEADER_H - gridSpan) / 2;
  const photoDelay = (x, y) => 0.1 + 0.95 * ((x + y) / 78); // diagonal ripple, 0.1s .. 1.05s
  const photoRects = [];
  for (let y = 0; y < 40; y++) {
    for (let x = 0; x < 40; x++) {
      const cell = photo.cells[y * 40 + x];
      const fill = cell.empty ? th.levels[0] : PORTRAIT_SHADES[themeName][cell.level[themeName]];
      photoRects.push(
        `<rect class="ph" x="${n(px0 + x * P)}" y="${n(py0 + y * P)}" width="${S}" height="${S}" rx="${RX}" fill="${fill}" style="--d:${Math.round(photoDelay(x, y) * 1000)}ms"/>`,
      );
    }
  }
  body.push(`<g>${photoRects.join('')}</g>`);

  // hairline divider
  body.push(`<line x1="434.5" y1="52" x2="434.5" y2="${HEADER_H - 52}" stroke="${th.border}" stroke-width="1"/>`);

  // --- right block ---
  const areaX = 470;
  const areaW = W - 48 - areaX; // 470..1232
  const cols = nameColumns(NAME);
  const gap = 5;
  const pitch = Math.max(12, Math.min(38, Math.floor((areaW + gap) / cols.length)));
  const cell = pitch - gap;
  const rx = Math.round(cell * 0.2 * 10) / 10;
  const gridW = cols.length * pitch - gap;
  const gridH = 7 * pitch - gap;
  const gx = areaX + (areaW - gridW) / 2;
  const gy = 80;
  const textX = gx;

  // micro label
  body.push(`<rect x="${n(textX)}" y="54" width="5" height="5" rx="1" fill="${th.ink}"/>`);
  const label = `GITHUB — @${USERNAME.toUpperCase()}`;
  body.push(kit.m({ x: textX + 12, y: 62, str: label, size: 10, fill: th.secondary, spacing: LABEL_TRACK }));

  // --- name grid: random contribution graph -> YAN lights up left to right ---
  const waveDelay = (c) => 0.6 + 0.045 * c;
  const rand = mulberry32(hashString(`header-graph:${USERNAME}:${NAME}`));
  const randLevel = () => {
    const r = rand();
    if (r < 0.34) return 0;
    if (r < 0.58) return 1;
    if (r < 0.78) return 2;
    if (r < 0.91) return 3;
    return 4;
  };

  const nameCells = [];
  const randomCells = [];
  const maskRects = [];
  for (let c = 0; c < cols.length; c++) {
    for (let r = 0; r < 7; r++) {
      const x = gx + c * pitch;
      const y = gy + r * pitch;
      const delay = Math.round(waveDelay(c) * 1000);
      if (cols[c] && cols[c][r]) {
        nameCells.push(
          `<rect class="nm" x="${n(x)}" y="${n(y)}" width="${cell}" height="${cell}" rx="${rx}" fill="${th.ink}" style="--d:${delay}ms"/>`,
        );
        maskRects.push(`<rect x="${n(x)}" y="${n(y)}" width="${cell}" height="${cell}" rx="${rx}" fill="#fff"/>`);
      } else {
        const lvl = randLevel();
        if (lvl > 0) {
          randomCells.push(
            `<rect class="r${lvl}" x="${n(x)}" y="${n(y)}" width="${cell}" height="${cell}" rx="${rx}" fill="${th.levels[0]}" style="--d:${delay}ms"/>`,
          );
        } else {
          randomCells.push(
            `<rect x="${n(x)}" y="${n(y)}" width="${cell}" height="${cell}" rx="${rx}" fill="${th.levels[0]}"/>`,
          );
        }
      }
    }
  }

  // sweep gradient + mask (the mask is the set of name squares)
  const sweepW = 380;
  const sweepTotal = Math.round(gridW + sweepW);
  defs.push(`<mask id="nm" maskUnits="userSpaceOnUse" x="${n(gx)}" y="${n(gy)}" width="${n(gridW)}" height="${n(gridH)}">${maskRects.join('')}</mask>`);
  defs.push(
    `<linearGradient id="swg" x1="0" y1="0" x2="1" y2="0">` +
      `<stop offset="0" stop-color="${themeName === 'light' ? '#FFFFFF' : '#FFFFFF'}" stop-opacity="0"/>` +
      `<stop offset="0.5" stop-color="#FFFFFF" stop-opacity="${themeName === 'light' ? 0.82 : 0.2}"/>` +
      `<stop offset="1" stop-color="#FFFFFF" stop-opacity="0"/>` +
      `</linearGradient>`,
  );
  defs.push(
    `<linearGradient id="swb" x1="0" y1="0" x2="1" y2="0">` +
      `<stop offset="0" stop-color="${th.bg}" stop-opacity="0"/>` +
      `<stop offset="0.5" stop-color="${th.bg}" stop-opacity="0.42"/>` +
      `<stop offset="1" stop-color="${th.bg}" stop-opacity="0"/>` +
      `</linearGradient>`,
  );

  body.push(`<g>${randomCells.join('')}</g>`);
  body.push(`<g>${nameCells.join('')}</g>`);

  // Sweep: light theme = soft white glint masked to the letters.
  // Dark theme = faint white beam across the grid + card-coloured band over the letters.
  // (The mask lives on a wrapping group: Chromium drops a mask set on a rect that is itself CSS-transformed.)
  const sweepRects =
    themeName === 'light'
      ? `<g mask="url(#nm)"><rect class="sw" x="${n(gx - sweepW)}" y="${n(gy - 6)}" width="${sweepW}" height="${n(gridH + 12)}" fill="url(#swg)"/></g>`
      : `<rect class="sw" x="${n(gx - sweepW)}" y="${n(gy - 30)}" width="${sweepW}" height="${n(gridH + 60)}" fill="url(#swg)"/>` +
        `<g mask="url(#nm)"><rect class="sw" x="${n(gx - sweepW)}" y="${n(gy - 6)}" width="${sweepW}" height="${n(gridH + 12)}" fill="url(#swb)"/></g>`;
  body.push(`<g>${sweepRects}</g>`);

  // location (and role, only when set — never an empty line)
  const subline = [ROLE, LOCATION].filter(Boolean).join('  ·  ').toUpperCase();
  body.push(`<rect x="${n(textX)}" y="${n(gy + gridH + 32)}" width="6" height="6" rx="1.5" fill="${th.ink}"/>`);
  body.push(kit.m({ x: textX + 14, y: gy + gridH + 39, str: subline, size: 11, fill: th.secondary, spacing: 2.6 }));

  // --- css + animation ---
  const popPhoto = keyframes('phPop', [
    [0, 'opacity:0;transform:scale(.5)'],
    [0.28, 'opacity:1;transform:scale(1.06)'],
    [0.4, 'opacity:1;transform:scale(1)'],
    [10.7, 'opacity:1;transform:scale(1)'],
    [11.0, 'opacity:0;transform:scale(.82)'],
    [T, 'opacity:0;transform:scale(.82)'],
  ]);
  const nameLit = keyframes('nmLit', [
    [0, `fill:${th.levels[0]};transform:scale(1)`],
    [0.12, `fill:${th.levels[0]};transform:scale(.84)`],
    [0.34, `fill:${th.ink};transform:scale(1.05)`],
    [0.46, `fill:${th.ink};transform:scale(1)`],
    [10.8, `fill:${th.ink};transform:scale(1)`],
    [11.08, `fill:${th.levels[0]};transform:scale(.86)`],
    [11.25, `fill:${th.levels[0]};transform:scale(1)`],
    [T, `fill:${th.levels[0]};transform:scale(1)`],
  ]);
  let randFade = '';
  let randCss = '';
  for (let lvl = 1; lvl <= 4; lvl++) {
    // Each random square holds its contribution level, empties as the wave reaches it,
    // and comes back as the name clears.
    randFade += keyframes(`rn${lvl}`, [
      [0, `fill:${th.levels[lvl]}`],
      [0.3, `fill:${th.levels[0]}`],
      [10.8, `fill:${th.levels[0]}`],
      [11.25, `fill:${th.levels[lvl]}`],
      [T, `fill:${th.levels[lvl]}`],
    ]);
    randCss += `.r${lvl}{animation:rn${lvl} ${T}s linear infinite both;animation-delay:var(--d,0ms)}`;
  }
  const swMove = keyframes('swMove', [
    [0, 'opacity:0;transform:translateX(0px)'],
    [1.65, 'opacity:0;transform:translateX(0px)'],
    [1.82, `opacity:1;transform:translateX(${n(0.17 * sweepTotal)}px)`],
    [2.5, `opacity:1;transform:translateX(${n(0.85 * sweepTotal)}px)`],
    [2.66, `opacity:0;transform:translateX(${sweepTotal}px)`],
    [T, `opacity:0;transform:translateX(${sweepTotal}px)`],
  ]);
  const css = `.ph,.nm{transform-box:fill-box;transform-origin:center}.sw{transform-box:fill-box;transform-origin:0 0}`;
  const anim =
    popPhoto +
    nameLit +
    randFade +
    swMove +
    `.ph{animation:phPop ${T}s linear infinite both;animation-delay:var(--d,0ms)}` +
    `.nm{animation:nmLit ${T}s linear infinite both;animation-delay:var(--d,0ms)}` +
    randCss +
    `.sw{animation:swMove ${T}s linear infinite both}`;

  const style = await styleBlock(kit, pixelAvailable, css, anim);
  const title = [NAME, LOCATION].filter(Boolean).join(' — ');
  const desc = `Pixel-square portrait of ${NAME} on a 40 by 40 grid beside the name ${NAME} drawn in a 5 by 7 pixel font on a contribution-style grid.`;
  return svgDoc({
    width: W,
    height: HEADER_H,
    title,
    desc,
    style,
    defs: defs.join(''),
    body: body.join('\n'),
  });
}

// ---------------------------------------------------------------------------
// contribution data: fetched calendar (profile/data/github.json) or sample
// ---------------------------------------------------------------------------

const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

function normalizeCalendar(raw) {
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.weeks) || raw.weeks.length === 0) return null;
  const weeks = [];
  for (const week of raw.weeks) {
    // GitHub's calendar only lists days up to today, so the last week is usually
    // partial (1-6 days). Accept 1-7 days and pad the rest with empty future days.
    if (!week || !Array.isArray(week.days) || week.days.length < 1 || week.days.length > 7) return null;
    const days = week.days
      .map((d, i) => ({
        date: String(d.date),
        count: Math.max(0, Math.floor(Number(d.count) || 0)),
        weekday: Number.isInteger(d.weekday) ? d.weekday : i,
      }))
      .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
    if (days.some((d) => !/^\d{4}-\d{2}-\d{2}$/.test(d.date))) return null;
    while (days.length < 7) {
      const last = days[days.length - 1];
      const next = new Date(`${last.date}T00:00:00Z`);
      next.setUTCDate(next.getUTCDate() + 1);
      days.push({ date: next.toISOString().slice(0, 10), count: 0, weekday: days.length });
    }
    weeks.push({ days });
  }
  const total = weeks.reduce((sum, w) => sum + w.days.reduce((s, d) => s + d.count, 0), 0);
  return { weeks, total };
}

// Sample data: deterministic, plausible, clearly labelled "Sample data" on the card.
// A full 53-week year ending on the last Saturday before config.activity.sampleToday.
function sampleCalendar() {
  const weeksCount = 53;
  const anchor = new Date(`${config.activity?.sampleToday || '2026-12-17'}T00:00:00Z`);
  const end = new Date(anchor);
  end.setUTCDate(end.getUTCDate() - ((end.getUTCDay() + 1) % 7)); // last Saturday on/before anchor
  const start = new Date(end);
  start.setUTCDate(start.getUTCDate() - (weeksCount * 7 - 1)); // Sunday

  const rng = mulberry32(hashString(`sample:${USERNAME}`));
  const counts = new Array(weeksCount * 7).fill(0);
  for (let i = 0; i < counts.length; i++) {
    if (rng() < 0.33) continue;
    let c = 1 + Math.floor(Math.pow(rng(), 1.7) * 8);
    if (rng() < 0.06) c += 4 + Math.floor(rng() * 10);
    counts[i] = c;
  }
  // Cap accidental runs so the planted streak is unambiguously the longest.
  let run = 0;
  for (let i = 0; i < counts.length; i++) {
    if (counts[i] > 0) {
      run++;
      if (run > 8) {
        counts[i] = 0;
        run = 0;
      }
    } else run = 0;
  }
  // Planted 19-day streak starting on a Monday.
  const streakStart = 27 * 7 + 1;
  const streak = [3, 4, 2, 5, 3, 6, 4, 2, 3, 7, 4, 3, 5, 2, 4, 6, 3, 2, 4];
  counts[streakStart - 1] = 0;
  counts[streakStart + streak.length] = 0;
  streak.forEach((c, i) => {
    counts[streakStart + i] = c;
  });

  const weeks = [];
  for (let w = 0; w < weeksCount; w++) {
    const days = [];
    for (let r = 0; r < 7; r++) {
      const date = new Date(start);
      date.setUTCDate(start.getUTCDate() + w * 7 + r);
      days.push({ date: date.toISOString().slice(0, 10), count: counts[w * 7 + r], weekday: r });
    }
    weeks.push({ days });
  }
  return { weeks, total: counts.reduce((a, b) => a + b, 0), sample: true };
}

async function loadCalendar() {
  let raw = null;
  try {
    raw = JSON.parse(await fs.readFile(DATA_FILE, 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT') console.warn(`render: could not read profile/data/github.json (${error.message}) — using sample data.`);
  }
  if (raw) {
    if (raw.username && raw.username !== USERNAME) {
      console.warn(`render: profile/data/github.json is for "${raw.username}", not "${USERNAME}" — using sample data.`);
    } else {
      const normalized = normalizeCalendar(raw);
      if (normalized) return { ...normalized, sample: false, raw };
      console.warn('render: profile/data/github.json has an unexpected shape — using sample data.');
    }
  }
  return sampleCalendar();
}

// ---------------------------------------------------------------------------
// stats data: fetched top languages / commits / PRs / issues / streaks or sample
// ---------------------------------------------------------------------------

const SAMPLE_LANGUAGES = [
  { name: 'JavaScript', color: '#F1E05A', percent: 34.2 },
  { name: 'TypeScript', color: '#3178C6', percent: 27.8 },
  { name: 'Python', color: '#3572A5', percent: 15.6 },
  { name: 'HTML', color: '#E34C26', percent: 8.4 },
  { name: 'CSS', color: '#563D7C', percent: 6.1 },
  { name: 'Shell', color: '#89E051', percent: 3.2 },
  { name: 'Go', color: '#00ADD8', percent: 2.6 },
  { name: 'Rust', color: '#DEA584', percent: 2.1 },
];

function cleanStreak(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const length = Math.max(0, Math.floor(Number(raw.length) || 0));
  const validDate = (v) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v);
  if (length === 0) return { length: 0, start: null, end: null };
  if (!validDate(raw.start) || !validDate(raw.end)) return null;
  return { length, start: raw.start, end: raw.end };
}

function normalizeStats(raw) {
  const s = raw?.stats;
  if (!s || typeof s !== 'object') return null;
  const currentStreak = cleanStreak(s.currentStreak);
  const longestStreak = cleanStreak(s.longestStreak);
  if (!currentStreak || !longestStreak) return null;
  const num = (v) => Math.max(0, Math.floor(Number(v) || 0));
  const languages = (Array.isArray(raw.languages) ? raw.languages : [])
    .filter((l) => l && typeof l.name === 'string')
    .slice(0, 9)
    .map((l) => ({
      name: l.name,
      color: /^#[0-9a-fA-F]{3,8}$/.test(String(l.color || '')) ? l.color : '#8B8B8B',
      percent: Math.max(0, Number(l.percent) || 0),
    }));
  return {
    sample: false,
    commits: num(s.commits),
    prs: num(s.prs),
    issues: num(s.issues),
    allTimeContributions: num(s.allTimeContributions),
    currentStreak,
    longestStreak,
    languages: languages.length > 0 ? languages : SAMPLE_LANGUAGES,
  };
}

function sampleStats(calendar) {
  const days = flattenDays(calendar);
  const longest = longestStreak(days);
  let endIdx = days.length - 1;
  while (endIdx >= 0 && days[endIdx].count <= 0) endIdx -= 1;
  let current = { length: 0, start: null, end: null };
  if (endIdx >= 0) {
    let startIdx = endIdx;
    while (startIdx > 0 && days[startIdx - 1].count > 0) startIdx -= 1;
    current = { length: endIdx - startIdx + 1, start: days[startIdx].date, end: days[endIdx].date };
  }
  return {
    sample: true,
    commits: 1482,
    prs: 73,
    issues: 38,
    allTimeContributions: 4218,
    currentStreak: current,
    longestStreak: {
      length: longest.length,
      start: longest.days[0]?.date || null,
      end: longest.days[longest.days.length - 1]?.date || null,
    },
    languages: SAMPLE_LANGUAGES,
  };
}

function resolveStats(calendar, raw) {
  if (!calendar.sample && raw) {
    const stats = normalizeStats(raw);
    if (stats) return stats;
    console.warn('render: profile/data/github.json has no stats fields — using sample stats.');
  }
  return sampleStats(calendar);
}

function flattenDays(calendar) {
  const days = [];
  calendar.weeks.forEach((week, col) => {
    week.days.forEach((day, row) => days.push({ ...day, col, row }));
  });
  return days.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
}

// Five shades (0..4) from the counts, GitHub style: zero = empty, positives split in quartiles.
function computeLevels(days) {
  const positive = days.map((d) => d.count).filter((c) => c > 0).sort((a, b) => a - b);
  if (positive.length === 0) return days.map(() => 0);
  const q = (p) => positive[Math.floor(p * (positive.length - 1))];
  const t1 = q(0.25);
  const t2 = q(0.5);
  const t3 = q(0.75);
  return days.map((d) => {
    if (d.count <= 0) return 0;
    return 1 + (d.count > t1 ? 1 : 0) + (d.count > t2 ? 1 : 0) + (d.count > t3 ? 1 : 0);
  });
}

function longestStreak(sortedDays) {
  let best = { length: 0, start: -1, end: -1 };
  let runStart = -1;
  for (let i = 0; i < sortedDays.length; i++) {
    if (sortedDays[i].count > 0) {
      if (runStart < 0) runStart = i;
      const length = i - runStart + 1;
      if (length >= best.length) best = { length, start: runStart, end: i };
    } else {
      runStart = -1;
    }
  }
  if (best.length === 0) best = { length: 0, start: -1, end: -1 };
  return { ...best, days: best.start >= 0 ? sortedDays.slice(best.start, best.end + 1) : [] };
}

function formatDay(iso) {
  const d = new Date(`${iso}T00:00:00Z`);
  return { mon: MONTHS[d.getUTCMonth()], day: String(d.getUTCDate()).padStart(2, '0'), year: d.getUTCFullYear() };
}
function formatRange(startIso, endIso) {
  const a = formatDay(startIso);
  const b = formatDay(endIso);
  return a.year === b.year
    ? `${a.mon} ${a.day} — ${b.mon} ${b.day}, ${b.year}`
    : `${a.mon} ${a.day}, ${a.year} — ${b.mon} ${b.day}, ${b.year}`;
}

// ---------------------------------------------------------------------------
// card 5: github activity (1280x440) — full-year contribution graph
// ---------------------------------------------------------------------------

async function renderActivity(themeName, calendar, pixelAvailable, streak) {
  const th = THEMES[themeName];
  const kit = makeTextKit(pixelAvailable);
  const defs = [];
  const body = [];

  body.push(cardShell(W, ACTIVITY_H, th));

  const hal = halftone({
    id: 'ha',
    th,
    x: 860,
    y: 0,
    w: 420,
    h: 250,
    cx: 1244,
    cy: 14,
    r: 310,
    opacity: themeName === 'light' ? 0.5 : 0.4,
  });
  defs.push(hal.defs);
  body.push(hal.rect);

  // heading
  body.push(kit.p({ x: 48, y: 72, str: config.activity.heading, size: 24, fill: th.secondary }));

  // legend (less -> more swatches) + sample pill, right aligned on the heading row
  const legendCenter = 63;
  const small = 9.5;
  const smallTrack = 1.6;
  const charW = small * 0.6 + smallTrack;
  const sw = 12;
  const swGap = 4;
  const legendW = 5 * sw + 4 * swGap;
  const moreX = W - 48;
  const moreW = 4 * charW;
  const lessW = 4 * charW;
  const swX = moreX - moreW - 10 - legendW;
  const lessX = swX - 10;
  body.push(kit.m({ x: moreX, y: legendCenter + 3.4, str: 'MORE', size: small, fill: th.secondary, anchor: 'end', spacing: smallTrack }));
  body.push(kit.m({ x: lessX, y: legendCenter + 3.4, str: 'LESS', size: small, fill: th.secondary, anchor: 'end', spacing: smallTrack }));
  th.levels.forEach((color, i) => {
    body.push(
      `<rect x="${n(swX + i * (sw + swGap))}" y="${legendCenter - sw / 2}" width="${sw}" height="${sw}" rx="3" fill="${color}"/>`,
    );
  });
  if (calendar.sample) {
    const pillLabel = 'SAMPLE DATA';
    const pillW = Math.ceil(pillLabel.length * charW + 26);
    const pillRight = lessX - lessW - 22;
    const pillLeft = pillRight - pillW;
    body.push(
      `<rect x="${n(pillLeft)}" y="${legendCenter - 12}" width="${pillW}" height="24" rx="12" fill="none" stroke="${themeName === 'light' ? '#D4D4D4' : '#3A3A42'}" stroke-width="1"/>`,
    );
    body.push(
      kit.m({ x: pillLeft + pillW / 2, y: legendCenter + 3.4, str: pillLabel, size: small, fill: th.secondary, anchor: 'middle', spacing: smallTrack }),
    );
  }

  // graph geometry
  const weeks = calendar.weeks;
  const cols = weeks.length;
  const pitch = Math.min(21, Math.floor((1108 + 5) / cols));
  const cell = Math.round(pitch * 0.762); // 16 at pitch 21
  const gap = pitch - cell;
  const rx = Math.round(cell * 0.25 * 10) / 10;
  const gridW = cols * pitch - gap;
  const gridH = 7 * pitch - gap;
  const labelColW = 22;
  const labelGap = 12;
  const blockW = labelColW + labelGap + gridW;
  const blockX = Math.round((W - blockW) / 2);
  const labelX = blockX + labelColW;
  const gx = blockX + labelColW + labelGap;
  const gy = 124;
  const days = flattenDays(calendar);
  const levels = computeLevels(days);
  const levelByKey = new Map(days.map((d, i) => [`${d.col}:${d.row}`, levels[i]]));

  // month labels: one label over the column that contains the 1st of each month
  let lastMonth = -1;
  for (let c = 0; c < cols; c++) {
    const first = weeks[c].days.find((d) => d.date.slice(8, 10) === '01');
    if (!first) continue;
    const m = Number(first.date.slice(5, 7)) - 1;
    if (m === lastMonth) continue;
    lastMonth = m;
    body.push(kit.m({ x: gx + c * pitch, y: gy - 14, str: MONTHS[m], size: small, fill: th.secondary, spacing: smallTrack }));
  }
  // weekday labels: mon / wed / fri (rows 1, 3, 5)
  [
    [1, 'MON'],
    [3, 'WED'],
    [5, 'FRI'],
  ].forEach(([row, label]) => {
    body.push(
      kit.m({ x: labelX, y: gy + row * pitch + cell / 2 + 3.3, str: label, size: 9, fill: th.secondary, anchor: 'end', spacing: 1.4 }),
    );
  });

  // ripple delays: left to right, with a small diagonal slant
  const cellDelay = (c, r) => 0.15 + 0.014 * c + 0.01 * r;

  // base cells (finished state = level colours)
  const cells = [];
  for (let c = 0; c < cols; c++) {
    for (let r = 0; r < 7; r++) {
      const lvl = levelByKey.get(`${c}:${r}`) ?? 0;
      cells.push(
        `<rect class="c" x="${n(gx + c * pitch)}" y="${n(gy + r * pitch)}" width="${cell}" height="${cell}" rx="${rx}" fill="${th.levels[lvl]}" style="--d:${Math.round(cellDelay(c, r) * 1000)}ms"/>`,
      );
    }
  }
  body.push(`<g>${cells.join('')}</g>`);

  // longest streak sequence
  const seqStart = 1.55;
  const step = streak.length > 0 ? Math.max(0.024, Math.min(0.12, 2.2 / streak.length)) : 0;
  const seqEnd = streak.length > 0 ? seqStart + (streak.length - 1) * step + 0.32 : 0;

  let dimCss = '';
  let dimFrames = '';
  const highlightFrames = [];
  const highlights = [];
  if (streak.length > 0) {
    body.push(
      `<rect class="dim" x="${n(gx - 8)}" y="${n(gy - 8)}" width="${n(gridW + 16)}" height="${n(gridH + 16)}" fill="${th.bg}" opacity="0"/>`,
    );
    streak.days.forEach((day, i) => {
      const lvl = levelByKey.get(`${day.col}:${day.row}`) ?? 0;
      const x = gx + day.col * pitch;
      const y = gy + day.row * pitch;
      const t0 = seqStart + i * step;
      highlights.push(
        `<g class="hl h${i}">` +
          `<rect x="${n(x - 2.5)}" y="${n(y - 2.5)}" width="${cell + 5}" height="${cell + 5}" rx="${n(rx + 2.5)}" fill="none" stroke="${th.ink}" stroke-width="1.5"/>` +
          `<rect x="${n(x)}" y="${n(y)}" width="${cell}" height="${cell}" rx="${rx}" fill="${th.levels[lvl]}"/>` +
          `</g>`,
      );
      const frames = [
        [0, 'opacity:0;transform:scale(.45)'],
        [t0, 'opacity:0;transform:scale(.45)'],
        [t0 + 0.18, 'opacity:1;transform:scale(1.12)'],
        [t0 + 0.32, 'opacity:1;transform:scale(1)'],
        [10.8, 'opacity:1;transform:scale(1)'],
        [11.08, 'opacity:0;transform:scale(.82)'],
        [T, 'opacity:0;transform:scale(.82)'],
      ];
      highlightFrames.push(keyframes(`stk${i}`, frames));
      dimCss += `.h${i}{animation:stk${i} ${T}s linear infinite both}`;
    });
    dimFrames = keyframes('dimPhase', [
      [0, 'opacity:0'],
      [1.35, 'opacity:0'],
      [1.7, 'opacity:.62'],
      [seqEnd + 0.25, 'opacity:.62'],
      [seqEnd + 0.7, 'opacity:0'],
      [T, 'opacity:0'],
    ]);
    body.push(`<g>${highlights.join('')}</g>`);
  }

  // hairline + totals
  const dividerY = 296.5;
  body.push(`<line x1="48" y1="${dividerY}" x2="${W - 48}" y2="${dividerY}" stroke="${th.border}" stroke-width="1"/>`);
  body.push(kit.m({ x: 48, y: 332, str: 'TOTAL CONTRIBUTIONS', size: 10, fill: th.secondary, spacing: 2.4 }));
  body.push(kit.p({ x: 48, y: 392, str: fmtInt(calendar.total), size: 58, fill: th.ink }));

  body.push(kit.m({ x: W - 48, y: 332, str: 'LONGEST STREAK', size: 10, fill: th.secondary, anchor: 'end', spacing: 2.4 }));
  const dayWord = streak.length === 1 ? 'day' : 'days';
  body.push(
    kit.p({ x: W - 48, y: 382, str: `${fmtInt(streak.length)} ${dayWord}`, size: 34, fill: th.ink, anchor: 'end' }),
  );
  if (streak.length > 0) {
    body.push(
      kit.m({
        x: W - 48,
        y: 404,
        str: formatRange(streak.days[0].date, streak.days[streak.days.length - 1].date),
        size: 9.5,
        fill: th.secondary,
        anchor: 'end',
        spacing: 1.6,
      }),
    );
  }

  // css + animation
  const cellPop = keyframes('cPop', [
    [0, 'opacity:0;transform:scale(.45)'],
    [0.26, 'opacity:1;transform:scale(1.05)'],
    [0.36, 'opacity:1;transform:scale(1)'],
    [10.8, 'opacity:1;transform:scale(1)'],
    [11.08, 'opacity:0;transform:scale(.82)'],
    [T, 'opacity:0;transform:scale(.82)'],
  ]);
  const css = `.c,.hl{transform-box:fill-box;transform-origin:center}`;
  let anim = cellPop + `.c{animation:cPop ${T}s linear infinite both;animation-delay:var(--d,0ms)}`;
  if (streak.length > 0) {
    anim += dimFrames + `.dim{animation:dimPhase ${T}s linear infinite both}` + highlightFrames.join('') + dimCss;
  }

  const style = await styleBlock(kit, pixelAvailable, css, anim);
  const title = `${calendar.sample ? 'Sample data — ' : ''}${config.activity.heading}`;
  const desc = `${calendar.sample ? 'Sample data. ' : ''}Contribution graph of ${cols} weeks: ${fmtInt(calendar.total)} contributions in the last year, longest streak ${fmtInt(streak.length)} ${dayWord}.`;
  return svgDoc({ width: W, height: ACTIVITY_H, title, desc, style, defs: defs.join(''), body: body.join('\n') });
}

// ---------------------------------------------------------------------------
// card 5b: local stats (1280x404) — top languages, streak ring, commits/PRs/issues
// ---------------------------------------------------------------------------

async function renderStats(themeName, stats, pixelAvailable) {
  const th = THEMES[themeName];
  const kit = makeTextKit(pixelAvailable);
  const defs = [];
  const body = [];

  const GAP = 20;
  const TOP_H = 204;
  const BOTTOM_Y = TOP_H + GAP;
  const BOTTOM_H = STATS_H - BOTTOM_Y;
  const HALF_W = (W - GAP) / 2;
  const pad = 28;

  const card = (x, y, w, h, inner) =>
    [`<g transform="translate(${n(x)},${n(y)})">`, cardShell(w, h, th), ...inner, '</g>'].join('\n');

  const label = (x, y, str) => [
    `<rect x="${n(x)}" y="${n(y - 8)}" width="5" height="5" rx="1" fill="${th.ink}"/>`,
    kit.m({ x: x + 12, y, str, size: 10, fill: th.secondary, spacing: LABEL_TRACK }),
  ];

  const samplePill = (rightX, centerY) => {
    if (!stats.sample) return [];
    const pillLabel = 'SAMPLE DATA';
    const small = 9.5;
    const smallTrack = 1.6;
    const charW = small * 0.6 + smallTrack;
    const pillW = Math.ceil(pillLabel.length * charW + 22);
    const pillLeft = rightX - pillW;
    return [
      `<rect x="${n(pillLeft)}" y="${n(centerY - 11)}" width="${pillW}" height="22" rx="11" fill="none" stroke="${th.levels[1]}" stroke-width="1"/>`,
      kit.m({
        x: pillLeft + pillW / 2,
        y: centerY + 3.2,
        str: pillLabel,
        size: small,
        fill: th.secondary,
        anchor: 'middle',
        spacing: smallTrack,
      }),
    ];
  };

  // --- card 1: top languages bar + legend ---
  const c1 = [];
  c1.push(...label(pad, 42, 'TOP LANGUAGES'));
  c1.push(...samplePill(HALF_W - pad, 38));

  const barX = pad;
  const barY = 64;
  const barW = HALF_W - pad * 2;
  const barH = 12;
  defs.push(
    `<clipPath id="langbar"><rect x="${n(barX)}" y="${n(barY)}" width="${n(barW)}" height="${barH}" rx="${barH / 2}"/></clipPath>`,
  );
  const langs = stats.languages || [];
  const totalPct = langs.reduce((sum, l) => sum + Math.max(0, Number(l.percent) || 0), 0) || 1;
  let cursor = barX;
  const segments = langs.map((l) => {
    const w = (Math.max(0, Number(l.percent) || 0) / totalPct) * barW;
    const rect = `<rect x="${n(cursor)}" y="${barY}" width="${n(w + 0.4)}" height="${barH}" fill="${esc(l.color)}"/>`;
    cursor += w;
    return rect;
  });
  c1.push(`<g clip-path="url(#langbar)">${segments.join('')}</g>`);

  const cols = 3;
  const colGap = 16;
  const colW = (barW - colGap * (cols - 1)) / cols;
  const legendY = 108;
  const rowStep = 24;
  const legendSize = 9.5;
  const legendTrack = 1.1;
  const legendCharW = legendSize * 0.62 + legendTrack;
  const dotX = 3;
  const dotR = 3;
  const textX = 12;
  const pctGap = 5;
  const colPad = 4;
  const maxPctChars = '100.0%'.length;
  const maxNameChars = Math.max(1, Math.floor((colW - colPad - textX - pctGap - maxPctChars * legendCharW) / legendCharW));
  langs.slice(0, 9).forEach((l, i) => {
    const col = i % cols;
    const row = Math.floor(i / cols);
    const x = pad + col * (colW + colGap);
    const y = legendY + row * rowStep;
    const name = String(l.name).slice(0, maxNameChars).toUpperCase();
    const pct = `${(Number(l.percent) || 0).toFixed(1)}%`;
    const nameX = x + textX;
    c1.push(`<circle cx="${n(x + dotX)}" cy="${n(y - 3.4)}" r="${dotR}" fill="${esc(l.color)}"/>`);
    c1.push(kit.m({ x: nameX, y, str: name, size: legendSize, fill: th.ink, spacing: legendTrack }));
    c1.push(
      kit.m({
        x: nameX + name.length * legendCharW + pctGap,
        y,
        str: pct,
        size: legendSize,
        fill: th.secondary,
        spacing: legendTrack,
      }),
    );
  });

  // --- card 2: streak with ring + longest streak ---
  const c2 = [];
  c2.push(...label(pad, 42, 'STREAK'));
  const ringCx = 112;
  const ringCy = 116;
  const ringR = 45;
  const circ = 2 * Math.PI * ringR;
  const current = stats.currentStreak || { length: 0, start: null, end: null };
  const longest = stats.longestStreak || { length: 0, start: null, end: null };
  const frac = current.length > 0 ? Math.min(1, current.length / Math.max(longest.length, current.length, 1)) : 0;

  c2.push(kit.m({ x: ringCx, y: 60, str: 'CURRENT', size: 8.5, fill: th.secondary, anchor: 'middle', spacing: 1.8 }));
  c2.push(`<circle cx="${ringCx}" cy="${ringCy}" r="${ringR}" fill="none" stroke="${th.levels[0]}" stroke-width="8"/>`);
  if (frac > 0) {
    c2.push(
      `<circle cx="${ringCx}" cy="${ringCy}" r="${ringR}" fill="none" stroke="${th.ink}" stroke-width="8" stroke-linecap="round" stroke-dasharray="${n(circ * frac)} ${n(circ)}" transform="rotate(-90 ${ringCx} ${ringCy})"/>`,
    );
  }
  const curDigits = String(current.length);
  const numSize = curDigits.length >= 4 ? 22 : curDigits.length === 3 ? 26 : 30;
  c2.push(kit.p({ x: ringCx, y: ringCy + 2, str: fmtInt(current.length), size: numSize, fill: th.ink, anchor: 'middle' }));
  c2.push(
    kit.m({
      x: ringCx,
      y: ringCy + 22,
      str: current.length === 1 ? 'DAY' : 'DAYS',
      size: 8.5,
      fill: th.secondary,
      anchor: 'middle',
      spacing: 1.8,
    }),
  );
  const curRange = current.length > 0 && current.start && current.end ? formatRange(current.start, current.end) : 'NO ACTIVE STREAK';
  c2.push(kit.m({ x: ringCx, y: 186, str: curRange, size: 8, fill: th.secondary, anchor: 'middle', spacing: 1.1 }));

  c2.push(`<line x1="190.5" y1="64" x2="190.5" y2="176" stroke="${th.border}" stroke-width="1"/>`);
  const rx = 214;
  c2.push(kit.m({ x: rx, y: 84, str: 'LONGEST STREAK', size: 10, fill: th.secondary, spacing: 2.2 }));
  const longestWord = longest.length === 1 ? 'day' : 'days';
  c2.push(kit.p({ x: rx, y: 136, str: `${fmtInt(longest.length)} ${longestWord}`, size: 36, fill: th.ink }));
  if (longest.length > 0 && longest.start && longest.end) {
    c2.push(kit.m({ x: rx, y: 162, str: formatRange(longest.start, longest.end), size: 9.5, fill: th.secondary, spacing: 1.6 }));
  }

  // --- card 3: commits / pull requests / issues ---
  const c3 = [];
  c3.push(...label(pad, 42, 'GITHUB STATS'));
  c3.push(
    kit.m({
      x: W - pad,
      y: 42,
      str: `${fmtInt(stats.allTimeContributions || 0)} ALL-TIME CONTRIBUTIONS`,
      size: 9.5,
      fill: th.secondary,
      anchor: 'end',
      spacing: 1.6,
    }),
  );
  const areaX = pad;
  const areaW = W - pad * 2;
  const colW3 = areaW / 3;
  const statCols = [
    { label: 'COMMITS', value: stats.commits || 0 },
    { label: 'PULL REQUESTS', value: stats.prs || 0 },
    { label: 'ISSUES', value: stats.issues || 0 },
  ];
  statCols.forEach((col, i) => {
    const cx = areaX + colW3 * (i + 0.5);
    c3.push(kit.p({ x: cx, y: 112, str: fmtInt(col.value), size: 46, fill: th.ink, anchor: 'middle' }));
    c3.push(
      kit.m({ x: cx, y: 144, str: col.label, size: 10, fill: th.secondary, anchor: 'middle', spacing: 2.4 }),
    );
    if (i > 0) {
      const dx = areaX + colW3 * i;
      c3.push(`<line x1="${n(dx)}" y1="76" x2="${n(dx)}" y2="152" stroke="${th.border}" stroke-width="1"/>`);
    }
  });

  body.push(card(0, 0, HALF_W, TOP_H, c1));
  body.push(card(HALF_W + GAP, 0, HALF_W, TOP_H, c2));
  body.push(card(0, BOTTOM_Y, W, BOTTOM_H, c3));

  const style = await styleBlock(kit, pixelAvailable, '', '');
  const title = `${stats.sample ? 'Sample data — ' : ''}GitHub stats`;
  const desc = `${stats.sample ? 'Sample data. ' : ''}Top languages (${langs
    .map((l) => `${l.name} ${(Number(l.percent) || 0).toFixed(1)}%`)
    .join(', ')}), current streak ${fmtInt(current.length)} days, longest streak ${fmtInt(longest.length)} days, ${fmtInt(
    stats.commits || 0,
  )} commits, ${fmtInt(stats.prs || 0)} pull requests, ${fmtInt(stats.issues || 0)} issues.`;
  return svgDoc({ width: W, height: STATS_H, title, desc, style, defs: defs.join(''), body: body.join('\n') });
}

// ---------------------------------------------------------------------------
// card 6: footer (1280x220) — git push origin main -> Everything up-to-date
// ---------------------------------------------------------------------------

async function renderFooter(themeName, pixelAvailable) {
  const th = THEMES[themeName];
  const kit = makeTextKit(pixelAvailable);
  const defs = [];
  const body = [];

  body.push(cardShell(W, FOOTER_H, th));

  const hal = halftone({
    id: 'hf',
    th,
    x: 800,
    y: 0,
    w: 480,
    h: 210,
    cx: 1246,
    cy: 10,
    r: 310,
    opacity: themeName === 'light' ? 0.5 : 0.4,
  });
  defs.push(hal.defs);
  body.push(hal.rect);

  // micro label + command
  body.push(kit.m({ x: 48, y: 50, str: String(config.footer.label || 'TERMINAL').toUpperCase(), size: 10, fill: th.secondary, spacing: 2.4 }));
  body.push(kit.m({ x: 48, y: 86, str: config.footer.command, size: 23, fill: th.ink }));

  // bar of squares filling up left to right
  const count = 54;
  const cell = 16;
  const step = 6;
  const pitch = cell + step;
  const barX = 48;
  const barY = 110;
  const barStart = 0.2;
  const barStep = 0.028;
  const squares = [];
  const barFrames = [];
  const barCss = [];
  for (let i = 0; i < count; i++) {
    const t0 = barStart + i * barStep;
    squares.push(`<rect class="b b${i}" x="${n(barX + i * pitch)}" y="${barY}" width="${cell}" height="${cell}" rx="4.5" fill="${th.ink}"/>`);
    barFrames.push(
      keyframes(`bf${i}`, [
        [0, `fill:${th.levels[0]};transform:scale(1)`],
        [t0, `fill:${th.levels[0]};transform:scale(1)`],
        [t0 + 0.15, `fill:${th.ink};transform:scale(1.1)`],
        [t0 + 0.28, `fill:${th.ink};transform:scale(1)`],
        [10.8, `fill:${th.ink};transform:scale(1)`],
        [11.05, `fill:${th.levels[0]};transform:scale(.84)`],
        [11.2, `fill:${th.levels[0]};transform:scale(1)`],
        [T, `fill:${th.levels[0]};transform:scale(1)`],
      ]),
    );
    barCss.push(`.b${i}{animation:bf${i} ${T}s linear infinite both}`);
  }
  body.push(`<g>${squares.join('')}</g>`);

  // status line
  body.push(`<g class="msg">${kit.p({ x: 48, y: 186, str: config.footer.done, size: 30, fill: th.ink })}</g>`);

  const msgIn = keyframes('msgIn', [
    [0, 'opacity:0;transform:translateY(10px)'],
    [1.95, 'opacity:0;transform:translateY(10px)'],
    [2.5, 'opacity:1;transform:translateY(0px)'],
    [10.8, 'opacity:1;transform:translateY(0px)'],
    [11.1, 'opacity:0;transform:translateY(0px)'],
    [T, 'opacity:0;transform:translateY(25px)'],
  ]);
  const css = `.b{transform-box:fill-box;transform-origin:center}`;
  const anim = barFrames.join('') + msgIn + barCss.join('') + `.msg{animation:msgIn ${T}s linear infinite both}`;

  const style = await styleBlock(kit, pixelAvailable, css, anim);
  const title = `${config.footer.command} — ${config.footer.done}`;
  const desc = `Footer card: "${config.footer.command}" above a bar of squares that fills up, followed by "${config.footer.done}".`;
  return svgDoc({ width: W, height: FOOTER_H, title, desc, style, defs: defs.join(''), body: body.join('\n') });
}

// ---------------------------------------------------------------------------
// card 7: portfolio (1280x810) — embedded screenshot in a framed card
// ---------------------------------------------------------------------------

async function loadPortfolioImage(themeName, quality = 78) {
  const relPath = `assets/portfolio-${themeName}.png`;
  const file = path.join(ROOT, relPath);
  let source;
  try {
    source = await fs.readFile(file);
  } catch (error) {
    if (error.code === 'ENOENT') {
      throw new Error(`render: missing portfolio screenshot ${relPath} — add it before rendering the portfolio card.`);
    }
    throw error;
  }
  const resized = await sharp(source)
    .resize(PORTFOLIO_IMG.w, PORTFOLIO_IMG.h, { fit: 'cover', position: 'centre' })
    .webp({ quality, effort: 6 })
    .toBuffer();
  return resized.toString('base64');
}

async function renderPortfolio(themeName, pixelAvailable) {
  const th = THEMES[themeName];
  const kit = makeTextKit(pixelAvailable);
  const defs = [];
  const body = [];

  const label = String(config.portfolio?.label || 'PORTFOLIO').toUpperCase();
  const caption = String(config.portfolio?.caption || 'ianjunio.vercel.app');

  body.push(cardShell(W, PORTFOLIO_H, th));

  const hal = halftone({
    id: 'hp',
    th,
    x: 800,
    y: 0,
    w: 480,
    h: 210,
    cx: 1246,
    cy: 10,
    r: 310,
    opacity: themeName === 'light' ? 0.5 : 0.4,
  });
  defs.push(hal.defs);
  body.push(hal.rect);

  // micro labels, matching the stats card
  body.push(`<rect x="48" y="42" width="5" height="5" rx="1" fill="${th.ink}"/>`);
  body.push(kit.m({ x: 60, y: 50, str: label, size: 10, fill: th.secondary, spacing: LABEL_TRACK }));
  body.push(kit.m({ x: W - 48, y: 50, str: caption, size: 10, fill: th.secondary, anchor: 'end', spacing: LABEL_TRACK }));

  // screenshot, clipped to rounded corners, with a hairline border on top
  const { x, y, w, h, r } = PORTFOLIO_IMG;
  defs.push(`<clipPath id="pfc"><rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${r}"/></clipPath>`);

  const maxSvgBytes = 500 * 1024;
  const style = await styleBlock(kit, pixelAvailable, '', '');
  let doc = '';
  for (const quality of [78, 70, 62, 54, 46]) {
    const base64 = await loadPortfolioImage(themeName, quality);
    const image = `<image href="data:image/webp;base64,${base64}" x="${x}" y="${y}" width="${w}" height="${h}" preserveAspectRatio="xMidYMid slice" clip-path="url(#pfc)"/>`;
    const border = `<rect x="${x + 0.5}" y="${y + 0.5}" width="${w - 1}" height="${h - 1}" rx="${r}" fill="none" stroke="${th.border}" stroke-width="1"/>`;
    doc = svgDoc({
      width: W,
      height: PORTFOLIO_H,
      title: `${label} — ${caption}`,
      desc: `Portfolio card with the ${caption} screenshot framed in a rounded rectangle.`,
      style,
      defs: defs.join(''),
      body: `${body.join('\n')}\n${image}\n${border}`,
    });
    if (Buffer.byteLength(doc) <= maxSvgBytes) return doc;
  }
  throw new Error(`render: portfolio-${themeName}.svg is over 500 KB even after compression — use a smaller screenshot.`);
}

// ---------------------------------------------------------------------------
// README.md
// ---------------------------------------------------------------------------

const rel = (p) => (p.startsWith('./') || p.startsWith('http') ? p : `./${p}`);

function cardPicture(base, alt, widthAttr) {
  return [
    '<picture>',
    `  <source media="(prefers-color-scheme: dark)" srcset="${rel(base)}-dark.svg" />`,
    `  <source media="(prefers-color-scheme: light)" srcset="${rel(base)}-light.svg" />`,
    `  <img src="${rel(base)}-light.svg" alt="${esc(alt)}" width="${widthAttr}" />`,
    '</picture>',
  ];
}

function buildReadme(calendar, streak, stats, portfolio) {
  const banner = config.banner || {};
  const dayWord = streak.length === 1 ? 'day' : 'days';
  const headerAlt = [NAME, ROLE, LOCATION].filter(Boolean).join(' — ');
  const activityAlt = `${calendar.sample ? 'Sample data — ' : ''}GitHub activity: ${fmtInt(calendar.total)} contributions in the last year, longest streak ${fmtInt(streak.length)} ${dayWord}`;
  const statsAlt = `${stats.sample ? 'Sample data — ' : ''}GitHub stats: top languages, current and longest streak, commits, pull requests and issues`;
  const footerAlt = `${config.footer.command} — ${config.footer.done}`;

  const out = [];
  // banner: always first, always full width
  out.push('<div align="center">');
  out.push('  <picture>');
  out.push(`    <img src="${rel(banner.src || 'assets/programming-banner.png')}" alt="${esc(banner.alt || 'Banner')}" width="100%" />`);
  out.push('  </picture>');
  out.push('</div>');
  out.push('');

  // 1. header card
  out.push(...cardPicture('profile/cards/header', headerAlt, '100%'));
  out.push('');

  // 2. stats cards (local light/dark svg)
  out.push(...cardPicture('profile/cards/stats', statsAlt, '100%'));
  out.push('');

  // 3. portfolio
  if (portfolio) {
    out.push(`<a href="${esc(portfolio.url)}">`);
    out.push(...cardPicture('profile/cards/portfolio', portfolio.alt, '100%'));
    out.push('</a>');
    out.push('');
  }

  // 4. github activity
  out.push(...cardPicture('profile/cards/activity', activityAlt, '100%'));
  out.push('');

  // 5. footer
  out.push(...cardPicture('profile/cards/footer', footerAlt, '100%'));
  out.push('');
  return out.join('\n');
}

// ---------------------------------------------------------------------------
// main
// ---------------------------------------------------------------------------

async function exists(file) {
  try {
    await fs.access(file);
    return true;
  } catch {
    return false;
  }
}

function resolvePortfolio() {
  const p = config.portfolio;
  if (!p || typeof p !== 'object') return null;
  const url = String(p.url || '').trim();
  if (!url) return null;
  return {
    label: String(p.label || 'PORTFOLIO').toUpperCase(),
    url,
    alt: String(p.alt || "Ian Junio's Portfolio"),
    caption: String(p.caption || url.replace(/^https?:\/\//, '').replace(/\/$/, '')),
  };
}

async function main() {
  await fs.mkdir(CARDS_DIR, { recursive: true });

  const pixelAvailable = await exists(FONT_PIXEL);
  if (!pixelAvailable) {
    console.warn('render: GeistPixel-Square.ttf not found — big numbers and headings fall back to uppercase Geist Mono.');
  }

  const photo = await buildPortrait();
  const loaded = await loadCalendar();
  const days = flattenDays(loaded);
  const calendar = { ...loaded, levels: computeLevels(days) };
  const streak = longestStreak(days);
  const statsData = resolveStats(calendar, loaded.raw);
  const portfolio = resolvePortfolio();

  const files = [];
  for (const theme of ['light', 'dark']) {
    files.push([`header-${theme}.svg`, await renderHeader(theme, photo, pixelAvailable)]);
    files.push([`stats-${theme}.svg`, await renderStats(theme, statsData, pixelAvailable)]);
    files.push([`activity-${theme}.svg`, await renderActivity(theme, calendar, pixelAvailable, streak)]);
    files.push([`footer-${theme}.svg`, await renderFooter(theme, pixelAvailable)]);
    if (portfolio) {
      files.push([`portfolio-${theme}.svg`, await renderPortfolio(theme, pixelAvailable)]);
    }
  }
  for (const [name, content] of files) {
    await fs.writeFile(path.join(CARDS_DIR, name), content, 'utf8');
    console.log(`render: wrote profile/cards/${name} (${(Buffer.byteLength(content) / 1024).toFixed(1)} KB)`);
  }

  if (process.argv.includes('--write-readme')) {
    const readme = buildReadme(calendar, streak, statsData, portfolio);
    await fs.writeFile(path.join(ROOT, 'README.md'), readme, 'utf8');
    console.log('render: wrote README.md');
  }
  console.log(
    `render: using ${calendar.sample ? 'SAMPLE' : 'REAL'} data — ${fmtInt(calendar.total)} contributions in the last year, longest streak ${streak.length} ${streak.length === 1 ? 'day' : 'days'} (${statsData.sample ? 'SAMPLE' : 'REAL'} stats)`,
  );
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main();
}

export {
  renderHeader,
  renderStats,
  renderActivity,
  renderFooter,
  renderPortfolio,
  buildPortrait,
  sampleCalendar,
  normalizeCalendar,
  computeLevels,
  longestStreak,
  THEMES,
};
