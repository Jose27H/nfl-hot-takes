// Hot Takes HQ — frontend. No framework, no build step.
const POS_NAMES = { QB: 'Quarterbacks', RB: 'Running Backs', WR: 'Wide Receivers', TE: 'Tight Ends' };
let ME = null, STATE = null, POSITIONS = ['QB', 'RB', 'WR', 'TE'], NEEDS_CODE = false;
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
const teamTag = (p) => h('span', { class: 'team' }, p?.team || '—');
function posTabs(active, hrefFor) {
  return h('div', { class: 'tabs' }, POSITIONS.map((pos) =>
    h('a', { href: hrefFor(pos), class: pos === active ? 'tab active' : 'tab' }, pos)));
}
async function getPlayers(pos) {
  if (!playerCache[pos]) playerCache[pos] = (await api(`/api/players?pos=${pos}`)).players;
  return playerCache[pos];
}
async function copyText(text) {
  try { await navigator.clipboard.writeText(text); toast('Copied — go start a fight 🥊'); }
  catch { prompt('Copy this:', text); }
}

// ---------- consensus math ----------
// Each friend's list counts. If you didn't rank someone, they count as (your list length + 1) for you.
function computeBoard(entries) {
  const lists = entries.filter((e) => e.list.length);
  const all = new Set(lists.flatMap((e) => e.list));
  const rows = [...all].map((id) => {
    let sum = 0, count = 0; const ranks = {};
    for (const e of lists) {
      const i = e.list.indexOf(id);
      const r = i >= 0 ? i + 1 : e.list.length + 1;
      if (i >= 0) { ranks[e.userId] = i + 1; count++; }
      sum += r;
    }
    const actual = Object.values(ranks);
    return { id, avg: sum / lists.length, count, ranks, spread: actual.length > 1 ? Math.max(...actual) - Math.min(...actual) : 0 };
  });
  rows.sort((a, b) => a.avg - b.avg || b.count - a.count);
  rows.forEach((r, i) => (r.rank = i + 1));
  return { rows, lists, byId: Object.fromEntries(rows.map((r) => [r.id, r])) };
}
function hotTakes(board, players, limit = 6) {
  if (board.lists.length < 2) return [];
  const takes = [];
  for (const e of board.lists) {
    e.list.forEach((id, i) => {
      const mine = i + 1, cons = board.byId[id].rank, diff = cons - mine;
      if (Math.abs(diff) < 3) return;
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
      link('#/account', ME.displayName, 'account', '👤'),
    );
  } else nav.append(link('#/login', 'Log in', 'login'));
  const wb = document.getElementById('weekbar');
  wb.textContent = STATE ? `${STATE.season} season · ${STATE.week ? `Week ${STATE.week}` : 'Offseason'} — rankings you save now count for this week` : '';
}

// ---------- views ----------
function viewLogin(mode = 'login') {
  const err = h('p', { class: 'error' });
  const form = h('form', { class: 'card auth' },
    h('h1', {}, mode === 'login' ? 'Welcome back' : 'Join the group'),
    h('p', { class: 'muted' }, mode === 'login' ? 'Log in to defend your takes.' : 'Make an account so your bad opinions are on the record.'),
    h('label', {}, 'Username', h('input', { name: 'username', autocomplete: 'username', required: true, autocapitalize: 'none' })),
    mode === 'signup' && h('label', {}, 'Display name', h('input', { name: 'displayName', placeholder: 'What your friends call you', maxlength: 30 })),
    h('label', {}, 'Password', h('input', { name: 'password', type: 'password', autocomplete: mode === 'login' ? 'current-password' : 'new-password', required: true, minlength: mode === 'signup' ? 6 : null })),
    mode === 'signup' && NEEDS_CODE && h('label', {}, 'Group code', h('input', { name: 'code', required: true, placeholder: 'Ask whoever set this up' })),
    err,
    h('button', { class: 'btn primary wide', type: 'submit' }, mode === 'login' ? 'Log in' : 'Create account'),
    h('p', { class: 'muted center' }, mode === 'login'
      ? ['New here? ', h('a', { href: '#/signup' }, 'Make an account')]
      : ['Already have one? ', h('a', { href: '#/login' }, 'Log in')]),
  );
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const body = Object.fromEntries(new FormData(form));
    try {
      await api(mode === 'login' ? '/api/login' : '/api/signup', { method: 'POST', body });
      await boot();
      if (!ME) throw new Error("Logged in, but your browser didn't keep the login cookie. Open the site at its https:// address (not http://) and make sure cookies are allowed.");
      go(mode === 'signup' ? '#/rank/QB' : '#/board/QB');
    } catch (ex) { err.textContent = ex.message; }
  });
  return form;
}

