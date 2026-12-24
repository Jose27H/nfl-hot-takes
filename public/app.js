// Hot Takes HQ — frontend. No framework, no build step.
import { computeBoard, tierOf, groupTierBreaks, normalizeTiers, tierLabel, ELITE_SIZE, GRADE_DEPTH } from './consensus.js';
import { lineChart, barChart } from './charts.js';
import { TEAMS, DEFAULT_TEAM, applyTheme, paletteFor } from './themes.js';
const POS_NAMES = { QB: 'Quarterbacks', RB: 'Running Backs', WR: 'Wide Receivers', TE: 'Tight Ends' };
let ME = null, STATE = null, POSITIONS = ['QB', 'RB', 'WR', 'TE'], NEEDS_CODE = false, USERS = [];
// Categorical palette (validated for CVD + contrast on the card surface). Color follows the person, never their rank.
const PALETTE = ['#338ced', '#e76624', '#00a888', '#d28e05', '#e24d8b', '#0aac23', '#9887ef', '#eb6263'];
const GROUP_COLOR = '#8b99b8';
const colorFor = (uid) => { const i = USERS.findIndex((u) => u.id === uid); return i >= 0 && i < PALETTE.length ? PALETTE[i] : GROUP_COLOR; };
const userById = (uid) => USERS.find((u) => u.id === uid);
const nameOf = (uid) => userById(uid)?.displayName || 'Someone';
const userLink = (uid) => { const u = userById(uid); return u ? h('a', { href: `#/u/${u.id}` }, u.displayName) : 'Someone'; };
const swatch = (uid) => h('span', { class: 'swatch', style: `background:${colorFor(uid)}` });
// The Analytics Department 📸 — a captioned polaroid for roasting whoever's losing.
const ROAST_CAPTIONS = [
  (n) => `Live look at ${n} doing their research`,
  (n) => `${n}'s analytics department, hard at work`,
  (n) => `Exclusive footage: ${n} checking the injury report`,
  (n) => `${n} after seeing their grades`,
];
function roastPhoto(caption, extraClass = '') {
  return h('figure', { class: 'polaroid ' + extraClass },
    h('img', { src: '/img/analytics-dept.jpg', alt: 'The analytics department', loading: 'lazy' }),
    h('figcaption', {}, caption));
}
const roastFor = (name, seed = 0) => ROAST_CAPTIONS[Math.abs(seed) % ROAST_CAPTIONS.length](name);
const pctFmt = (g) => (g && g.pairs ? `${Math.round((g.correct / g.pairs) * 100)}%` : '—');
const playerCache = {}; // pos -> players[]
let dirty = false;      // unsaved ranking edits

// ---------- tiny helpers ----------
function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else if (k === 'style') el.style.cssText = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat(Infinity)) {
    if (kid == null || kid === false) continue;
    el.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
  }
  return el;
}
async function api(path, opts = {}) {
  const res = await fetch(path, {
    method: opts.method || 'GET',
    headers: { 'Content-Type': 'application/json' },
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || `Error ${res.status}`), { status: res.status });
  return data;
}
function toast(msg, bad = false) {
  const t = document.getElementById('toast');
  t.textContent = msg; t.className = 'toast show' + (bad ? ' bad' : '');
  clearTimeout(toast.t); toast.t = setTimeout(() => (t.className = 'toast'), 2600);
}
const periodLabel = (p) => (p ? `${Math.floor(p / 100)} · Week ${p % 100}` : '—');
const headshot = (p) => p && !p.custom
  ? h('img', { class: 'head', src: `https://sleepercdn.com/content/nfl/players/thumb/${encodeURIComponent(p.id)}.jpg`, alt: '', loading: 'lazy', onerror: (e) => e.target.classList.add('gone') })
  : h('span', { class: 'head fake' }, '👤');
const playerName = (p, id) => (p ? p.name : `Unknown (${id})`);
const plink = (p, id) => h('a', { class: 'plink', href: `#/p/${encodeURIComponent(id)}` }, playerName(p, id));
const teamTag = (p) => h('span', { class: 'team' }, p?.team || '—');
function posTabs(active, hrefFor, mark = () => null) {
  return h('div', { class: 'tabs' }, POSITIONS.map((pos) =>
    h('a', { href: hrefFor(pos), class: pos === active ? 'tab active' : 'tab' }, pos, mark(pos) && h('span', { class: 'tab-mark' }, mark(pos)))));
}

// ---------- ranking "hype": live reactions, progress, haptics, confetti ----------
const buzz = (pattern) => { try { navigator.vibrate?.(pattern); } catch {} }; // Android only; iOS Safari ignores it
const calm = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];
const lastName = (p, id) => { const n = playerName(p, id).split(' '); return n.length > 1 ? n.slice(1).join(' ') : n[0]; };
function confetti() {
  if (calm()) return;
  const css = getComputedStyle(document.documentElement), v = (k) => css.getPropertyValue(k).trim();
  const colors = [v('--team-1'), v('--team-2'), '#ffffff', v('--accent'), v('--accent2')];
  const box = h('div', { class: 'confetti', 'aria-hidden': 'true' });
  for (let i = 0; i < 60; i++) {
    box.append(h('i', { style: `left:${Math.random() * 100}%;background:${pick(colors)};animation-delay:${Math.random() * 0.25}s;` +
      `--dx:${(Math.random() - 0.5) * 160}px;--r:${Math.random() * 720 - 360}deg;animation-duration:${1.2 + Math.random() * 0.9}s` }));
  }
  document.body.append(box);
  setTimeout(() => box.remove(), 2600);
}
// The sticky hype bar, shared by the ranking screen and the board.
function makeHype(action) {
  const fill = h('div', { class: 'hype-fill' });
  const count = h('b', {});
  const spice = h('span', { class: 'hype-spice' });
  const bubble = h('div', { class: 'hype-bubble', 'aria-live': 'polite' });
  const el = h('div', { class: 'hype' },
    h('div', { class: 'hype-top' }, h('span', { class: 'hype-count' }, count), spice, action),
    h('div', { class: 'hype-track' }, fill), bubble);
  return {
    el, bubble,
    say(content, kind = '') {
      bubble.replaceChildren(...[].concat(content));
      bubble.className = 'hype-bubble show ' + kind;
      if (!calm()) { bubble.classList.remove('pop'); void bubble.offsetWidth; bubble.classList.add('pop'); }
    },
    progress(n, depth) {
      count.textContent = n >= depth ? `${depth}/${depth} ✓${n > depth ? ` +${n - depth}` : ''}` : `${n}/${depth} ranked`;
      fill.style.width = `${Math.min(1, n / depth) * 100}%`;
      el.classList.toggle('complete', n >= depth);
    },
    spice(d) { spice.textContent = d == null ? '' : `${SPICE.find(([max]) => d < max)[1]} · ${d.toFixed(1)} off the group`; },
  };
}
// A player the group's board doesn't have yet (nobody else ranked him, or too few did)
function offBoardLine(others, id, nm, mine) {
  const n = others.filter((e) => e.list.includes(id)).length;
  return n ? `👀 ${nm} at #${mine}. Only ${n} other${n > 1 ? 's' : ''} ranked him, so he's not on the board yet.`
    : pick([`👀 Nobody else has ranked ${nm}. Trailblazer or lunatic?`, `👀 ${nm}? Nobody else even has him ranked.`]);
}
const SPICE = [[1.5, '🐑 Sheep'], [3, '😐 Reasonable'], [5, '🌶️ Spicy'], [8, '🔥 Arsonist'], [Infinity, '☢️ Unhinged']];
const MILESTONES = [
  [0.25, ['Quarter of the way. Keep cooking.', 'First quarter done. No punting now.']],
  [0.5, ['Halftime. Get back out there.', 'Halfway. No kneeling it out.']],
  [0.75, ['Red zone. Punch it in.', 'Two-minute drill. Almost there.']],
];
async function getPlayers(pos) {
  if (!playerCache[pos]) {
    const r = await api(`/api/players?pos=${pos}`);
    playerCache[pos] = r.players;
    playerCache[pos + ':playedOnly'] = r.playedOnly;
  }
  return playerCache[pos];
}
async function copyText(text) {
  try { await navigator.clipboard.writeText(text); toast('Copied — go start a fight 🥊'); }
  catch { prompt('Copy this:', text); }
}

// ---------- consensus helpers (core math lives in consensus.js) ----------
function hotTakes(board, players, limit = 6) {
  if (board.lists.length < 2) return [];
  const takes = [];
  for (const e of board.lists) {
    e.list.forEach((id, i) => {
      const mine = i + 1, cons = board.byId[id]?.rank, diff = cons - mine;
      if (!cons || Math.abs(diff) < 3) return;
      takes.push({ who: e, id, mine, cons, diff, heat: Math.abs(diff) / Math.sqrt(Math.min(mine, cons)) });
    });
  }
  takes.sort((a, b) => b.heat - a.heat);
  const seen = new Set(), out = [];
  for (const t of takes) { const k = t.who.userId + ':' + t.id; if (!seen.has(k)) { seen.add(k); out.push(t); } if (out.length >= limit) break; }
  return out;
}
// Average # of spots two people disagree by, over the players either of them has in their top 12.
function distance(a, b) {
  const top = new Set([...a.list.slice(0, 12), ...b.list.slice(0, 12)]);
  if (!top.size) return null;
  let s = 0;
  for (const id of top) {
    const ra = a.list.includes(id) ? a.list.indexOf(id) + 1 : a.list.length + 1;
    const rb = b.list.includes(id) ? b.list.indexOf(id) + 1 : b.list.length + 1;
    s += Math.abs(ra - rb);
  }
  return s / top.size;
}

// ---------- chrome ----------
function renderNav() {
  const nav = document.getElementById('nav');
  nav.replaceChildren();
  const route = location.hash.split('/')[1] || 'board';
  const link = (href, label, key, short) => h('a', { href, class: route === key ? 'active' : '' },
    short ? [h('span', { class: 'long' }, label), h('span', { class: 'short' }, short)] : label);
  if (ME) {
    nav.append(
      link('#/board/QB', 'The Board', 'board', 'Board'),
      link('#/rank/QB', 'My Rankings', 'rank', 'Rank'),
      link('#/compare/QB', 'Compare', 'compare', '⚔️'),
      link('#/standings', 'Who Knows Ball', 'standings', 'Standings'),
      link('#/recap', 'Weekly Recap', 'recap', 'Recap'),
      link('#/account', ME.displayName, 'account', '👤'),
    );
  } else nav.append(link('#/login', 'Log in', 'login'));
  const wb = document.getElementById('weekbar');
  if (!STATE) { wb.textContent = ''; return; }
  const lock = STATE.nextLock
    ? ` · Week ${STATE.nextLock.week} grades lock ${new Date(STATE.nextLock.at).toLocaleString([], { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}`
    : '';
  wb.textContent = `${STATE.season} season · ${STATE.week ? `Week ${STATE.week}` : 'Offseason'}${lock}`;
}

