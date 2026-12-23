// Team color themes. Each person can pick their team; the whole site re-tints to it.
// Only colors and names: no logos. Shared by the browser (and the server, for validation).

// dark: the color the backgrounds are tinted with; c1: buttons and highlights; c2: tabs, stripes and accents.
// emoji: a stand-in mascot for the header.
export const TEAMS = {
  ARI: { name: 'Arizona Cardinals', dark: '#4a0f20', c1: '#97233f', c2: '#ffb612', emoji: '🐦' },
  ATL: { name: 'Atlanta Falcons', dark: '#2e1b1f', c1: '#a71930', c2: '#a5acaf', emoji: '🦅' },
  BAL: { name: 'Baltimore Ravens', dark: '#241773', c1: '#5a3fc0', c2: '#9e7c0c', emoji: '🐦‍⬛' },
  BUF: { name: 'Buffalo Bills', dark: '#0c2340', c1: '#00338d', c2: '#c60c30', emoji: '🦬' },
  CAR: { name: 'Carolina Panthers', dark: '#0b1c26', c1: '#0085ca', c2: '#bfc0bf', emoji: '🐆' },
  CHI: { name: 'Chicago Bears', dark: '#0b162a', c1: '#c83803', c2: '#c83803', emoji: '🐻' },
  CIN: { name: 'Cincinnati Bengals', dark: '#2a1a10', c1: '#fb4f14', c2: '#fb4f14', emoji: '🐅' },
  CLE: { name: 'Cleveland Browns', dark: '#311d00', c1: '#ff3c00', c2: '#ff3c00', emoji: '🐶' },
  DAL: { name: 'Dallas Cowboys', dark: '#041e42', c1: '#003594', c2: '#869397', emoji: '🤠' },
  DEN: { name: 'Denver Broncos', dark: '#002244', c1: '#fb4f14', c2: '#fb4f14', emoji: '🐴' },
  DET: { name: 'Detroit Lions', dark: '#0a2233', c1: '#0076b6', c2: '#b0b7bc', emoji: '🦁' },
  GB: { name: 'Green Bay Packers', dark: '#203731', c1: '#ffb612', c2: '#ffb612', emoji: '🧀' },
  HOU: { name: 'Houston Texans', dark: '#03202f', c1: '#a71930', c2: '#a71930', emoji: '🐂' },
  IND: { name: 'Indianapolis Colts', dark: '#002c5f', c1: '#0a4ea3', c2: '#a2aaad', emoji: '🐎' },
  JAX: { name: 'Jacksonville Jaguars', dark: '#101820', c1: '#006778', c2: '#d7a22a', emoji: '🐆' },
  KC: { name: 'Kansas City Chiefs', dark: '#3a0d14', c1: '#e31837', c2: '#ffb81c', emoji: '🏹' },
  LV: { name: 'Las Vegas Raiders', dark: '#202124', c1: '#a5acaf', c2: '#a5acaf', emoji: '🏴‍☠️' },
  LAC: { name: 'Los Angeles Chargers', dark: '#002a5e', c1: '#0080c6', c2: '#ffc20e', emoji: '⚡' },
  LAR: { name: 'Los Angeles Rams', dark: '#003594', c1: '#1c56c9', c2: '#ffd100', emoji: '🐏' },
  MIA: { name: 'Miami Dolphins', dark: '#0b2b30', c1: '#008e97', c2: '#fc4c02', emoji: '🐬' },
  MIN: { name: 'Minnesota Vikings', dark: '#4f2683', c1: '#6a3bb0', c2: '#ffc62f', emoji: '🛡️' },
  NE: { name: 'New England Patriots', dark: '#002244', c1: '#c60c30', c2: '#b0b7bc', emoji: '🎖️' },
  NO: { name: 'New Orleans Saints', dark: '#24201a', c1: '#d3bc8d', c2: '#d3bc8d', emoji: '⚜️' },
  NYG: { name: 'New York Giants', dark: '#0b2265', c1: '#1a3fa6', c2: '#a71930', emoji: '🗽' },
  NYJ: { name: 'New York Jets', dark: '#125740', c1: '#1a7a5a', c2: '#ffffff', emoji: '✈️' },
  PHI: { name: 'Philadelphia Eagles', dark: '#004c54', c1: '#00707b', c2: '#a5acaf', emoji: '🦅' },
  PIT: { name: 'Pittsburgh Steelers', dark: '#26231a', c1: '#ffb612', c2: '#ffb612', emoji: '⚙️' },
  SF: { name: 'San Francisco 49ers', dark: '#3b0f0f', c1: '#aa0000', c2: '#b3995d', emoji: '⛏️' },
  SEA: { name: 'Seattle Seahawks', dark: '#002244', c1: '#69be28', c2: '#69be28', emoji: '🌊' },
  TB: { name: 'Tampa Bay Buccaneers', dark: '#34302b', c1: '#d50a0a', c2: '#ff7900', emoji: '🏴‍☠️' },
  TEN: { name: 'Tennessee Titans', dark: '#0c2340', c1: '#4b92db', c2: '#c8102e', emoji: '🔱' },
  WAS: { name: 'Washington Commanders', dark: '#5a1414', c1: '#8b1e1e', c2: '#ffb612', emoji: '🎖️' },
};
export const DEFAULT_TEAM = 'BUF';