async function viewRank(pos) {
  if (!POSITIONS.includes(pos)) pos = 'QB';
  const [{ rankings, players: known }, pool] = await Promise.all([api('/api/my-rankings'), getPlayers(pos)]);
  const byId = { ...known };
  for (const p of pool) byId[p.id] = p;
  let list = [...rankings[pos].list];
  const saved = rankings[pos];
  dirty = false;

  const listEl = h('ol', { class: 'mylist' });
  const status = h('span', { class: 'muted small' });
  const saveBtn = h('button', { class: 'btn primary', onclick: save }, 'Save rankings');
  const search = h('input', { type: 'search', placeholder: `Search ${POS_NAMES[pos].toLowerCase()}…`, oninput: drawPool });
  const poolEl = h('div', { class: 'pool' });

  function markDirty() { dirty = true; drawStatus(); }
  function drawStatus() {
    status.textContent = dirty ? 'Unsaved changes'
      : saved.period ? `Saved · ${periodLabel(saved.period)}${saved.period !== STATE.period ? ' (carried over — save to lock in this week)' : ''}` : 'Not ranked yet';
    status.classList.toggle('warn', dirty);
  }
  function move(i, j) {
    if (j < 0 || j >= list.length) return;
    const [x] = list.splice(i, 1); list.splice(j, 0, x); markDirty(); drawList();
  }
  function drawList() {
    listEl.replaceChildren(...list.map((id, i) => {
      const p = byId[id];
      const li = h('li', { class: 'row', 'data-id': id },
        h('span', { class: 'handle', title: 'Drag to reorder', 'aria-hidden': 'true' }, '⠿'),
        h('button', { class: 'num', title: 'Move to a specific spot', onclick: () => {
          const to = parseInt(prompt(`Move ${playerName(p, id)} to which spot? (1–${list.length})`, i + 1), 10);
          if (to >= 1 && to <= list.length) move(i, to - 1);
        } }, i + 1),
        headshot(p),
        h('span', { class: 'name' }, playerName(p, id), ' ', teamTag(p)),
        h('span', { class: 'ctrls' },
          h('button', { class: 'icon', title: 'Up', 'aria-label': 'Move up', onclick: () => move(i, i - 1), disabled: i === 0 }, '▲'),
          h('button', { class: 'icon', title: 'Down', 'aria-label': 'Move down', onclick: () => move(i, i + 1), disabled: i === list.length - 1 }, '▼'),
          h('button', { class: 'icon x', title: 'Remove', 'aria-label': 'Remove', onclick: () => { list.splice(i, 1); markDirty(); drawList(); drawPool(); } }, '✕')),
      );
      return li;
    }));
    if (!list.length) listEl.append(h('li', { class: 'empty muted' }, 'Tap players on the right to start your list. Best first.'));
    enableDrag(listEl, (from, to) => move(from, to));
  }
  function drawPool() {
    const q = search.value.trim().toLowerCase();
    const inList = new Set(list);
    const matches = pool.filter((p) => !inList.has(p.id) && (!q || p.name.toLowerCase().includes(q) || (p.team || '').toLowerCase() === q));
    poolEl.replaceChildren(...matches.slice(0, 60).map((p) =>
      h('button', { class: 'poolrow', onclick: () => { list.push(p.id); markDirty(); drawList(); drawPool(); listEl.lastChild?.scrollIntoView({ block: 'nearest' }); } },
        headshot(p), h('span', { class: 'name' }, p.name), teamTag(p), h('span', { class: 'add' }, '+'))));
    if (!matches.length) poolEl.append(h('p', { class: 'muted small pad' }, q ? 'Nobody matches. Add them below 👇' : 'Everyone is ranked. Absolute madman.'));
  }
  async function save() {
    try {
      saveBtn.disabled = true;
      const r = await api('/api/rankings', { method: 'PUT', body: { pos, list } });
      saved.period = r.period; dirty = false; drawStatus(); toast(`${pos} rankings saved for week ${r.period % 100} ✅`);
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
      custom.reset(); markDirty(); drawList(); drawPool();
    } catch (ex) { toast(ex.message, true); }
  });
  const share = () => copyText(`My ${pos} rankings (${periodLabel(STATE.period)}):\n` +
    list.map((id, i) => `${i + 1}. ${playerName(byId[id], id)}`).join('\n'));

  drawList(); drawPool(); drawStatus();
  return h('section', {},
    h('div', { class: 'head-row' },
      h('h1', {}, 'My ', POS_NAMES[pos]),
      posTabs(pos, (p) => `#/rank/${p}`)),
    h('div', { class: 'rank-grid' },
      h('div', { class: 'card' },
        h('div', { class: 'card-head' }, h('div', {}, h('h2', {}, 'Your list'), status),
          h('div', { class: 'btns' }, h('button', { class: 'btn ghost', onclick: share, disabled: !list.length }, 'Copy'), saveBtn)),
        listEl,
        list.length > 0 && h('p', { class: 'muted small' }, 'Drag ⠿, use the arrows, or tap a number to jump. Rank as many as you want (max 100).')),
      h('div', { class: 'card' },
        h('h2', {}, 'Add players'),
        h('p', { class: 'muted small' }, 'Sorted by fantasy popularity. Search by name or team (e.g. "KC").'),
        search, poolEl, custom)),
  );
}