// Sign-up: pick your team's colors (previews live; Bills by default)
function signupTeamPicker() {
  const start = currentLocalTeam();
  const input = h('input', { type: 'hidden', name: 'theme', value: start });
  const label = h('b', {});
  const show = (abbr) => (label.textContent = `${TEAMS[abbr].emoji} ${TEAMS[abbr].name.split(' ').pop()}`);
  const grid = teamGrid(start, (abbr) => { input.value = abbr; grid.set(abbr); applyTheme(abbr); show(abbr); buzz(12); });
  show(start);
  applyTheme(start);
  return h('details', { class: 'team-details' },
    h('summary', {}, h('span', {}, 'Team colors: ', label), h('span', { class: 'muted small' }, 'tap to change')),
    h('p', { class: 'muted small' }, 'The whole site shows in your team\'s colors. You can change it later.'),
    grid.el, input);
}

// ---------- views ----------
function viewLogin(mode = 'login') {
  const err = h('p', { class: 'error' });
  const form = h('form', { class: 'card auth' },
    h('h1', {}, mode === 'login' ? 'Welcome back' : 'Join the group'),
    h('p', { class: 'muted' }, mode === 'login' ? 'Log in to defend your takes.' : 'Make an account so your bad opinions are on the record.'),
    h('label', {}, 'Username', h('input', { name: 'username', autocomplete: 'username', required: true, autocapitalize: 'none' })),
    mode === 'signup' && h('label', {}, 'Display name', h('input', { name: 'displayName', placeholder: 'What your friends call you', maxlength: 30, required: true }),
      h('span', { class: 'muted small' }, 'Everyone sees this. Your username stays private.')),
    h('label', {}, 'Password', h('input', { name: 'password', type: 'password', autocomplete: mode === 'login' ? 'current-password' : 'new-password', required: true, minlength: mode === 'signup' ? 6 : null })),
    mode === 'signup' && NEEDS_CODE && h('label', {}, 'Group code', h('input', { name: 'code', required: true, placeholder: 'Ask whoever set this up' })),
    mode === 'signup' && signupTeamPicker(),
    err,
    h('button', { class: 'btn primary wide', type: 'submit' }, mode === 'login' ? 'Log in' : 'Create account'),
    h('p', { class: 'muted center' }, mode === 'login'
      ? ['New here? ', h('a', { href: '#/signup' }, 'Make an account')]
      : ['Already have one? ', h('a', { href: '#/login' }, 'Log in')]),
  );
  const wrap = h('div', { class: 'login-wrap' }, form,
    roastPhoto('Hot Takes HQ Head of Analytics. He has seen your QB rankings.', 'login-polaroid'));
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const body = Object.fromEntries(new FormData(form));
    if (mode === 'signup') body.theme = currentLocalTeam(); // whatever they picked, here or from the header
    try {
      await api(mode === 'login' ? '/api/login' : '/api/signup', { method: 'POST', body });
      await boot();
      if (!ME) throw new Error("Logged in, but your browser didn't keep the login cookie. Open the site at its https:// address (not http://) and make sure cookies are allowed.");
      go(mode === 'signup' ? '#/rank/QB' : '#/board/QB');
    } catch (ex) { err.textContent = ex.message; }
  });
  return wrap;
}

async function viewRank(pos) {
  if (!POSITIONS.includes(pos)) pos = 'QB';
  const [{ rankings, players: known }, pool, boardData] = await Promise.all([
    api('/api/my-rankings'), getPlayers(pos), api(`/api/board?pos=${pos}`).catch(() => null)]);
  // The group without me, to react to each move against
  const others = (boardData?.current || []).filter((e) => e.userId !== ME.id && e.list.length);
  const group = computeBoard(others);
  const depth = GRADE_DEPTH[pos];
  const doneFor = (p) => rankings[p].period === STATE.period && rankings[p].list.length >= GRADE_DEPTH[p];
  const playedOnly = playerCache[pos + ':playedOnly'];
  const byId = { ...known };
  for (const p of pool) byId[p.id] = p;
  let list = [...rankings[pos].list];
  let tiers = new Set(rankings[pos].tiers || []); // indices where a new tier starts
  const saved = rankings[pos];
  dirty = false;

  const listEl = h('ol', { class: 'mylist' });
  const status = h('span', { class: 'muted small' });
  const saveBtn = h('button', { class: 'btn primary', onclick: save }, 'Save rankings');
  const search = h('input', { type: 'search', placeholder: `Search ${POS_NAMES[pos].toLowerCase()}…`, oninput: drawPool });
  const poolEl = h('div', { class: 'pool' });

  // ---- sticky hype bar ----
  const miniSave = h('button', { class: 'btn primary hype-save', onclick: () => save() }, 'Save');
  const bar = makeHype(miniSave), hype = bar.el, say = bar.say;
  let lastFrac = Math.min(1, list.length / depth), celebrated = list.length >= depth;
  function drawHype() {
    bar.progress(list.length, depth);
    miniSave.hidden = !dirty;
    bar.spice(others.length && list.length ? distance({ list }, { list: group.rows.map((r) => r.id) }) : null);
  }
  // React to the player just added or moved: compare with the group, buzz, and celebrate milestones.
  function react(id) {
    drawHype();
    const n = list.length, frac = Math.min(1, n / depth);
    const crossed = MILESTONES.filter(([m]) => lastFrac < m && frac >= m).pop();
    lastFrac = frac;
    if (n >= depth && !celebrated) {
      celebrated = true; confetti(); buzz([30, 60, 30, 60, 120]);
      return say([`🏈 TOUCHDOWN. Your top ${depth} is set. `, h('b', {}, 'Hit Save to lock it in.')], 'big');
    }
    const p = byId[id], mine = list.indexOf(id) + 1, nm = lastName(p, id);
    const g = group.byId[id]?.rank;
    let msg, kind = '';
    if (!others.length) msg = pick([`${nm} at #${mine}. Nobody else has ranked yet. You set the line.`, `${nm} #${mine}. First one in, no one to argue with yet.`]);
    else if (!g) { msg = offBoardLine(others, id, nm, mine); kind = 'hot'; }
    else {
      const diff = g - mine;
      if (Math.abs(diff) >= 8) { msg = `☢️ Nuclear take: ${nm} at #${mine}. Group has him #${g}.`; kind = 'nuke'; }
      else if (Math.abs(diff) >= 3) { msg = `${diff > 0 ? '🔥 Hot take' : '🧊 Cold take'}: ${nm} at #${mine}. Group has him #${g}.`; kind = 'hot'; }
      else if (diff === 0) msg = pick([`🤝 ${nm} at #${mine}. Exactly where the group has him.`, `🐑 ${nm} #${mine}. Same as everyone. Brave.`]);
      else msg = `✅ ${nm} at #${mine}. Group says #${g}.`;
    }
    if (crossed) msg += ' · ' + pick(crossed[1]);
    buzz(kind === 'nuke' ? [40, 50, 40, 50, 40] : kind === 'hot' ? [25, 40, 25] : 10);
    say(msg, kind);
  }

  function markDirty() { dirty = true; drawStatus(); drawHype(); }
  function drawStatus() {
    status.textContent = dirty ? 'Unsaved changes'
      : saved.period
        ? (saved.period !== STATE.period
          ? `Carried over from week ${saved.period % 100} — it counts for week ${STATE.week} automatically. Edit & save anytime to change it.`
          : `Saved · ${periodLabel(saved.period)}`)
        : 'Not ranked yet';
    status.classList.toggle('warn', dirty);
  }
  function move(i, j) {
    if (j < 0 || j >= list.length) return;
    const [x] = list.splice(i, 1); list.splice(j, 0, x); markDirty(); drawList(); react(x);
  }
  function cleanTiers() { tiers = new Set([...tiers].filter((t) => t >= 1 && t < list.length)); }
  const shownTiers = () => normalizeTiers([...tiers], list.length); // explicit breaks + the Elite cap
  function toggleTier(i) { tiers.has(i) ? tiers.delete(i) : tiers.add(i); markDirty(); drawList(); }
  function removeAt(i) {
    list.splice(i, 1);
    tiers = new Set([...tiers].map((t) => (t > i ? t - 1 : t)));
    cleanTiers(); markDirty(); drawList(); drawPool(); lastFrac = Math.min(1, list.length / depth);
  }
  // Where the group has him, when you're 3+ spots off
  function grpTag(id, mine) {
    const g = group.byId[id]?.rank;
    if (!others.length || (g && Math.abs(g - mine) < 3)) return null;
    return h('span', { class: `tag ${!g ? 'lo' : g > mine ? 'hi' : 'lo'}`, title: g ? `The group has him #${g}` : 'Not on the group board yet' }, g ? `grp #${g}` : 'grp —');
  }
  function drawList() {
    cleanTiers();
    const shown = shownTiers();
    const eliteCap = (i) => i <= ELITE_SIZE; // Elite is fixed: always the top 3, line after #3 is automatic
    listEl.replaceChildren(...list.flatMap((id, i) => {
      const p = byId[id];
      const sep = i === 0 ? h('li', { class: 'tier-sep' }, h('span', {}, `${tierLabel(1)} (top ${ELITE_SIZE})`))
        : shown.includes(i) && h('li', { class: 'tier-sep' },
          h('span', {}, tierLabel(tierOf(i, shown))),
          eliteCap(i) ? null : h('button', { class: 'icon', title: 'Remove this tier break', 'aria-label': 'Remove tier break', onclick: () => { tiers.delete(i); markDirty(); drawList(); } }, '✕'));
      const li = h('li', { class: 'row', 'data-id': id },
        h('span', { class: 'handle', title: 'Drag to reorder', 'aria-hidden': 'true' }, '⠿'),
        h('button', { class: 'num', title: 'Move to a specific spot', onclick: () => {
          const to = parseInt(prompt(`Move ${playerName(p, id)} to which spot? (1–${list.length})`, i + 1), 10);
          if (to >= 1 && to <= list.length) move(i, to - 1);
        } }, i + 1),
        headshot(p),
        h('span', { class: 'name' }, playerName(p, id), ' ', teamTag(p), grpTag(id, i + 1)),
        h('span', { class: 'ctrls' },
          h('button', { class: 'icon', title: 'Up', 'aria-label': 'Move up', onclick: () => move(i, i - 1), disabled: i === 0 }, '▲'),
          h('button', { class: 'icon', title: 'Down', 'aria-label': 'Move down', onclick: () => move(i, i + 1), disabled: i === list.length - 1 }, '▼'),
          i > 0 && h('button', { class: 'icon tierbtn' + (shown.includes(i) ? ' on' : ''), disabled: eliteCap(i),
            title: eliteCap(i) ? `Elite is always the top ${ELITE_SIZE}` : 'Start a new tier at this player', 'aria-label': 'Toggle tier break', onclick: () => toggleTier(i) }, '✂'),
          h('button', { class: 'icon x', title: 'Remove', 'aria-label': 'Remove', onclick: () => removeAt(i) }, '✕')),
      );
      return sep ? [sep, li] : [li];
    }));
    if (!list.length) listEl.append(h('li', { class: 'empty muted' }, 'Tap players on the right to start your list. Best first.'));
    enableDrag(listEl, (from, to) => move(from, to));
  }
  function drawPool() {
    const q = search.value.trim().toLowerCase();
    const inList = new Set(list);
    const matches = pool.filter((p) => !inList.has(p.id) && (!q || p.name.toLowerCase().includes(q) || (p.team || '').toLowerCase() === q));
    poolEl.replaceChildren(...matches.slice(0, 60).map((p) =>
      h('button', { class: 'poolrow', onclick: () => { list.push(p.id); markDirty(); drawList(); drawPool(); react(p.id); } },
        headshot(p), h('span', { class: 'name' }, p.name), teamTag(p), h('span', { class: 'add' }, '+'))));
    if (!matches.length) poolEl.append(h('p', { class: 'muted small pad' }, q ? 'Nobody matches. Add them below 👇' : 'Everyone is ranked. Absolute madman.'));
  }
  async function save() {
    try {
      saveBtn.disabled = true;
      const r = await api('/api/rankings', { method: 'PUT', body: { pos, list, tiers: shownTiers() } });
      saved.period = r.period; saved.list = [...list]; dirty = false; drawStatus(); drawHype();
      tabsEl.replaceChildren(...posTabs(pos, (p) => `#/rank/${p}`, (p) => (doneFor(p) ? '✓' : null)).childNodes); toast(`${pos} rankings saved for week ${r.period % 100} ✅`);
      buzz(15);
      const next = [...POSITIONS.slice(POSITIONS.indexOf(pos) + 1), ...POSITIONS.slice(0, POSITIONS.indexOf(pos))].find((p) => !doneFor(p));
      if (list.length >= depth) say(next
        ? ['🔒 Locked in. ', h('a', { class: 'btn primary hype-next', href: `#/rank/${next}` }, `Next up: ${POS_NAMES[next]} →`)]
        : ['🏆 All four positions done. ', h('a', { class: 'btn primary hype-next', href: '#/board/QB' }, 'See the board →')], 'big');
      else say(`Saved. ${depth - list.length} more and your full top ${depth} gets graded.`);
    } catch (e) { toast(e.message, true); } finally { saveBtn.disabled = false; }
  }
  const custom = h('form', { class: 'custom' },
    h('input', { name: 'name', placeholder: 'Missing someone? Name', required: true, maxlength: 50 }),
    h('input', { name: 'team', placeholder: 'Team', maxlength: 4, size: 4 }),
    h('button', { class: 'btn', type: 'submit' }, 'Add'));
  custom.addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(custom));
    try {
      const { player } = await api('/api/players', { method: 'POST', body: { ...f, pos } });
      if (!pool.some((p) => p.id === player.id)) pool.unshift(player);
      byId[player.id] = player;
      if (!list.includes(player.id)) list.push(player.id);
      custom.reset(); markDirty(); drawList(); drawPool(); react(player.id);
    } catch (ex) { toast(ex.message, true); }
  });
  const share = () => copyText(`My ${pos} rankings (${periodLabel(STATE.period)}):\n` +
    list.map((id, i) => { const sh = shownTiers(); return `${i === 0 || sh.includes(i) ? `— ${tierLabel(tierOf(i, sh))} —\n` : ''}${i + 1}. ${playerName(byId[id], id)}`; }).join('\n'));

  const tabsEl = posTabs(pos, (p) => `#/rank/${p}`, (p) => (doneFor(p) ? '✓' : null));
  drawList(); drawPool(); drawStatus(); drawHype();
  say(list.length >= depth ? (others.length ? `Your top ${depth} is in. Shuffle it and see who you're fighting with.` : `Your top ${depth} is in.`)
    : list.length ? `${depth - list.length} to go. Top ${depth} get graded against real points.`
    : `Tap players below, best first. Top ${depth} get graded against real points.`);
  return h('section', {},
    h('div', { class: 'head-row' },
      h('h1', {}, 'My ', POS_NAMES[pos]),
      tabsEl),
    hype,
    h('div', { class: 'rank-grid' },
      h('div', { class: 'card' },
        h('div', { class: 'card-head' }, h('div', {}, h('h2', {}, 'Your list'), status),
          h('div', { class: 'btns' }, h('button', { class: 'btn ghost', onclick: share, disabled: !list.length }, 'Copy'), saveBtn)),
        listEl,
        list.length > 0 && h('p', { class: 'muted small' }, `Drag ⠿, use the arrows, or tap a number to jump. ✂ starts a new tier at that player — Elite is always your top ${ELITE_SIZE}. Rank as many as you want (max 100).`)),
      h('div', { class: 'card' },
        h('h2', {}, 'Add players'),
        h('p', { class: 'muted small' }, 'Sorted by fantasy popularity. Search by name or team (e.g. "KC").',
          playedOnly ? ' Only players who have played this season.' : ''),
        search, poolEl, custom)),
  );
}