// ---- color math ----
const hex2rgb = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
const rgb2hex = (c) => '#' + c.map((v) => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, '0')).join('');
function rgb2hsl([r, g, b]) {
  r /= 255; g /= 255; b /= 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b), l = (max + min) / 2;
  if (max === min) return [0, 0, l * 100];
  const d = max - min, s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  const h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [h * 60, s * 100, l * 100];
}
function hsl(h, s, l) {
  s /= 100; l /= 100;
  const k = (n) => (n + h / 30) % 12, a = s * Math.min(l, 1 - l);
  const f = (n) => l - a * Math.max(-1, Math.min(k(n) - 3, 9 - k(n), 1));
  return rgb2hex([f(0) * 255, f(8) * 255, f(4) * 255]);
}
const lum = (hex) => {
  const [r, g, b] = hex2rgb(hex).map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
export const contrast = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((m, n) => n - m); return (x + 0.05) / (y + 0.05); };
// Lighten a color (keeping its hue) until it has `min` contrast against `bg`
function liftTo(hex, bg, min) {
  const [h, s, l0] = rgb2hsl(hex2rgb(hex));
  for (let l = l0; l <= 96; l += 2) { const c = hsl(h, s, l); if (contrast(c, bg) >= min) return c; }
  return '#ffffff';
}
const inkFor = (bg) => (contrast('#ffffff', bg) >= 4 ? '#ffffff' : '#0b0d12');

// The Bills theme is hand-tuned; every other team's palette is generated from its colors.
const BILLS = {
  '--team-1': '#00338d', '--team-2': '#c60c30', '--team-dark': '#0c2340',
  '--bg': '#071730', '--bg2': '#0b1f42', '--card': '#0f2853', '--line': '#1e3d74', '--line-soft': '#17305f', '--line-strong': '#33589a', '--hover': '#143569',
  '--muted': '#97a9cf', '--accent': '#2563eb', '--accent-hover': '#1d4ed8', '--accent-ink': '#ffffff', '--accent2': '#ff4d68', '--tab-ink': '#ffffff',
  '--link': '#8fb4ff', '--focus': '#5b8cff', '--toast': '#0b2a6b',
};
export function paletteFor(abbr) {
  const t = TEAMS[abbr];
  if (!t || abbr === 'BUF') return BILLS;
  const [h, s0] = rgb2hsl(hex2rgb(t.dark));
  const s = Math.min(s0, 70);
  const card = hsl(h, s * 0.95, 18), bg = hsl(h, s, 10);
  // Buttons: the team's main color, lifted just enough to stand out from the cards
  const accent = contrast(t.c1, card) >= 1.9 ? t.c1 : liftTo(t.c1, card, 1.9);
  const [ah, as, al] = rgb2hsl(hex2rgb(accent));
  // Tab highlight: the second color, if it stands out from the page
  const tab = contrast(t.c2, bg) >= 2 ? t.c2 : liftTo(t.c2, bg, 2);
  return {
    '--team-1': t.c1, '--team-2': tab, '--team-dark': hsl(h, s, 14),
    '--bg': bg, '--bg2': hsl(h, s, 13), '--card': card, '--line': hsl(h, s * 0.8, 28), '--line-soft': hsl(h, s * 0.8, 23),
    '--line-strong': hsl(h, s * 0.7, 40), '--hover': hsl(h, s * 0.9, 24), '--muted': liftTo(hsl(h, Math.min(s, 30), 60), card, 5),
    '--accent': accent, '--accent-hover': hsl(ah, as, Math.max(0, al - 8)), '--accent-ink': inkFor(accent),
    '--accent2': liftTo(t.c2, card, 4.5), '--tab-ink': inkFor(tab),
    '--link': liftTo(accent, card, 5.5), '--focus': liftTo(accent, bg, 3), '--toast': hsl(ah, Math.min(as, 70), 22),
  };
}

// Apply a team's colors to the page, and remember them so the next visit paints in them right away.
export function applyTheme(abbr) {
  const pal = paletteFor(abbr);
  const root = document.documentElement.style;
  for (const [k, v] of Object.entries(pal)) root.setProperty(k, v);
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', pal['--team-dark']);
  const em = document.querySelector('.mascot');
  if (em) em.textContent = (TEAMS[abbr] || TEAMS[DEFAULT_TEAM]).emoji;
  try { localStorage.setItem('theme', JSON.stringify({ abbr, pal })); } catch {}
}