// Pointer-based drag reordering (works with mouse and touch).
function enableDrag(listEl, onDrop) {
  listEl.querySelectorAll('.handle').forEach((handle) => {
    handle.addEventListener('pointerdown', (e) => {
      const li = handle.closest('li');
      const items = [...listEl.children];
      const from = items.indexOf(li);
      li.classList.add('dragging');
      handle.setPointerCapture(e.pointerId);
      e.preventDefault();
      const onMove = (ev) => {
        const sibs = [...listEl.children].filter((x) => x !== li);
        const after = sibs.find((s) => ev.clientY < s.getBoundingClientRect().top + s.offsetHeight / 2);
        listEl.insertBefore(li, after || null);
      };
      const onUp = () => {
        handle.removeEventListener('pointermove', onMove);
        li.classList.remove('dragging');
        const to = [...listEl.children].indexOf(li);
        if (to !== from) onDrop(from, to);
      };
      handle.addEventListener('pointermove', onMove);
      handle.addEventListener('pointerup', onUp, { once: true });
      handle.addEventListener('pointercancel', onUp, { once: true });
    });
  });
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

  if (!people.length) {
    return h('section', {}, header, h('div', { class: 'card center pad' },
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

  const table = h('table', { class: 'board' },
    h('thead', {}, h('tr', {},
      h('th', {}, '# Player'), h('th', { class: 'r', title: 'Average rank' }, 'Avg'),
      people.map((e) => h('th', { class: 'r person' }, h('a', { href: `#/u/${encodeURIComponent(e.username)}` }, e.displayName))),
      h('th', { title: 'How far apart the highest and lowest ranks are' }, 'Beef 🔥'))),
    h('tbody', {}, board.rows.map((r) => {
      const p = players[r.id];
      return h('tr', {},
        h('td', { class: 'pl' }, h('div', { class: 'plin' }, rankEl(r), headshot(p), h('span', { class: 'name' }, playerName(p, r.id)), teamTag(p))),
        h('td', { class: 'r muted' }, r.avg.toFixed(1)),
        people.map((e) => { const c = cellOf(r, e); return h('td', { class: `r cell ${c.cls}`, title: c.title }, c.text); }),
        h('td', {}, beefEl(r)));
    })));

  const stacked = h('ol', { class: 'mboard' }, board.rows.map((r) => {
    const p = players[r.id];
    return h('li', {},
      h('div', { class: 'mtop' }, rankEl(r), headshot(p),
        h('span', { class: 'name' }, playerName(p, r.id), ' ', teamTag(p)),
        h('span', { class: 'mavg' }, h('small', {}, 'avg '), r.avg.toFixed(1))),
      h('div', { class: 'mchips' },
        people.map((e) => { const c = cellOf(r, e); return h('span', { class: `chip cell ${c.cls}`, title: c.title }, h('span', { class: 'who' }, e.displayName), h('b', {}, c.text)); }),
        r.spread > 0 && beefEl(r)));
  }));

  // ---- hot takes ----
  const takes = hotTakes(board, players);
  const takesCard = h('div', { class: 'card' }, h('h2', {}, '🌶️ Hottest takes'),
    takes.length ? h('ul', { class: 'takes' }, takes.map((t) => h('li', {},
      h('b', {}, t.who.displayName), ` has `, h('b', {}, playerName(players[t.id], t.id)), ` at `,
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
      h('ol', { class: 'pairs' }, contrarian.map((c) => h('li', {}, h('a', { href: `#/u/${encodeURIComponent(c.e.username)}` }, c.e.displayName),
        h('span', { class: 'pill' }, c.d.toFixed(1))))),
    ] : h('p', { class: 'muted' }, 'Need at least two people.'));

  const shareCons = () => copyText(`Group ${pos} consensus (${periodLabel(data.period)}):\n` +
    board.rows.slice(0, 15).map((r) => `${r.rank}. ${playerName(players[r.id], r.id)} (avg ${r.avg.toFixed(1)})`).join('\n'));

  const last = Math.max(...people.map((e) => e.updatedAt));
  return h('section', {}, header,
    h('div', { class: 'board-grid' },
      h('div', { class: 'card scroll' },
        h('div', { class: 'card-head' },
          h('div', {}, h('h2', {}, 'Group consensus'),
            h('span', { class: 'muted small' }, `${people.length} ranker${people.length > 1 ? 's' : ''} · last update ${new Date(last).toLocaleString()}`)),
          h('button', { class: 'btn ghost', onclick: shareCons }, 'Copy top 15')),
        h('div', { class: 'legend small muted' },
          h('span', { class: 'cell hi' }, 'higher'), ' / ', h('span', { class: 'cell lo' }, 'lower'), ' than the group by 3+ spots. Unranked players count as last+1.'),
        h('div', { class: 'tablewrap' }, table), stacked),
      h('div', { class: 'side' }, takesCard, agreeCard)));
}

async function viewUser(username) {
  const boards = await Promise.all(POSITIONS.map((p) => api(`/api/board?pos=${p}`)));
  let who = null;
  const cols = boards.map((data) => {
    const board = computeBoard(data.current);
    const e = data.current.find((x) => x.username === username);
    if (e) who = e;
    const prevE = data.previous.find((x) => x.username === username);
    return h('div', { class: 'card' },
      h('h2', {}, POS_NAMES[data.pos]),
      e && e.list.length ? [
        h('p', { class: 'muted small' }, `Saved ${periodLabel(e.period)}`),
        h('ol', { class: 'ulist' }, e.list.map((id, i) => {
          const p = data.players[id];
          const cons = board.byId[id]?.rank;
          const d = cons ? cons - (i + 1) : 0;
          const was = prevE ? prevE.list.indexOf(id) : -1;
          const mv = prevE ? (was >= 0 ? was - i : null) : 0;
          return h('li', {},
            h('span', { class: 'num' }, i + 1), headshot(p),
            h('span', { class: 'name' }, playerName(p, id), ' ', teamTag(p)),
            mv ? h('span', { class: mv > 0 ? 'up' : 'down', title: 'vs their previous week' }, mv > 0 ? `▲${mv}` : `▼${-mv}`)
              : mv === null ? h('span', { class: 'new' }, 'new') : null,
            Math.abs(d) >= 3 && h('span', { class: `tag ${d > 0 ? 'hi' : 'lo'}`, title: `Group has him #${cons}` }, `grp #${cons}`));
        })),
      ] : h('p', { class: 'muted' }, 'No rankings yet. Coward.'));
  });
  return h('section', {},
    h('div', { class: 'head-row' }, h('h1', {}, who ? `${who.displayName}'s takes` : `@${username}`),
      h('a', { class: 'btn ghost', href: '#/board/QB' }, '← Board')),
    h('p', { class: 'muted small' }, '“grp #” shows where the group has a player when this person is 3+ spots off. Arrows are changes since their previous save.'),
    h('div', { class: 'user-grid' }, cols));
}

function viewAccount() {
  const form = h('form', { class: 'card auth' },
    h('h1', {}, 'Your account'),
    h('p', { class: 'muted' }, `Logged in as @${ME.username}`),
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
  return form;
}

// ---------- router ----------
// Navigate, and re-render even if we're already on that hash (no hashchange fires then).
function go(hash) {
  if (location.hash === hash) route(); else location.hash = hash;
}
async function route() {
  const [, view = 'board', a, b] = location.hash.split('/');
  const app = document.getElementById('app');
  renderNav();
  try {
    let el;
    if (!ME && view !== 'signup') el = viewLogin('login');
    else if (view === 'signup') el = ME ? (go('#/board/QB'), null) : viewLogin('signup');
    else if (view === 'rank') el = await viewRank(a);
    else if (view === 'u') el = await viewUser(decodeURIComponent(a || ''));
    else if (view === 'account') el = viewAccount();
    else el = await viewBoard(a, Number(b) || null);
    if (el) app.replaceChildren(el);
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
  ME = r.user; STATE = r.state; POSITIONS = r.positions; NEEDS_CODE = r.needsCode;
}
boot().then(route).catch((e) => (document.getElementById('app').textContent = 'Could not reach the server: ' + e.message));