// Pointer-based drag reordering (works with mouse and touch).
function enableDrag(listEl, onDrop) {
  listEl.querySelectorAll('.handle').forEach((handle) => {
    handle.addEventListener('pointerdown', (e) => {
      const li = handle.closest('li');
      const rows = () => [...listEl.querySelectorAll('li.row')];
      const from = rows().indexOf(li);
      li.classList.add('dragging');
      handle.setPointerCapture(e.pointerId);
      e.preventDefault();
      const onMove = (ev) => {
        const sibs = rows().filter((x) => x !== li);
        const after = sibs.find((s) => ev.clientY < s.getBoundingClientRect().top + s.offsetHeight / 2);
        listEl.insertBefore(li, after || null);
      };
      const onUp = () => {
        handle.removeEventListener('pointermove', onMove);
        li.classList.remove('dragging');
        const to = rows().indexOf(li);
        if (to !== from) onDrop(from, to);
      };
      handle.addEventListener('pointermove', onMove);
      handle.addEventListener('pointerup', onUp, { once: true });
      handle.addEventListener('pointercancel', onUp, { once: true });
    });
  });
}

// Board version of the hype bar: your progress and spice for this position, and a bubble
// you can tap to flip through your hottest takes against everyone else.
function boardHype(pos, data) {
  if (!ME) return null;
  const depth = GRADE_DEPTH[pos];
  const mine = data.current.find((e) => e.userId === ME.id);
  const list = mine?.list || [];
  const others = data.current.filter((e) => e.userId !== ME.id && e.list.length);
  const group = computeBoard(others);
  const current = data.period === STATE.period;
  const action = current && h('a', { class: 'btn primary hype-save', href: `#/rank/${pos}` }, list.length ? 'Edit' : 'Rank');
  const bar = makeHype(action || null);
  bar.progress(list.length, depth);
  bar.spice(others.length && list.length ? distance({ list }, { list: group.rows.map((r) => r.id) }) : null);
  const plays = data.players;
  const rankLink = (label) => current ? h('a', { class: 'btn primary hype-next', href: `#/rank/${pos}` }, label) : null;
  if (!list.length) {
    bar.say([`🤐 You haven't ranked ${POS_NAMES[pos].toLowerCase()}${current ? '' : ' that week'}. The group has no idea what you think. `, rankLink('Rank them →')]);
    return bar.el;
  }
  // Your takes vs everyone else, spiciest first
  const takes = list.map((id, i) => {
    const g = group.byId[id]?.rank, m = i + 1;
    return { id, m, g, diff: g ? g - m : null, heat: g ? Math.abs(g - m) / Math.sqrt(Math.min(m, g)) : 0 };
  }).filter((t) => others.length && (t.g == null ? t.m <= depth : Math.abs(t.diff) >= 3))
    .sort((a, b) => (b.g == null ? 1.5 : b.heat) - (a.g == null ? 1.5 : a.heat));
  const lines = takes.map((t) => {
    const nm = lastName(plays[t.id], t.id);
    if (t.g == null) return [offBoardLine(others, t.id, nm, t.m), 'hot'];
    if (Math.abs(t.diff) >= 8) return [`☢️ Your nuclear take: ${nm} at #${t.m}. Everyone else: #${t.g}.`, 'nuke'];
    return [`${t.diff > 0 ? '🔥 Hot take' : '🧊 Cold take'}: you have ${nm} at #${t.m}. Everyone else: #${t.g}.`, 'hot'];
  });
  let i = 0;
  const show = () => {
    const [msg, kind] = lines[i];
    bar.say([msg, lines.length > 1 ? h('span', { class: 'hype-more' }, ` ${i + 1}/${lines.length} · tap ›`) : ''], kind);
  };
  if (!others.length) bar.say(`Nobody else has ranked ${POS_NAMES[pos].toLowerCase()} yet. Your list is the board, for now.`);
  else if (list.length < depth && current) bar.say([`${depth - list.length} more and your full top ${depth} gets graded. `, rankLink('Finish →')]);
  else if (!lines.length) bar.say(['🐑 You agree with the group on everything. Boring. ', rankLink('Start a fight →')]);
  else {
    show();
    bar.bubble.classList.add('tappable');
    bar.bubble.setAttribute('role', 'button');
    bar.bubble.tabIndex = 0;
    const next = () => { i = (i + 1) % lines.length; buzz(lines[i][1] === 'nuke' ? [40, 50, 40] : 12); show(); };
    bar.bubble.addEventListener('click', (e) => { if (!e.target.closest('a')) next(); });
    bar.bubble.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); next(); } });
  }
  return bar.el;
}

