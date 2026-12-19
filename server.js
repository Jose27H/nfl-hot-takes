// NFL Rankings — tiny self-hosted app for arguing with your friends.
// Zero dependencies: Node 22.13+ (built-in node:sqlite).
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT) || 3000;
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const GROUP_CODE = process.env.GROUP_CODE || ''; // if set, required to sign up
const PUBLIC_DIR = path.join(__dirname, 'public');
const POSITIONS = ['QB', 'RB', 'WR', 'TE'];
const SESSION_DAYS = 60;

fs.mkdirSync(DATA_DIR, { recursive: true });
const db = new DatabaseSync(path.join(DATA_DIR, 'nfl.db'));
db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT NOT NULL UNIQUE COLLATE NOCASE,
    display_name TEXT NOT NULL,
    pass_hash TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS sessions (
    token TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS players (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    pos TEXT NOT NULL,
    team TEXT,
    pop INTEGER,
    custom INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS rankings (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    period INTEGER NOT NULL,          -- season*100 + week
    pos TEXT NOT NULL,
    list TEXT NOT NULL,               -- JSON array of player ids, best first
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, period, pos)
  );
  CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT);
`);

const now = () => Date.now();
const getMeta = (k) => db.prepare('SELECT value FROM meta WHERE key=?').get(k)?.value;
const setMeta = (k, v) => db.prepare('INSERT INTO meta(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(k, String(v));

// ---------- NFL week + players (from Sleeper's free public API) ----------
let stateCache = { at: 0, value: null };
function fallbackState() {
  const d = new Date();
  const season = d.getUTCMonth() >= 2 ? d.getUTCFullYear() : d.getUTCFullYear() - 1;
  // Week 1 kicks off the Thursday after Labor Day (first Monday of September).
  const sept1 = new Date(Date.UTC(season, 8, 1));
  const laborDay = 1 + ((8 - sept1.getUTCDay()) % 7);
  const kickoff = Date.UTC(season, 8, laborDay + 3) - 2 * 86400000; // count weeks Tue→Mon
  const week = Math.floor((d - kickoff) / (7 * 86400000)) + 1;
  return { season, week: Math.max(0, Math.min(week, 22)) };
}
async function nflState() {
  if (stateCache.value && now() - stateCache.at < 30 * 60 * 1000) return stateCache.value;
  let value;
  try {
    const r = await fetch('https://api.sleeper.app/v1/state/nfl', { signal: AbortSignal.timeout(8000) });
    const s = await r.json();
    value = { season: Number(s.season), week: Number(s.leg ?? s.week) || 0, seasonType: s.season_type };
  } catch {
    value = { ...fallbackState(), seasonType: 'unknown' };
  }
  stateCache = { at: now(), value };
  return value;
}
const periodOf = (s) => s.season * 100 + s.week;

async function refreshPlayers(force = false) {
  const last = Number(getMeta('players_refreshed') || 0);
  const count = db.prepare('SELECT COUNT(*) c FROM players WHERE custom=0').get().c;
  if (!force && count > 0 && now() - last < 24 * 3600 * 1000) return;
  try {
    console.log('Refreshing players from Sleeper…');
    const r = await fetch('https://api.sleeper.app/v1/players/nfl', { signal: AbortSignal.timeout(60000) });
    const all = await r.json();
    const upsert = db.prepare(`INSERT INTO players(id,name,pos,team,pop,custom) VALUES(?,?,?,?,?,0)
      ON CONFLICT(id) DO UPDATE SET name=excluded.name,pos=excluded.pos,team=excluded.team,pop=excluded.pop`);
    db.exec('BEGIN');
    // Players who left the pool (retired/cut) keep their row so old rankings still show names; just mark them teamless.
    db.exec("UPDATE players SET team=NULL, pop=NULL WHERE custom=0");
    let n = 0;
    for (const p of Object.values(all)) {
      if (!POSITIONS.includes(p.position) || !p.team || !p.active) continue;
      upsert.run(String(p.player_id), p.full_name || `${p.first_name} ${p.last_name}`, p.position, p.team, p.search_rank ?? null);
      n++;
    }
    db.exec('COMMIT');
    setMeta('players_refreshed', now());
    console.log(`Loaded ${n} players.`);
  } catch (e) {
    try { db.exec('ROLLBACK'); } catch {}
    console.error('Player refresh failed (custom players still work):', e.message);
  }
}

// ---------- auth ----------
function hashPassword(pw) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(pw, salt, 64).toString('hex');
  return `${salt}:${hash}`;
}
function checkPassword(pw, stored) {
  const [salt, hash] = stored.split(':');
  const test = crypto.scryptSync(pw, salt, 64);
  return crypto.timingSafeEqual(test, Buffer.from(hash, 'hex'));
}
function createSession(userId) {
  const token = crypto.randomBytes(32).toString('hex');
  db.prepare('INSERT INTO sessions(token,user_id,expires_at) VALUES(?,?,?)').run(token, userId, now() + SESSION_DAYS * 86400000);
  return token;
}
function parseCookies(req) {
  const out = {};
  for (const part of (req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}
function currentUser(req) {
  const token = parseCookies(req).sid;
  if (!token) return null;
  return db.prepare(`SELECT u.id, u.username, u.display_name AS displayName FROM sessions s JOIN users u ON u.id=s.user_id
    WHERE s.token=? AND s.expires_at>?`).get(token, now()) || null;
}
function sessionCookie(req, token, maxAgeSec) {
  const secure = req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : '';
  return `sid=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAgeSec}${secure}`;
}
// naive login throttling: 10 failures per 15 min per IP
const failures = new Map();
function throttled(ip) {
  const f = failures.get(ip);
  return f && f.count >= 10 && now() - f.first < 15 * 60 * 1000;
}
function recordFailure(ip) {
  const f = failures.get(ip);
  if (!f || now() - f.first > 15 * 60 * 1000) failures.set(ip, { count: 1, first: now() });
  else f.count++;
}

// ---------- http helpers ----------
class HttpError extends Error { constructor(status, msg) { super(msg); this.status = status; } }
function send(res, status, body, headers = {}) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers });
  res.end(JSON.stringify(body));
}
async function readJson(req) {
  let size = 0; const chunks = [];
  for await (const c of req) { size += c.length; if (size > 200_000) throw new HttpError(413, 'Too big'); chunks.push(c); }
  try { return JSON.parse(Buffer.concat(chunks).toString() || '{}'); } catch { throw new HttpError(400, 'Bad JSON'); }
}
function requireUser(req) {
  const u = currentUser(req);
  if (!u) throw new HttpError(401, 'Log in first');
  return u;
}
const str = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

// Each user's ranking "as of" a period = their latest saved list at or before it.
function effectiveRankings(pos, period) {
  return db.prepare(`
    SELECT r.user_id AS userId, u.display_name AS displayName, u.username, r.list, r.period, r.updated_at AS updatedAt
    FROM rankings r JOIN users u ON u.id=r.user_id
    WHERE r.pos=? AND r.period = (SELECT MAX(period) FROM rankings r2 WHERE r2.user_id=r.user_id AND r2.pos=r.pos AND r2.period<=?)
  `).all(pos, period).map((r) => ({ ...r, list: JSON.parse(r.list) }));
}
function playersById(ids) {
  if (!ids.size) return {};
  const out = {};
  const stmt = db.prepare('SELECT id,name,pos,team,custom FROM players WHERE id=?');
  for (const id of ids) { const p = stmt.get(id); if (p) out[id] = p; }
  return out;
}

// ---------- routes ----------
async function api(req, res, url) {
  const route = `${req.method} ${url.pathname}`;
  const ip = req.headers['x-forwarded-for']?.split(',')[0].trim() || req.socket.remoteAddress;

  switch (route) {
    case 'GET /api/me': {
      const s = await nflState();
      return send(res, 200, { user: currentUser(req), state: { ...s, period: periodOf(s) }, needsCode: !!GROUP_CODE, positions: POSITIONS });
    }
    case 'POST /api/signup': {
      const b = await readJson(req);
      if (throttled(ip)) throw new HttpError(429, 'Too many attempts, try again later');
      const username = str(b.username, 24).toLowerCase();
      const displayName = str(b.displayName, 30) || username;
      const password = typeof b.password === 'string' ? b.password : '';
      if (!/^[a-z0-9_.-]{2,24}$/.test(username)) throw new HttpError(400, 'Username: 2–24 letters, numbers, _ . -');
      if (password.length < 6) throw new HttpError(400, 'Password must be at least 6 characters');
      if (GROUP_CODE && str(b.code, 100) !== GROUP_CODE) { recordFailure(ip); throw new HttpError(403, 'Wrong group code'); }
      if (db.prepare('SELECT 1 FROM users WHERE username=?').get(username)) throw new HttpError(409, 'Username taken');
      const { lastInsertRowid } = db.prepare('INSERT INTO users(username,display_name,pass_hash,created_at) VALUES(?,?,?,?)')
        .run(username, displayName, hashPassword(password), now());
      const token = createSession(Number(lastInsertRowid));
      return send(res, 200, { ok: true }, { 'Set-Cookie': sessionCookie(req, token, SESSION_DAYS * 86400) });
    }
    case 'POST /api/login': {
      const b = await readJson(req);
      if (throttled(ip)) throw new HttpError(429, 'Too many attempts, try again later');
      const u = db.prepare('SELECT id, pass_hash FROM users WHERE username=?').get(str(b.username, 24).toLowerCase());
      if (!u || !checkPassword(String(b.password || ''), u.pass_hash)) { recordFailure(ip); throw new HttpError(401, 'Wrong username or password'); }
      const token = createSession(u.id);
      return send(res, 200, { ok: true }, { 'Set-Cookie': sessionCookie(req, token, SESSION_DAYS * 86400) });
    }
    case 'POST /api/logout': {
      const token = parseCookies(req).sid;
      if (token) db.prepare('DELETE FROM sessions WHERE token=?').run(token);
      return send(res, 200, { ok: true }, { 'Set-Cookie': sessionCookie(req, '', 0) });
    }
    case 'POST /api/account': {
      const me = requireUser(req);
      const b = await readJson(req);
      const displayName = str(b.displayName, 30);
      if (displayName) db.prepare('UPDATE users SET display_name=? WHERE id=?').run(displayName, me.id);
      if (b.newPassword) {
        const u = db.prepare('SELECT pass_hash FROM users WHERE id=?').get(me.id);
        if (!checkPassword(String(b.oldPassword || ''), u.pass_hash)) throw new HttpError(401, 'Current password is wrong');
        if (String(b.newPassword).length < 6) throw new HttpError(400, 'Password must be at least 6 characters');
        db.prepare('UPDATE users SET pass_hash=? WHERE id=?').run(hashPassword(String(b.newPassword)), me.id);
      }
      return send(res, 200, { ok: true });
    }
    case 'GET /api/players': {
      const pos = url.searchParams.get('pos');
      if (!POSITIONS.includes(pos)) throw new HttpError(400, 'Bad position');
      const players = db.prepare(`SELECT id,name,pos,team,custom FROM players WHERE pos=? AND (team IS NOT NULL OR custom=1)
        ORDER BY custom DESC, pop IS NULL, pop, name`).all(pos);
      return send(res, 200, { players });
    }
    case 'POST /api/players': {
      requireUser(req);
      const b = await readJson(req);
      const name = str(b.name, 50);
      const pos = str(b.pos, 3);
      const team = str(b.team, 4).toUpperCase() || 'FA';
      if (!name || !POSITIONS.includes(pos)) throw new HttpError(400, 'Need a name and position');
      const existing = db.prepare('SELECT id,name,pos,team,custom FROM players WHERE custom=1 AND pos=? AND name=? COLLATE NOCASE').get(pos, name);
      if (existing) return send(res, 200, { player: existing });
      const id = 'c_' + crypto.randomBytes(6).toString('hex');
      db.prepare('INSERT INTO players(id,name,pos,team,pop,custom) VALUES(?,?,?,?,NULL,1)').run(id, name, pos, team);
      return send(res, 200, { player: { id, name, pos, team, custom: 1 } });
    }
    case 'GET /api/my-rankings': {
      const me = requireUser(req);
      const s = await nflState();
      const out = {};
      for (const pos of POSITIONS) {
        const r = db.prepare('SELECT list, period, updated_at FROM rankings WHERE user_id=? AND pos=? AND period<=? ORDER BY period DESC LIMIT 1')
          .get(me.id, pos, periodOf(s));
        out[pos] = r ? { list: JSON.parse(r.list), period: r.period, updatedAt: r.updated_at } : { list: [], period: null };
      }
      const ids = new Set(Object.values(out).flatMap((r) => r.list));
      return send(res, 200, { rankings: out, players: playersById(ids) });
    }
    case 'PUT /api/rankings': {
      const me = requireUser(req);
      const b = await readJson(req);
      const pos = b.pos;
      if (!POSITIONS.includes(pos)) throw new HttpError(400, 'Bad position');
      if (!Array.isArray(b.list) || b.list.length > 100) throw new HttpError(400, 'List must have at most 100 players');
      const list = [...new Set(b.list.map(String))];
      const check = db.prepare('SELECT pos FROM players WHERE id=?');
      for (const id of list) if (check.get(id)?.pos !== pos) throw new HttpError(400, `Unknown ${pos}: ${id}`);
      const period = periodOf(await nflState());
      db.prepare(`INSERT INTO rankings(user_id,period,pos,list,updated_at) VALUES(?,?,?,?,?)
        ON CONFLICT(user_id,period,pos) DO UPDATE SET list=excluded.list, updated_at=excluded.updated_at`)
        .run(me.id, period, pos, JSON.stringify(list), now());
      return send(res, 200, { ok: true, period });
    }
    case 'GET /api/periods': {
      const s = await nflState();
      const rows = db.prepare('SELECT DISTINCT period FROM rankings ORDER BY period DESC').all().map((r) => r.period);
      const cur = periodOf(s);
      if (!rows.includes(cur)) rows.unshift(cur);
      return send(res, 200, { periods: rows.sort((a, b) => b - a), current: cur });
    }
    case 'GET /api/board': {
      const pos = url.searchParams.get('pos');
      if (!POSITIONS.includes(pos)) throw new HttpError(400, 'Bad position');
      const s = await nflState();
      const period = Number(url.searchParams.get('period')) || periodOf(s);
      const prevPeriod = db.prepare('SELECT MAX(period) p FROM rankings WHERE pos=? AND period<?').get(pos, period).p;
      const current = effectiveRankings(pos, period);
      const previous = prevPeriod ? effectiveRankings(pos, prevPeriod) : [];
      const ids = new Set([...current, ...previous].flatMap((r) => r.list));
      return send(res, 200, { pos, period, prevPeriod, current, previous, players: playersById(ids) });
    }
  }
  throw new HttpError(404, 'Not found');
}

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon' };
function serveStatic(req, res, url) {
  let p = decodeURIComponent(url.pathname);
  if (p === '/') p = '/index.html';
  const file = path.normalize(path.join(PUBLIC_DIR, p));
  if (!file.startsWith(PUBLIC_DIR + path.sep)) { res.writeHead(403); return res.end(); }
  fs.readFile(file, (err, data) => {
    if (err) {
      // SPA fallback
      return fs.readFile(path.join(PUBLIC_DIR, 'index.html'), (e2, html) => {
        res.writeHead(e2 ? 404 : 200, { 'Content-Type': MIME['.html'] });
        res.end(html || 'Not found');
      });
    }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(data);
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'same-origin');
  if (!url.pathname.startsWith('/api/')) return serveStatic(req, res, url);
  try {
    // CSRF guard: state-changing requests must come from our own page (JSON content type can't be sent cross-site without preflight)
    if (req.method !== 'GET' && !String(req.headers['content-type'] || '').includes('application/json')) throw new HttpError(415, 'JSON only');
    await api(req, res, url);
  } catch (e) {
    if (!(e instanceof HttpError)) console.error(e);
    send(res, e.status || 500, { error: e instanceof HttpError ? e.message : 'Server error' });
  }
});

db.prepare('DELETE FROM sessions WHERE expires_at<?').run(now());
refreshPlayers();
setInterval(() => refreshPlayers(), 6 * 3600 * 1000).unref();
server.listen(PORT, () => {
  console.log(`🏈 NFL Rankings running at http://localhost:${PORT}`);
  if (!GROUP_CODE) console.log('   (Tip: set GROUP_CODE=something so only your friends can sign up)');
});