async function viewBoard(pos, period) {
  if (!POSITIONS.includes(pos)) pos = 'QB';
  const [data, { periods }] = await Promise.all([
    api(`/api/board?pos=${pos}${period ? `&period=${period}` : ''}`),
    api('/api/periods'),
  ]);
  const players = data.players;
  const board = computeBoard(data.current);
  const prev = computeBoard(data.previous);
  const people = board.lists.sort((a, b) => a.displayName.localeCompare(b.displayName));

  const weekSel = h('select', { onchange: (e) => (location.hash = `#/board/${pos}/${e.target.value}`) },
    periods.map((p) => h('option', { value: p, selected: p === data.period }, periodLabel(p))));

  const header = h('div', { class: 'head-row' },
    h('h1', {}, 'The Board: ', POS_NAMES[pos]),
    h('div', { class: 'row-gap' }, posTabs(pos, (p) => `#/board/${p}${period ? '/' + period : ''}`), weekSel));

  const hypeEl = boardHype(pos, data);
  if (!people.length) {
    return h('section', {}, header, hypeEl, h('div', { class: 'card center pad' },
      h('p', { class: 'big' }, '🦗'), h('p', {}, `Nobody has ranked ${POS_NAMES[pos].toLowerCase()} yet.`),
      ME && h('a', { class: 'btn primary', href: `#/rank/${pos}` }, 'Be the first')));
  }

  // ---- consensus table (desktop) + stacked cards (phones) ----
  const maxSpread = Math.max(1, ...board.rows.map((r) => r.spread));
  const moveEl = (r) => {
    const pr = prev.byId[r.id];
    const mv = data.prevPeriod && pr ? pr.rank - r.rank : null;
    return mv ? h('span', { class: mv > 0 ? 'up' : 'down', title: `vs ${periodLabel(data.prevPeriod)}` }, mv > 0 ? `▲${mv}` : `▼${-mv}`)
      : data.prevPeriod && !pr ? h('span', { class: 'new' }, 'new') : null;
  };
  const cellOf = (r, e) => {
    const mine = r.ranks[e.userId];
    if (!mine) return { cls: 'none', text: '—', title: 'Not ranked' };
    const d = r.rank - mine; // positive = they like him more than the group
    const cls = Math.abs(d) < 3 ? '' : d > 0 ? (d >= 8 ? 'hi2' : 'hi') : (d <= -8 ? 'lo2' : 'lo');
    return { cls, text: mine, title: d ? `${Math.abs(d)} spots ${d > 0 ? 'higher' : 'lower'} than the group` : 'Same as the group' };
  };
  const beefEl = (r) => h('div', { class: 'beef', title: `${r.spread} spots between highest and lowest` },
    h('div', { style: `width:${(r.spread / maxSpread) * 100}%` }));
  const rankEl = (r) => h('span', { class: 'rk' }, h('b', {}, r.rank), moveEl(r));
  const groupBreaks = groupTierBreaks(board.rows, people);
  const tierBreaks = new Set([0, ...groupBreaks]); // rows that get a tier header (0 = Elite)
  const groupTier = (i) => tierOf(i, groupBreaks);

  const table = h('table', { class: 'board' },
    h('thead', {}, h('tr', {},
      h('th', {}, '# Player'), h('th', { class: 'r', title: 'Average rank' }, 'Avg'),
      people.map((e) => h('th', { class: 'r person', title: e.period < data.period ? `Carried over from week ${e.period % 100}` : null },
        h('a', { href: `#/u/${e.userId}` }, e.displayName), e.period < data.period ? h('span', { class: 'carried' }, ' ↻') : null)),
      h('th', { title: 'How far apart the highest and lowest ranks are' }, 'Beef 🔥'))),
    h('tbody', {}, board.rows.flatMap((r, i) => {
      const p = players[r.id];
      const sep = tierBreaks.has(i) && h('tr', { class: 'tier-row' }, h('td', { colspan: people.length + 3 }, h('span', {}, `Group ${tierLabel(groupTier(i))}`)));
      const tr = h('tr', {},
        h('td', { class: 'pl' }, h('div', { class: 'plin' }, rankEl(r), headshot(p), h('span', { class: 'name' }, plink(p, r.id)), teamTag(p))),
        h('td', { class: 'r muted' }, r.avg.toFixed(1)),
        people.map((e) => { const c = cellOf(r, e); return h('td', { class: `r cell ${c.cls}`, title: c.title }, c.text); }),
        h('td', {}, beefEl(r)));
      return sep ? [sep, tr] : [tr];
    })));

  const stacked = h('ol', { class: 'mboard' }, board.rows.map((r, i) => {
    const p = players[r.id];
    return h('li', { class: tierBreaks.has(i) ? 'tier-start' : null, 'data-tier': tierBreaks.has(i) ? `Group ${tierLabel(groupTier(i))}` : null },
      h('div', { class: 'mtop' }, rankEl(r), headshot(p),
        h('span', { class: 'name' }, plink(p, r.id), ' ', teamTag(p)),
        h('span', { class: 'mavg' }, h('small', {}, 'avg '), r.avg.toFixed(1))),
      h('div', { class: 'mchips' },
        people.map((e) => { const c = cellOf(r, e); return h('span', { class: `chip cell ${c.cls}`, title: c.title }, h('span', { class: 'who' }, e.displayName), h('b', {}, c.text)); }),
        r.spread > 0 && beefEl(r)));
  }));

  // ---- hot takes ----
  const takes = hotTakes(board, players);
  const takesCard = h('div', { class: 'card' }, h('h2', {}, '🌶️ Hottest takes'),
    takes.length ? h('ul', { class: 'takes' }, takes.map((t) => h('li', {},
      h('b', {}, t.who.displayName), ` has `, h('b', {}, plink(players[t.id], t.id)), ` at `,
      h('span', { class: 'pill' }, `#${t.mine}`), ` — the group says `, h('span', { class: 'pill muted-pill' }, `#${t.cons}`),
      h('span', { class: t.diff > 0 ? 'tag hi' : 'tag lo' }, t.diff > 0 ? 'believer' : 'hater'))))
      : h('p', { class: 'muted' }, people.length < 2 ? 'Need at least two people to find hot takes.' : 'Everyone mostly agrees. Boring.'));

  // ---- agreement ----
  const pairs = [];
  for (let i = 0; i < people.length; i++) for (let j = i + 1; j < people.length; j++) {
    const d = distance(people[i], people[j]); if (d != null) pairs.push({ a: people[i], b: people[j], d });
  }
  pairs.sort((x, y) => x.d - y.d);
  const consensusList = { list: board.rows.map((r) => r.id) };
  const contrarian = people.map((e) => ({ e, d: distance(e, consensusList) })).sort((a, b) => b.d - a.d);
  const agreeCard = h('div', { class: 'card' }, h('h2', {}, '🤝 Who agrees with who'),
    pairs.length ? [
      h('p', { class: 'muted small' }, 'Average spots apart on each other\'s top 12. Lower = same brain.'),
      h('ul', { class: 'pairs' }, pairs.map((p, i) => h('li', {},
        h('span', {}, p.a.displayName, ' & ', p.b.displayName),
        h('span', { class: 'pill' + (i === 0 ? ' good' : i === pairs.length - 1 && pairs.length > 1 ? ' bad' : '') }, p.d.toFixed(1))))),
      h('h3', {}, '🧢 Most contrarian'),
      h('ol', { class: 'pairs' }, contrarian.map((c) => h('li', {}, h('a', { href: `#/u/${c.e.userId}` }, c.e.displayName),
        h('span', { class: 'pill' }, c.d.toFixed(1))))),
    ] : h('p', { class: 'muted' }, 'Need at least two people.'));

  const shareCons = () => copyText(`Group ${pos} consensus (${periodLabel(data.period)}):\n` +
    board.rows.slice(0, 15).map((r) => `${r.rank}. ${playerName(players[r.id], r.id)} (avg ${r.avg.toFixed(1)})`).join('\n'));

  const last = Math.max(...people.map((e) => e.updatedAt));
  return h('section', {}, header, hypeEl,
    h('div', { class: 'board-grid' },
      h('div', { class: 'card scroll' },
        h('div', { class: 'card-head' },
          h('div', {}, h('h2', {}, 'Group consensus'),
            h('span', { class: 'muted small' }, `${people.length} ranker${people.length > 1 ? 's' : ''} · last update ${new Date(last).toLocaleString()}`,
              people.some((e) => e.period < data.period) ? ' · ↻ = carried over from an earlier week' : '')),
          h('button', { class: 'btn ghost', onclick: shareCons }, 'Copy top 15')),
        h('div', { class: 'legend small muted' },
          h('span', { class: 'cell hi' }, 'higher'), ' / ', h('span', { class: 'cell lo' }, 'lower'), ' than the group by 3+ spots. A player\'s average only counts the people who ranked him, and he needs 2 people to rank him to make the board.',
          ` Group tiers average everyone's ✂ tiers; Elite is always the top ${ELITE_SIZE}.`),
        h('div', { class: 'tablewrap boardwrap' }, table), stacked),
      h('div', { class: 'side' }, takesCard, agreeCard)));
}

async function viewUser(uid) {
  const [boards, standings] = await Promise.all([
    Promise.all(POSITIONS.map((p) => api(`/api/board?pos=${p}`))),
    api('/api/standings').catch(() => null),
  ]);
  let who = null;
  const cols = boards.map((data) => {
    const board = computeBoard(data.current);
    const e = data.current.find((x) => x.userId === uid);
    if (e) who = e;
    const prevE = data.previous.find((x) => x.userId === uid);
    return h('div', { class: 'card' },
      h('h2', {}, POS_NAMES[data.pos]),
      e && e.list.length ? [
        h('p', { class: 'muted small' }, e.period < data.period ? `Carried over from week ${e.period % 100} ↻` : `Saved ${periodLabel(e.period)}`),
        h('ol', { class: 'ulist' }, e.list.flatMap((id, i) => {
          const p = data.players[id];
          const cons = board.byId[id]?.rank;
          const d = cons ? cons - (i + 1) : 0;
          const was = prevE ? prevE.list.indexOf(id) : -1;
          const mv = prevE ? (was >= 0 ? was - i : null) : 0;
          const shown = normalizeTiers(e.tiers, e.list.length);
          const sep = (i === 0 || shown.includes(i)) && h('li', { class: 'tier-sep' }, h('span', {}, tierLabel(tierOf(i, shown))));
          const li = h('li', {},
            h('span', { class: 'num' }, i + 1), headshot(p),
            h('span', { class: 'name' }, plink(p, id), ' ', teamTag(p)),
            mv ? h('span', { class: mv > 0 ? 'up' : 'down', title: 'vs their previous week' }, mv > 0 ? `▲${mv}` : `▼${-mv}`)
              : mv === null ? h('span', { class: 'new' }, 'new') : null,
            Math.abs(d) >= 3 && h('span', { class: `tag ${d > 0 ? 'hi' : 'lo'}`, title: `Group has him #${cons}` }, `grp #${cons}`));
          return sep ? [sep, li] : [li];
        })),
      ] : h('p', { class: 'muted' }, 'No rankings yet. Coward.'));
  });
  return h('section', {},
    h('div', { class: 'head-row' }, h('h1', {}, who ? `${who.displayName}'s takes` : userById(uid) ? `${nameOf(uid)}'s takes` : 'Nobody by that name'),
      h('a', { class: 'btn ghost', href: '#/board/QB' }, '← Board')),
    h('p', { class: 'muted small' }, '“grp #” shows where the group has a player when this person is 3+ spots off. Arrows are changes since their previous save.'),
    receiptsCard(standings, uid),
    h('div', { class: 'user-grid' }, cols));
}
function receiptsCard(standings, uid) {
  const u = standings?.users.find((x) => x.userId === uid);
  if (!u) return null;
  return h('div', { class: 'card receipts-card' },
    h('div', { class: 'card-head' }, h('h2', {}, '🧾 Season receipts'),
      h('span', { class: 'muted small' }, `Accuracy ${pctFmt(u.total)} · takes ${u.record.w}–${u.record.l}`)),
    h('div', { class: 'receipts-cols' },
      h('div', {}, h('h3', {}, '✅ Best calls'), takeList(u.best, standings.players, false, 'No winning takes yet.')),
      h('div', {}, h('h3', {}, '❌ Worst calls'), takeList(u.worst, standings.players, false, 'No losing takes yet. Suspicious.'))));
}

// ---------- receipts helpers ----------
function takeLine(t, players, withWho = true) {
  const p = players[t.id];
  return h('li', { class: 'take ' + (t.right ? 'won' : 'lost') },
    h('span', { class: 'verdict', 'aria-label': t.right ? 'Right' : 'Wrong' }, t.right ? '✅' : '❌'),
    h('span', {},
      withWho ? [h('b', {}, userLink(t.userId)), ' had '] : 'Had ',
      h('b', {}, plink(p, t.id)), ' ', h('span', { class: 'pill' }, `${t.pos}${t.mine}`),
      ' — group said ', h('span', { class: 'pill muted-pill' }, `${t.pos}${t.group}`),
      ' → finished ', h('span', { class: 'pill ' + (t.right ? 'good' : 'bad') }, `${t.pos}${t.finish}`),
      h('span', { class: 'muted small' }, ` · Wk ${t.week} · ${t.pts.toFixed(1)} pts`)));
}
function takeList(takes, players, withWho, empty) {
  return takes.length ? h('ul', { class: 'takes receipts' }, takes.map((t) => takeLine(t, players, withWho))) : h('p', { class: 'muted small' }, empty);
}
const howGrading = (depth, scoring) => h('details', { class: 'how small muted' },
  h('summary', {}, 'How grading works'),
  h('p', {}, `Each week, your list is graded exactly as it stood at that week's first kickoff (edits after that count for the next week). `,
    `Accuracy = the share of head-to-head matchups in your list where the player you ranked higher actually scored more ${scoring} points that week. `,
    `Only players who played count, and only your top ${depth.QB} QBs/TEs and top ${depth.RB} RBs/WRs.`),
  h('p', {}, `A "take" is a player you ranked 3+ spots away from the group. It's a win if your rank was closer to where he actually finished than the group's rank was.`));

// ---------- standings ----------
async function viewStandings() {
  const d = await api('/api/standings');
  const header = h('div', { class: 'head-row' },
    h('div', {}, h('h1', {}, 'Who Knows Ball 🧠'), h('p', { class: 'muted small nomargin' }, `${d.season} season · graded every week against ${d.scoring} points`)));
  if (!d.weeks.length) {
    const nl = STATE.nextLock;
    return h('section', {}, header, h('div', { class: 'card center pad' },
      h('p', { class: 'big' }, '⏳'),
      h('p', {}, 'No graded weeks yet.'),
      h('p', { class: 'muted' }, nl ? `Whatever your lists look like at Week ${nl.week}'s first kickoff (${new Date(nl.at).toLocaleString([], { weekday: 'long', hour: 'numeric', minute: '2-digit' })}) gets graded once those games finish.`
        : 'Grading happens each week of the regular season.'),
      h('a', { class: 'btn primary', href: '#/rank/QB' }, 'Lock in your rankings'),
      howGrading(d.depth, d.scoring)));
  }
  const users = [...d.users].sort((a, b) => b.total.correct / b.total.pairs - a.total.correct / a.total.pairs);
  const groupAcc = d.group.total.pairs ? d.group.total.correct / d.group.total.pairs : 0;
  const row = (cells, cls) => h('tr', { class: cls }, cells);
  const table = h('table', { class: 'board standings' },
    h('thead', {}, h('tr', {}, h('th', {}, 'Ranker'), h('th', { class: 'r' }, 'Accuracy'),
      POSITIONS.map((p) => h('th', { class: 'r hide-sm' }, p)), h('th', { class: 'r', title: 'Hot takes won–lost' }, 'Takes'), h('th', { class: 'r hide-sm' }, 'Best week'))),
    h('tbody', {},
      users.map((u, i) => row([
        h('td', {}, h('div', { class: 'plin' }, h('span', { class: 'rk' }, h('b', {}, i + 1)), swatch(u.userId), userLink(u.userId),
          i === 0 && users.length > 1 ? h('span', { class: 'tag hi' }, 'knows ball') : null,
          i === users.length - 1 && users.length > 2 ? h('span', { class: 'tag lo' }, 'does not') : null)),
        h('td', { class: 'r big-num' }, pctFmt(u.total),
          h('span', { class: 'small ' + (u.total.correct / u.total.pairs >= groupAcc ? 'up' : 'down'), title: 'vs the group consensus' },
            ` ${u.total.correct / u.total.pairs >= groupAcc ? '▲' : '▼'}${Math.abs(Math.round((u.total.correct / u.total.pairs - groupAcc) * 100))}`)),
        POSITIONS.map((p) => h('td', { class: 'r muted hide-sm' }, pctFmt(u.perPos[p]))),
        h('td', { class: 'r' }, `${u.record.w}–${u.record.l}`),
        h('td', { class: 'r muted hide-sm' }, u.bestWeek ? `Wk ${u.bestWeek.week} · ${Math.round(u.bestWeek.acc * 100)}%` : '—'),
      ])),
      row([h('td', {}, h('div', { class: 'plin' }, h('span', { class: 'rk' }, ''), h('span', { class: 'swatch dashed', style: `border-color:${GROUP_COLOR}` }), h('i', {}, 'The Group (consensus)'))),
        h('td', { class: 'r' }, pctFmt(d.group.total)), POSITIONS.map((p) => h('td', { class: 'r muted hide-sm' }, pctFmt(d.group.perPos[p]))),
        h('td', { class: 'r muted' }, '—'), h('td', { class: 'r muted hide-sm' }, '—')], 'group-row')));

  const chartCard = d.weeks.length >= 2 && h('div', { class: 'card' },
    h('h2', {}, 'Accuracy by week'),
    lineChart({
      series: [...users.map((u) => ({ name: nameOf(u.userId), color: colorFor(u.userId), points: u.weekly.map((w) => ({ x: w.week, y: Math.round(w.acc * 100) })) })),
        { name: 'Group', color: GROUP_COLOR, dashed: true, points: d.group.weekly.map((w) => ({ x: w.week, y: Math.round(w.acc * 100) })) }],
      xs: d.weeks, xLabel: (x, long) => (long ? `Week ${x}` : `W${x}`), yFmt: (v) => `${v}%`, ariaLabel: 'Weekly ranking accuracy by person',
    }));

  return h('section', {}, header,
    h('div', { class: 'card' }, h('div', { class: 'tablewrap flush' }, table),
      h('p', { class: 'muted small' }, `▲▼ = points above/below the group consensus. ${d.weeks.length} week${d.weeks.length > 1 ? 's' : ''} graded.`),
      howGrading(d.depth, d.scoring)),
    users.length > 1 && h('div', { class: 'card film-room' },
      roastPhoto(roastFor(nameOf(users.at(-1).userId), d.weeks.length)),
      h('div', {}, h('h2', {}, '📸 The film room'),
        h('p', {}, 'Dead last at ', h('b', {}, pctFmt(users.at(-1).total)), ' accuracy, ', userLink(users.at(-1).userId), ' has been spotted reviewing tape.'),
        h('p', { class: 'muted small' }, 'This photo goes to whoever is in last place. Rank better to make it go away.'))),
    chartCard,
    h('div', { class: 'card' }, h('h2', {}, '🧾 Receipts'),
      h('p', { class: 'muted small' }, 'Each person\'s best and worst hot takes of the season.'),
      h('div', { class: 'receipts-grid' }, users.map((u) => h('div', { class: 'receipt-person' },
        h('h3', {}, swatch(u.userId), userLink(u.userId), h('span', { class: 'muted small' }, ` ${u.record.w}–${u.record.l}`)),
        takeList([...u.best.slice(0, 2), ...u.worst.slice(0, 2)], d.players, false, 'No graded takes yet.'))))));
}

// ---------- weekly recap ----------
async function viewRecap(week) {
  let d;
  try { d = await api(`/api/recap${week ? `?week=${week}` : ''}`); }
  catch (e) {
    if (e.status !== 400) throw e;
    return h('section', {}, h('h1', {}, 'Weekly Recap'), h('div', { class: 'card center pad' }, h('p', { class: 'big' }, '📭'), h('p', {}, 'No finished weeks yet. Check back after the games.')));
  }
  const P = d.players;
  const weekSel = d.weeks.length > 1 && h('select', { onchange: (e) => (location.hash = `#/recap/${e.target.value}`) },
    [...d.weeks].reverse().map((w) => h('option', { value: w, selected: w === d.week }, `Week ${w}`)));
  const header = h('div', { class: 'head-row' },
    h('div', {}, h('h1', {}, `Week ${d.week} Recap`), h('p', { class: 'muted small nomargin' }, `Lists as of kickoff ${new Date(d.lock).toLocaleString([], { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })} · ${d.scoring}`)),
    weekSel);
  if (!d.rankers.length) {
    return h('section', {}, header, h('div', { class: 'card center pad' }, h('p', { class: 'big' }, '🦗'), h('p', {}, `Nobody had rankings locked in for week ${d.week}.`)));
  }
  const acc = (g) => (g.pairs ? g.correct / g.pairs : 0);
  const rankers = [...d.rankers].sort((a, b) => acc(b.total) - acc(a.total));
  const takes = [...d.takes].sort((a, b) => b.heat - a.heat);
  const bestCall = takes.find((t) => t.right), worstCall = takes.find((t) => !t.right);
  const flip = [...d.flip].sort((a, b) => (b.moved + b.added + b.dropped) - (a.moved + a.added + a.dropped))[0];
  const moves = Object.entries(d.movers).flatMap(([pos, ms]) => ms.map((m) => ({ ...m, pos, delta: m.from - m.to })));
  const riser = moves.filter((m) => m.delta > 0).sort((a, b) => b.delta - a.delta)[0];
  const faller = moves.filter((m) => m.delta < 0).sort((a, b) => a.delta - b.delta)[0];

  const award = (icon, title, body) => h('div', { class: 'card award' }, h('div', { class: 'award-icon', 'aria-hidden': 'true' }, icon), h('div', {}, h('div', { class: 'award-title' }, title), body));
  const awards = h('div', { class: 'awards' },
    award('🏆', 'Ranker of the week', h('div', {}, h('b', {}, userLink(rankers[0].userId)), ` · ${pctFmt(rankers[0].total)} correct`)),
    rankers.length > 1 && award('🤡', 'Worst ranker', h('div', {}, h('b', {}, userLink(rankers.at(-1).userId)), ` · ${pctFmt(rankers.at(-1).total)} correct`,
      roastPhoto(roastFor(nameOf(rankers.at(-1).userId), d.week), 'small'))),
    bestCall && award('🎯', 'Best call', h('div', {}, h('b', {}, userLink(bestCall.userId)), ' had ', plink(P[bestCall.id], bestCall.id), ` ${bestCall.pos}${bestCall.mine} (group ${bestCall.pos}${bestCall.group}) → finished ${bestCall.pos}${bestCall.finish}`)),
    worstCall && award('💀', 'Worst call', h('div', {}, h('b', {}, userLink(worstCall.userId)), ' had ', plink(P[worstCall.id], worstCall.id), ` ${worstCall.pos}${worstCall.mine} (group ${worstCall.pos}${worstCall.group}) → finished ${worstCall.pos}${worstCall.finish}`)),
    flip && flip.moved + flip.added + flip.dropped > 0 && award('🔄', 'Flip-flopper', h('div', {}, h('b', {}, userLink(flip.userId)), ` moved players ${flip.moved} spots total, added ${flip.added}, dropped ${flip.dropped} since last week`)),
    riser && award('📈', 'Biggest riser (group)', h('div', {}, plink(P[riser.id], riser.id), ` ${riser.pos}${riser.from} → ${riser.pos}${riser.to}`)),
    faller && award('📉', 'Biggest faller (group)', h('div', {}, plink(P[faller.id], faller.id), ` ${faller.pos}${faller.from} → ${faller.pos}${faller.to}`)));

  const weekTable = h('table', { class: 'board standings' },
    h('thead', {}, h('tr', {}, h('th', {}, 'Ranker'), h('th', { class: 'r' }, 'Accuracy'), POSITIONS.map((p) => h('th', { class: 'r hide-sm' }, p)))),
    h('tbody', {},
      rankers.map((r, i) => h('tr', {}, h('td', {}, h('div', { class: 'plin' }, h('span', { class: 'rk' }, h('b', {}, i + 1)), swatch(r.userId), userLink(r.userId))),
        h('td', { class: 'r big-num' }, pctFmt(r.total)), POSITIONS.map((p) => h('td', { class: 'r muted hide-sm' }, pctFmt(r.perPos[p]))))),
      h('tr', { class: 'group-row' }, h('td', {}, h('div', { class: 'plin' }, h('span', { class: 'rk' }), h('span', { class: 'swatch dashed', style: `border-color:${GROUP_COLOR}` }), h('i', {}, 'The Group'))),
        h('td', { class: 'r' }, pctFmt(d.group)), POSITIONS.map(() => h('td', { class: 'hide-sm' })))));

  const topCards = POSITIONS.map((pos) => h('div', { class: 'card' }, h('h2', {}, `Top ${pos}s`),
    d.top[pos].length ? h('ol', { class: 'ulist' }, d.top[pos].map((t) => h('li', {},
      h('span', { class: 'num' }, t.finish), headshot(P[t.id]),
      h('span', { class: 'name' }, plink(P[t.id], t.id), h('span', { class: 'muted small' }, ` ${t.pts.toFixed(1)} pts`)),
      h('span', { class: 'pill ' + (t.groupRank && Math.abs(t.groupRank - t.finish) <= 2 ? 'good' : t.groupRank ? '' : 'bad'), title: 'Where the group had him' },
        t.groupRank ? `grp #${t.groupRank}` : 'unranked')))) : h('p', { class: 'muted small' }, 'No stats.')));

  const who = h('select', { 'aria-label': 'Filter receipts by person' }, h('option', { value: '' }, 'Everyone'),
    rankers.map((r) => h('option', { value: r.userId }, nameOf(r.userId))));
  const feed = h('div');
  let showAll = false;
  const drawFeed = () => {
    const f = Number(who.value) || null;
    const mine = takes.filter((t) => !f || t.userId === f);
    feed.replaceChildren(takeList(showAll ? mine : mine.slice(0, 8), P, true, 'No graded takes this week.'),
      mine.length > 8 && h('button', { class: 'btn ghost wide', onclick: () => { showAll = !showAll; drawFeed(); } },
        showAll ? 'Show fewer' : `Show all ${mine.length}`));
  };
  who.addEventListener('change', () => { showAll = false; drawFeed(); }); drawFeed();

  return h('section', {}, header, awards,
    h('div', { class: 'recap-grid' },
      h('div', { class: 'card' }, h('h2', {}, 'This week\'s grades'), h('div', { class: 'tablewrap flush' }, weekTable)),
      h('div', { class: 'card' }, h('div', { class: 'card-head' }, h('h2', {}, '🧾 Hits & misses'), who), feed)),
    h('h2', { class: 'section-title' }, 'Who actually showed up'),
    h('div', { class: 'user-grid' }, topCards));
}

// ---------- player page ----------
function statLine(pos, l = {}) {
  const n = (k) => Math.round(l[k] || 0);
  if (pos === 'QB') return `${n('pass_cmp')}/${n('pass_att')}, ${n('pass_yd')} yds, ${n('pass_td')} TD, ${n('pass_int')} INT · ${n('rush_yd')} rush yds, ${n('rush_td')} TD`;
  if (pos === 'RB') return `${n('rush_att')} car, ${n('rush_yd')} yds, ${n('rush_td')} TD · ${n('rec')}/${n('rec_tgt')} rec, ${n('rec_yd')} yds, ${n('rec_td')} TD`;
  return `${n('rec')}/${n('rec_tgt')} rec, ${n('rec_yd')} yds, ${n('rec_td')} TD`;
}
async function viewPlayer(id) {
  const d = await api(`/api/player?id=${encodeURIComponent(id)}`);
  const p = d.player, sm = d.summary;
  const tile = (label, value, sub) => h('div', { class: 'tile' }, h('div', { class: 'tile-label' }, label), h('div', { class: 'tile-value' }, value), sub && h('div', { class: 'tile-sub muted small' }, sub));
  const played = d.weeks.filter((w) => w.played);

  const bars = barChart({
    bars: d.weeks.map((w) => ({ x: w.week, label: String(w.week), value: w.played ? Math.round(w.pts * 10) / 10 : null,
      tip: w.played ? [{ name: 'Points', value: w.pts.toFixed(1) }, { name: 'Finish', value: `${p.pos}${w.finish}` }] : [{ name: 'Status', value: 'Did not play' }] })),
    color: PALETTE[0], yFmt: (v) => String(Math.round(v)), title: (b) => `Week ${b.x}`, ariaLabel: `${p.name} fantasy points by week`,
  });

  // ranking history: group + everyone who ranked him
  const xs = d.history.map((r) => r.period);
  const uids = [...new Set(d.history.flatMap((r) => Object.keys(r.ranks).map(Number)))];
  const allRanks = d.history.flatMap((r) => [r.group, ...Object.values(r.ranks)]).filter((v) => v != null);
  const historyChart = xs.length && allRanks.length ? lineChart({
    series: [{ name: 'Group', color: GROUP_COLOR, dashed: true, points: d.history.map((r) => ({ x: r.period, y: r.group })) },
      ...uids.map((u) => ({ name: nameOf(u), color: colorFor(u), points: d.history.map((r) => ({ x: r.period, y: r.ranks[u] ?? null })) }))],
    xs, xLabel: (x, long) => (long ? periodLabel(x) : `W${x % 100}`), yInvert: true, yDomain: [1, Math.max(3, ...allRanks)],
    yFmt: (v) => `#${v}`, ariaLabel: `How everyone ranked ${p.name} over time`,
  }) : h('p', { class: 'muted' }, 'Nobody has ranked him yet.');

  const groupByWeek = Object.fromEntries(d.history.map((r) => [r.period % 100, r.group]));
  const weekTable = h('table', { class: 'board' },
    h('thead', {}, h('tr', {}, h('th', {}, 'Week'), h('th', { class: 'r' }, 'Pts'), h('th', { class: 'r' }, 'Finish'), h('th', { class: 'r' }, 'Group #'), h('th', { class: 'hide-sm' }, 'Line'))),
    h('tbody', {}, [...d.weeks].reverse().map((w) => h('tr', {},
      h('td', {}, `Wk ${w.week}`),
      h('td', { class: 'r' }, w.played ? w.pts.toFixed(1) : '—'),
      h('td', { class: 'r' }, w.played ? `${p.pos}${w.finish}` : 'DNP'),
      h('td', { class: 'r muted' }, groupByWeek[w.week] ? `#${groupByWeek[w.week]}` : '—'),
      h('td', { class: 'muted small hide-sm' }, w.played ? statLine(p.pos, w.line) : '')))));

  return h('section', {},
    h('div', { class: 'player-head' }, h('div', { class: 'big-head' }, headshot(p)),
      h('div', {}, h('h1', {}, p.name), h('p', { class: 'muted nomargin' }, `${p.pos} · ${p.team || 'Free agent'} · ${d.season}`)),
      h('a', { class: 'btn ghost', href: `#/board/${p.pos}` }, '← Board')),
    h('div', { class: 'tiles' },
      tile(`${d.scoring} points`, sm.total.toFixed(1)),
      tile('Per game', sm.ppg.toFixed(1)),
      tile('Games', String(sm.games)),
      tile('Season finish', sm.seasonRank ? `${p.pos}${sm.seasonRank}` : '—')),
    played.length > 0 && h('p', { class: 'muted small statline' }, 'Season: ', statLine(p.pos, sm.line)),
    h('div', { class: 'player-grid' },
      h('div', { class: 'card' }, h('h2', {}, 'Fantasy points by week'), played.length ? bars : h('p', { class: 'muted' }, 'No games played yet.')),
      h('div', { class: 'card' }, h('h2', {}, 'How we ranked him'), h('p', { class: 'muted small' }, 'Higher on the chart = ranked better.'), historyChart)),
    h('div', { class: 'card' }, h('h2', {}, 'Game log'), h('div', { class: 'tablewrap flush' }, weekTable)));
}

function viewAccount() {
  const form = h('form', { class: 'card auth' },
    h('h1', {}, 'Your account'),
    h('p', { class: 'muted' }, `Logged in as @${ME.username}. Only you see your username; everyone else sees your display name.`),
    h('label', {}, 'Display name', h('input', { name: 'displayName', value: ME.displayName, maxlength: 30 })),
    h('details', {}, h('summary', {}, 'Change password'),
      h('label', {}, 'Current password', h('input', { name: 'oldPassword', type: 'password', autocomplete: 'current-password' })),
      h('label', {}, 'New password', h('input', { name: 'newPassword', type: 'password', autocomplete: 'new-password', minlength: 6 }))),
    h('button', { class: 'btn primary wide', type: 'submit' }, 'Save'),
    h('button', { class: 'btn ghost wide', type: 'button', onclick: async () => {
      await api('/api/logout', { method: 'POST', body: {} }); ME = null; go('#/login');
    } }, 'Log out'));
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    try { await api('/api/account', { method: 'POST', body: Object.fromEntries(new FormData(form)) }); await boot(); toast('Saved'); route(); }
    catch (ex) { toast(ex.message, true); }
  });
  return h('div', { class: 'account-wrap' }, themePicker(), form,
    ME.isAdmin && h('a', { class: 'btn ghost admin-link', href: '#/admin' }, '🛠️ Admin: manage accounts'));
}

// A grid of all 32 teams' colors. onPick(abbr) is called when one is tapped.
function teamGrid(current, onPick) {
  const grid = h('div', { class: 'team-grid' });
  const draw = () => grid.replaceChildren(...Object.entries(TEAMS)
    .sort(([, a], [, b]) => a.name.localeCompare(b.name))
    .map(([abbr, t]) => {
      const pal = paletteFor(abbr);
      return h('button', { type: 'button', class: 'team-pick' + (abbr === current ? ' on' : ''), 'aria-pressed': String(abbr === current),
        style: `--p1:${pal['--accent']};--p2:${pal['--team-2']};--pd:${pal['--card']}`, onclick: () => onPick(abbr) },
        h('span', { class: 'team-sw' }, h('i', {}), h('i', {})),
        h('span', { class: 'team-nm' }, t.name.split(' ').pop()),
        h('span', { class: 'team-ab' }, abbr));
    }));
  draw();
  return { el: grid, set(abbr) { current = abbr; draw(); } };
}

// Pick your team: the whole site re-tints right away (only you see your theme)
// Switch to a team's colors right away and save it to your account (or just this device when logged out).
async function setTeam(abbr, grid) {
  const before = (ME && ME.theme) || currentLocalTeam();
  applyTheme(abbr); grid?.set(abbr); buzz(12);
  if (!ME) return;
  try {
    await api('/api/account', { method: 'POST', body: { theme: abbr } });
    ME.theme = abbr; toast(`${TEAMS[abbr].emoji} ${TEAMS[abbr].name} colors on`);
    document.querySelector('.theme-prompt')?.remove();
  } catch (ex) { applyTheme(before); grid?.set(before); toast(ex.message, true); }
}
function currentLocalTeam() {
  try { return JSON.parse(localStorage.getItem('theme'))?.abbr || DEFAULT_TEAM; } catch { return DEFAULT_TEAM; }
}

function themePicker() {
  const grid = teamGrid((ME && ME.theme) || DEFAULT_TEAM, (abbr) => setTeam(abbr, grid));
  return h('div', { class: 'card team-card', id: 'team-colors' },
    h('h2', {}, '🎨 Team colors'),
    h('p', { class: 'muted small' }, 'Change it any time: here, or by tapping the mascot next to the 🏈 at the top. Only you see your colors.'),
    grid.el);
}

// Bottom sheet with the team picker, opened from the mascot in the header on any page.
function openThemeSheet() {
  if (document.querySelector('.sheet-back')) return;
  const grid = teamGrid((ME && ME.theme) || currentLocalTeam(), (abbr) => setTeam(abbr, grid));
  const close = () => { back.classList.remove('open'); setTimeout(() => back.remove(), calm() ? 0 : 220); document.removeEventListener('keydown', onKey); };
  const onKey = (e) => { if (e.key === 'Escape') close(); };
  const sheet = h('div', { class: 'sheet', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Team colors' },
    h('div', { class: 'sheet-head' },
      h('h2', {}, '🎨 Team colors'),
      h('button', { class: 'btn primary', type: 'button', onclick: () => close() }, 'Done')),
    h('p', { class: 'muted small' }, 'Tap a team. The site changes right away, and only you see it.'),
    grid.el);
  const back = h('div', { class: 'sheet-back', onclick: (e) => { if (e.target === back) close(); } }, sheet);
  document.body.append(back);
  document.addEventListener('keydown', onKey);
  requestAnimationFrame(() => back.classList.add('open'));
  // Show the current team without moving the page underneath
  const on = sheet.querySelector('.team-pick.on');
  if (on) sheet.scrollTop = Math.max(0, on.offsetTop - sheet.clientHeight / 2 + on.offsetHeight / 2);
}
document.getElementById('mascot-btn').addEventListener('click', openThemeSheet);

// ---------- admin: remove inactive accounts ----------
const INACTIVE_DAYS = 30;
const ago = (t) => {
  const d = Math.floor((Date.now() - t) / 86400000);
  return d < 1 ? 'today' : d === 1 ? 'yesterday' : d < 60 ? `${d} days ago` : `${Math.round(d / 30)} months ago`;
};
async function viewAdmin() {
  if (!ME.isAdmin) return h('div', { class: 'card center pad' }, h('p', {}, 'Admins only.'));
  const { users } = await api('/api/admin/users');
  let onlyInactive = false;
  const listEl = h('div', { class: 'admin-list' });
  const isInactive = (u) => Date.now() - u.lastActive > INACTIVE_DAYS * 86400000;
  const draw = () => {
    const shown = users.filter((u) => !onlyInactive || isInactive(u));
    listEl.replaceChildren(...shown.map((u) => h('div', { class: 'card admin-row' },
      h('div', { class: 'admin-who' },
        h('b', {}, u.displayName), ' ', h('span', { class: 'muted small' }, `@${u.username}`),
        u.isAdmin && h('span', { class: 'tag hi' }, 'admin'),
        isInactive(u) && h('span', { class: 'tag lo' }, 'inactive')),
      h('div', { class: 'muted small' },
        `Last active ${ago(u.lastActive)} · joined ${new Date(u.createdAt).toLocaleDateString()} · ${u.saves} save${u.saves === 1 ? '' : 's'}`,
        u.lastSave ? ` · last ranking ${ago(u.lastSave)}` : ' · never ranked'),
      !u.isAdmin && u.id !== ME.id && h('button', { class: 'btn danger', onclick: () => remove(u) }, 'Remove'))));
    if (!shown.length) listEl.append(h('p', { class: 'muted center pad' }, `Nobody's been gone ${INACTIVE_DAYS}+ days. 👏`));
  };
  async function remove(u) {
    if (!confirm(`Remove ${u.displayName} (@${u.username})?\n\nThis deletes the account and all of their rankings, and takes them out of past weeks' grading. This can't be undone.`)) return;
    try {
      await api('/api/admin/delete-user', { method: 'POST', body: { id: u.id } });
      users.splice(users.indexOf(u), 1);
      USERS = USERS.filter((x) => x.id !== u.id);
      draw(); toast(`${u.displayName} removed`);
    } catch (ex) { toast(ex.message, true); }
  }
  draw();
  const inactiveCount = users.filter(isInactive).length;
  return h('section', { class: 'admin' },
    h('div', { class: 'head-row' }, h('h1', {}, '🛠️ Accounts'), h('a', { class: 'btn ghost', href: '#/account' }, '← Account')),
    h('p', { class: 'muted small' }, `${users.length} account${users.length === 1 ? '' : 's'}, least active first. `,
      `"Inactive" = no visit or save in ${INACTIVE_DAYS}+ days (${inactiveCount} right now). Visits are only tracked from this update on, so before that it goes by their last save.`),
    h('label', { class: 'admin-filter' }, h('input', { type: 'checkbox', onchange: (e) => { onlyInactive = e.target.checked; draw(); } }), ' Only show inactive'),
    listEl);
}

// ---------- compare two people side by side ----------
async function viewCompare(pos, aId, bId, period) {
  if (!POSITIONS.includes(pos)) pos = 'QB';
  const [data, { periods }] = await Promise.all([
    api(`/api/board?pos=${pos}${period ? `&period=${period}` : ''}`),
    api('/api/periods'),
  ]);
  const players = data.players;
  const board = computeBoard(data.current);
  const byId = Object.fromEntries(data.current.map((e) => [e.userId, e]));
  const ranked = data.current.slice().sort((x, y) => x.displayName.localeCompare(y.displayName));
  // Defaults: me vs. the first other person with a list
  if (!aId) aId = byId[ME.id] ? ME.id : ranked[0]?.userId;
  if (!bId) bId = ranked.find((e) => e.userId !== aId)?.userId;
  const A = byId[aId], B = byId[bId];
  const hashFor = (o = {}) => {
    const x = { pos, a: aId, b: bId, period, ...o };
    return `#/compare/${x.pos}/${x.a || 0}/${x.b || 0}${x.period ? '/' + x.period : ''}`;
  };
  const people = USERS.slice().sort((x, y) => x.displayName.localeCompare(y.displayName));
  const picker = (val, key) => h('select', { onchange: (e) => (location.hash = hashFor({ [key]: Number(e.target.value) })) },
    h('option', { value: '' }, 'Pick someone…'),
    people.map((u) => h('option', { value: u.id, selected: u.id === val, disabled: !byId[u.id] },
      u.displayName + (byId[u.id] ? '' : ' (no list)'))));
  const weekSel = h('select', { onchange: (e) => (location.hash = hashFor({ period: Number(e.target.value) })) },
    periods.map((p) => h('option', { value: p, selected: p === data.period }, periodLabel(p))));
  const swap = h('button', { class: 'btn ghost', title: 'Swap sides', onclick: () => (location.hash = hashFor({ a: bId, b: aId })) }, '⇄');

  const header = [
    h('div', { class: 'head-row' }, h('h1', {}, 'Compare: ', POS_NAMES[pos]),
      h('div', { class: 'row-gap' }, posTabs(pos, (p) => hashFor({ pos: p })), weekSel)),
    h('div', { class: 'card compare-pick' }, picker(aId, 'a'), h('span', { class: 'vs' }, 'vs'), picker(bId, 'b'), swap),
  ];
  if (!A || !B || A === B) {
    return h('section', {}, header, h('div', { class: 'card center pad' },
      h('p', { class: 'big' }, '🥊'),
      h('p', {}, ranked.length < 2 ? `Need at least two people with ${POS_NAMES[pos].toLowerCase()} rankings to compare.` : 'Pick two different people.')));
  }

  // Highlight the same player in both columns on hover
  const highlight = (id, on) => document.querySelectorAll(`.cmp-list li[data-id="${CSS.escape(id)}"]`).forEach((el) => el.classList.toggle('hl', on));
  const column = (me, other) => {
    const shown = normalizeTiers(me.tiers, me.list.length);
    return h('div', { class: 'card cmp-col' },
      h('div', { class: 'cmp-head' }, h('span', { class: 'swatch', style: `background:${colorFor(me.userId)}` }),
        h('h2', {}, h('a', { href: `#/u/${me.userId}` }, me.displayName)),
        me.period < data.period ? h('span', { class: 'carried', title: `Carried over from week ${me.period % 100}` }, ' ↻') : null),
      h('ol', { class: 'ulist cmp-list' }, me.list.flatMap((id, i) => {
        const p = players[id];
        const j = other.list.indexOf(id);
        const d = j < 0 ? null : j - i; // positive = this person likes him more
        const cls = j < 0 ? 'none' : Math.abs(d) < 3 ? '' : d > 0 ? (d >= 8 ? 'hi2' : 'hi') : (d <= -8 ? 'lo2' : 'lo');
        const sep = (i === 0 || shown.includes(i)) && h('li', { class: 'tier-sep' }, h('span', {}, tierLabel(tierOf(i, shown))));
        const li = h('li', { 'data-id': id, onmouseenter: () => highlight(id, true), onmouseleave: () => highlight(id, false) },
          h('span', { class: 'num' }, i + 1), headshot(p),
          h('span', { class: 'name' }, plink(p, id), ' ', teamTag(p)),
          h('span', { class: `cell cmp-other ${cls}`, title: j < 0 ? `${other.displayName} didn't rank him` : `${other.displayName} has him #${j + 1}` },
            j < 0 ? '—' : `#${j + 1}`));
        return sep ? [sep, li] : [li];
      })));
  };

  // Summary: agreement + biggest splits
  const d = distance(A, B);
  const all = new Set([...A.list, ...B.list]);
  const splits = [...all].map((id) => {
    const ra = A.list.indexOf(id), rb = B.list.indexOf(id);
    return { id, ra: ra < 0 ? null : ra + 1, rb: rb < 0 ? null : rb + 1,
      gap: Math.abs((ra < 0 ? A.list.length : ra) - (rb < 0 ? B.list.length : rb)) };
  }).filter((x) => x.gap >= 3).sort((x, y) => y.gap - x.gap).slice(0, 8);
  const sameTop5 = A.list.slice(0, 5).filter((id) => B.list.slice(0, 5).includes(id)).length;
  const exact = A.list.filter((id, i) => B.list[i] === id).length;
  const verdict = d == null ? '' : d < 2 ? 'Same brain. Suspicious.' : d < 4 ? 'Mostly agree.' : d < 7 ? 'Some beef here.' : 'Do not let these two talk about football.';
  const summary = h('div', { class: 'card' }, h('h2', {}, '🥊 Head to head'),
    h('div', { class: 'cmp-stats' },
      h('div', {}, h('div', { class: 'tile-label' }, 'Avg spots apart'), h('div', { class: 'cmp-big' }, d == null ? '—' : d.toFixed(1)), h('div', { class: 'muted small' }, verdict)),
      h('div', {}, h('div', { class: 'tile-label' }, 'Shared top 5'), h('div', { class: 'cmp-big' }, `${sameTop5}/5`)),
      h('div', {}, h('div', { class: 'tile-label' }, 'Exact same spot'), h('div', { class: 'cmp-big' }, exact))),
    h('h3', {}, 'Biggest disagreements'),
    splits.length ? h('ul', { class: 'takes' }, splits.map((x) => h('li', {},
      h('b', {}, plink(players[x.id], x.id)), ': ',
      A.displayName, ' ', h('span', { class: 'pill' }, x.ra ? `#${x.ra}` : '—'), ' vs ',
      B.displayName, ' ', h('span', { class: 'pill' }, x.rb ? `#${x.rb}` : '—'))))
      : h('p', { class: 'muted' }, 'Nobody is 3+ spots apart on anyone. Boring.'));

  const share = () => copyText(`${A.displayName} vs ${B.displayName}: ${pos} (${periodLabel(data.period)})\n` +
    Array.from({ length: Math.min(12, Math.max(A.list.length, B.list.length)) }, (_, i) =>
      `${i + 1}. ${A.list[i] ? playerName(players[A.list[i]], A.list[i]) : '—'}  |  ${B.list[i] ? playerName(players[B.list[i]], B.list[i]) : '—'}`).join('\n'));

  return h('section', {}, header, summary,
    h('p', { class: 'muted small legend' }, 'Next to each player is where the other person has him: ',
      h('span', { class: 'cell hi' }, 'green'), ' = this side likes him 3+ spots more, ', h('span', { class: 'cell lo' }, 'red'), ' = 3+ spots less. ',
      h('button', { class: 'btn ghost', onclick: share }, 'Copy side-by-side')),
    h('div', { class: 'cmp-grid' }, column(A, B), column(B, A)));
}
// ---------- router ----------
// Navigate, and re-render even if we're already on that hash (no hashchange fires then).
function go(hash) {
  if (location.hash === hash) route(); else location.hash = hash;
}
async function route() {
  const [, view = 'board', a, b, c, d] = location.hash.split('/');
  const app = document.getElementById('app');
  renderNav();
  try {
    let el;
    if (!ME && view !== 'signup') el = viewLogin('login');
    else if (view === 'signup') el = ME ? (go('#/board/QB'), null) : viewLogin('signup');
    else if (view === 'rank') el = await viewRank(a);
    else if (view === 'compare') el = await viewCompare(a, Number(b) || null, Number(c) || null, Number(d) || null);
    else if (view === 'u') el = await viewUser(Number(a));
    else if (view === 'account') el = viewAccount();
    else if (view === 'admin') el = await viewAdmin();
    else if (view === 'standings') el = await viewStandings();
    else if (view === 'recap') el = await viewRecap(Number(a) || null);
    else if (view === 'p') el = await viewPlayer(decodeURIComponent(a || ''));
    else el = await viewBoard(a, Number(b) || null);
    // Display name still equal to the username? Everyone can see it, so nudge them to change it.
    const exposed = ME && ME.displayName.toLowerCase() === ME.username.toLowerCase();
    const nudge = exposed && view !== 'account' && h('div', { class: 'card nudge' },
      '🔒 Your display name is your username, so everyone in the group can see half your login. ',
      h('a', { href: '#/account' }, 'Pick a different display name'), '.');
    // Haven't chosen team colors yet? Invite them (once they pick, or keep the Bills, it goes away everywhere).
    const askTheme = ME && !ME.theme && view !== 'account' && h('div', { class: 'card theme-prompt' },
      h('span', { class: 'theme-prompt-sw', 'aria-hidden': 'true' }, ['KC', 'GB', 'DAL', 'PHI', 'SF'].map((t) => h('i', { style: `background:${TEAMS[t].c1}` }))),
      h('div', { class: 'theme-prompt-text' }, h('b', {}, '🎨 New: put the site in your team\'s colors.'), ' Only you see it.'),
      h('div', { class: 'btns' },
        h('a', { class: 'btn primary', href: '#/account/colors' }, 'Pick my team'),
        h('button', { class: 'btn ghost', onclick: async (e) => {
          e.target.disabled = true;
          try { await api('/api/account', { method: 'POST', body: { theme: DEFAULT_TEAM } }); ME.theme = DEFAULT_TEAM; e.target.closest('.theme-prompt').remove(); toast('🦬 Bills colors it is.'); }
          catch (ex) { e.target.disabled = false; toast(ex.message, true); }
        } }, 'Keep the Bills')));
    if (el) app.replaceChildren(...[nudge, askTheme, el].filter(Boolean));
    if (view === 'account' && a === 'colors') document.getElementById('team-colors')?.scrollIntoView({ behavior: calm() ? 'auto' : 'smooth', block: 'start' });
  } catch (e) {
    if (e.status === 401) { ME = null; app.replaceChildren(viewLogin('login')); renderNav(); }
    else app.replaceChildren(h('div', { class: 'card center pad' }, h('p', { class: 'error' }, e.message)));
  }
}
window.addEventListener('hashchange', (e) => {
  if (dirty && e.oldURL.includes('#/rank') && !confirm('You have unsaved ranking changes. Leave anyway?')) {
    history.replaceState(null, '', e.oldURL); return;
  }
  dirty = false; route();
});
window.addEventListener('beforeunload', (e) => { if (dirty) e.preventDefault(); });

async function boot() {
  const r = await api('/api/me');
  ME = r.user; STATE = r.state; POSITIONS = r.positions; NEEDS_CODE = r.needsCode; USERS = r.users || [];
  if (ME) applyTheme(ME.theme || DEFAULT_TEAM);
}
boot().then(route).catch((e) => (document.getElementById('app').textContent = 'Could not reach the server: ' + e.message));
