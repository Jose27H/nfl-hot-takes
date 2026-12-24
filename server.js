// NFL Rankings — tiny self-hosted app for arguing with your friends.
// Zero dependencies: Node 22.13+ (built-in node:sqlite).
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { computeBoard, gradeList, normalizeTiers, GRADE_DEPTH, TAKE_GAP } from './public/consensus.js';
import { TEAMS } from './public/themes.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT) || 3000;
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const GROUP_CODE = process.env.GROUP_CODE || ''; // if set, required to sign up
// Usernames that can manage accounts (comma-separated). Defaults to the app's owner.
const ADMIN_USERNAMES = new Set((process.env.ADMIN_USERNAMES ?? 'jose27h').split(',').map((u) => u.trim().toLowerCase()).filter(Boolean));
const PUBLIC_DIR = path.join(__dirname, 'public');
const POSITIONS = ['QB', 'RB', 'WR', 'TE'];
const SESSION_DAYS = 60;
// Fantasy scoring used for grading: ppr | half | std
const SCORING = ['ppr', 'half', 'std'].includes(process.env.SCORING) ? process.env.SCORING : 'ppr';
const PTS_COL = { ppr: 'pts_ppr', half: 'pts_half', std: 'pts_std' }[SCORING];
const SCORING_LABEL = { ppr: 'PPR', half: 'Half-PPR', std: 'Standard' }[SCORING];
const STAT_FIELDS = ['pass_yd', 'pass_td', 'pass_int', 'pass_att', 'pass_cmp', 'rush_att', 'rush_yd', 'rush_td', 'rec_tgt', 'rec', 'rec_yd', 'rec_td', 'fum_lost'];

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
  -- every save, so grading can use each list exactly as it stood at kickoff
  CREATE TABLE IF NOT EXISTS ranking_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    pos TEXT NOT NULL,
    list TEXT NOT NULL,
    tiers TEXT NOT NULL DEFAULT '[]',
    saved_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS ranking_log_lookup ON ranking_log(user_id, pos, saved_at);
  CREATE TABLE IF NOT EXISTS stats (
    season INTEGER NOT NULL, week INTEGER NOT NULL, player_id TEXT NOT NULL,
    pts_ppr REAL NOT NULL, pts_half REAL NOT NULL, pts_std REAL NOT NULL,
    line TEXT NOT NULL,
    PRIMARY KEY (season, week, player_id)
  );
  CREATE TABLE IF NOT EXISTS stat_weeks (
    season INTEGER NOT NULL, week INTEGER NOT NULL, fetched_at INTEGER NOT NULL, final INTEGER NOT NULL,
    PRIMARY KEY (season, week)
  );
`);
// migrations
if (!db.prepare("SELECT 1 FROM pragma_table_info('users') WHERE name='last_seen'").get()) {
  db.exec('ALTER TABLE users ADD COLUMN last_seen INTEGER'); // last time they used the site (updated at most every 10 min)
}
if (!db.prepare("SELECT 1 FROM pragma_table_info('users') WHERE name='theme'").get()) {
  db.exec('ALTER TABLE users ADD COLUMN theme TEXT'); // favorite team's colors (null = the default Bills theme)
}
if (!db.prepare("SELECT 1 FROM pragma_table_info('rankings') WHERE name='tiers'").get()) {
  db.exec("ALTER TABLE rankings ADD COLUMN tiers TEXT NOT NULL DEFAULT '[]'");
}
if (!db.prepare('SELECT 1 FROM ranking_log LIMIT 1').get()) {
  db.exec('INSERT INTO ranking_log(user_id,pos,list,tiers,saved_at) SELECT user_id,pos,list,tiers,updated_at FROM rankings ORDER BY updated_at');
}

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
  const upgrade = !getMeta('players_v2'); // v2 keeps inactive players too, so stats & old rankings resolve
  if (!force && !upgrade && count > 0 && now() - last < 24 * 3600 * 1000) return;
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
      if (!POSITIONS.includes(p.position)) continue;
      const rankable = p.team && p.active;
      upsert.run(String(p.player_id), p.full_name || `${p.first_name} ${p.last_name}`, p.position, rankable ? p.team : null, rankable ? (p.search_rank ?? null) : null);
      n++;
    }
    db.exec('COMMIT');
    setMeta('players_refreshed', now());
    if (upgrade) { setMeta('players_v2', 1); db.exec('DELETE FROM stat_weeks'); } // re-fetch stats with the fuller player list
    console.log(`Loaded ${n} players.`);
  } catch (e) {
    try { db.exec('ROLLBACK'); } catch {}
    console.error('Player refresh failed (custom players still work):', e.message);
  }
}


// ---------- schedule, kickoff locks, stats, grading ----------
// A week's lock = 16:00 UTC (11am–noon ET) on the day of that week's first game.
// Your list as it stood at the lock is what gets graded for that week.
async function scheduleFor(season) {
  const key = `schedule_${season}`;
  const cached = getMeta(key);
  if (cached) {
    const c = JSON.parse(cached);
    if (now() - c.at < 24 * 3600 * 1000) return c.firstDay;
  }
  try {
    const r = await fetch(`https://api.sleeper.app/schedule/nfl/regular/${season}`, { signal: AbortSignal.timeout(10000) });
    const games = await r.json();
    const firstDay = {};
    for (const g of games) if (!firstDay[g.week] || g.date < firstDay[g.week]) firstDay[g.week] = g.date;
    setMeta(key, JSON.stringify({ at: now(), firstDay }));
    return firstDay;
  } catch {
    return cached ? JSON.parse(cached).firstDay : {};
  }
}
// One-off lock times. 2026 week 15: the site launched mid-week (after Thursday's game), so this
// week locks before Saturday's games instead — Sat Dec 19, 11 AM ET. Every other week is normal.
const LOCK_OVERRIDES = { '2026-15': Date.UTC(2026, 11, 19, 16) };
async function lockAt(season, week) {
  if (LOCK_OVERRIDES[`${season}-${week}`]) return LOCK_OVERRIDES[`${season}-${week}`];
  const day = (await scheduleFor(season))[week];
  if (day) {
    const [y, m, d] = day.split('-').map(Number);
    return Date.UTC(y, m - 1, d, 16);
  }
  // fallback: Thursday after Labor Day + (week-1) weeks
  const sept1 = new Date(Date.UTC(season, 8, 1));
  const laborDay = 1 + ((8 - sept1.getUTCDay()) % 7);
  return Date.UTC(season, 8, laborDay + 3 + (week - 1) * 7, 16);
}
// Last regular-season week whose games are all done.
function lastCompletedWeek(s) {
  if (s.seasonType === 'regular') return Math.min(s.week - 1, 18);
  if (s.seasonType === 'post' || s.seasonType === 'off') return 18;
  return 0;
}
async function nextLock(s) {
  if (s.seasonType !== 'regular') return null;
  for (let w = s.week; w <= 18; w++) {
    const at = await lockAt(s.season, w);
    if (at > now()) return { week: w, at };
  }
  return null;
}

const statFetches = new Map();
async function ensureStats(season, week) {
  const s = await nflState();
  const final = week <= lastCompletedWeek(s) - 1 ? 1 : 0; // stat corrections settle after a week
  const row = db.prepare('SELECT fetched_at, final FROM stat_weeks WHERE season=? AND week=?').get(season, week);
  if (row && (row.final || now() - row.fetched_at < 3600 * 1000)) return;
  const key = `${season}-${week}`;
  if (statFetches.has(key)) return statFetches.get(key);
  const job = (async () => {
    try {
      const r = await fetch(`https://api.sleeper.app/v1/stats/nfl/regular/${season}/${week}`, { signal: AbortSignal.timeout(30000) });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const data = await r.json();
      const rows = Array.isArray(data) ? data : Object.entries(data).map(([player_id, stats]) => ({ player_id, stats }));
      const isOurs = db.prepare('SELECT 1 FROM players WHERE id=?');
      const ins = db.prepare('INSERT INTO stats(season,week,player_id,pts_ppr,pts_half,pts_std,line) VALUES(?,?,?,?,?,?,?)');
      db.exec('BEGIN');
      db.prepare('DELETE FROM stats WHERE season=? AND week=?').run(season, week);
      for (const { player_id, stats: st } of rows) {
        if (!st || !(st.gp > 0) || !isOurs.get(String(player_id))) continue; // only players who actually played
        const line = {};
        for (const f of STAT_FIELDS) if (st[f]) line[f] = st[f];
        ins.run(season, week, String(player_id), st.pts_ppr ?? 0, st.pts_half_ppr ?? 0, st.pts_std ?? 0, JSON.stringify(line));
      }
      db.prepare(`INSERT INTO stat_weeks(season,week,fetched_at,final) VALUES(?,?,?,?)
        ON CONFLICT(season,week) DO UPDATE SET fetched_at=excluded.fetched_at, final=excluded.final`).run(season, week, now(), final);
      db.exec('COMMIT');
    } catch (e) {
      try { db.exec('ROLLBACK'); } catch {}
      console.error(`Stats fetch failed for ${season} week ${week}:`, e.message);
    } finally { statFetches.delete(key); }
  })();
  statFetches.set(key, job);
  return job;
}
async function prefetchStats() {
  const s = await nflState();
  for (let w = 1; w <= lastCompletedWeek(s); w++) await ensureStats(s.season, w);
}

// Points + positional finish for one week. finish: 1 = top scorer at that position.
function weekPoints(season, week, pos) {
  const rows = db.prepare(`SELECT s.player_id id, s.${PTS_COL} pts FROM stats s JOIN players p ON p.id=s.player_id
    WHERE s.season=? AND s.week=? AND p.pos=? ORDER BY pts DESC`).all(season, week, pos);
  const pts = {}, finish = {};
  let rank = 0, prev = null;
  rows.forEach((r, i) => { if (r.pts !== prev) { rank = i + 1; prev = r.pts; } pts[r.id] = r.pts; finish[r.id] = rank; });
  return { pts, finish };
}
// Each person's list exactly as it stood at time t.
function listsAt(pos, t) {
  return db.prepare(`SELECT l.user_id AS userId, u.display_name AS displayName, l.list, l.tiers
    FROM ranking_log l JOIN users u ON u.id=l.user_id
    WHERE l.pos=? AND l.id = (SELECT id FROM ranking_log l2 WHERE l2.user_id=l.user_id AND l2.pos=l.pos AND l2.saved_at<=?
                              ORDER BY l2.saved_at DESC, l2.id DESC LIMIT 1)`).all(pos, t)
    .map((r) => ({ ...r, list: JSON.parse(r.list), tiers: JSON.parse(r.tiers) }))
    .filter((r) => r.list.length);
}

const gradeCache = new Map();
async function gradeWeek(season, week) {
  await ensureStats(season, week);
  const lock = await lockAt(season, week);
  const stamp = [db.prepare('SELECT MAX(id) m FROM ranking_log').get().m,
    db.prepare('SELECT fetched_at FROM stat_weeks WHERE season=? AND week=?').get(season, week)?.fetched_at, SCORING].join(':');
  const key = `${season}-${week}`;
  if (gradeCache.get(key)?.stamp === stamp) return gradeCache.get(key).value;

  const out = { week, lock, perUser: {}, group: {}, takes: [], lists: {}, consensus: {}, points: {} };
  for (const pos of POSITIONS) {
    const entries = listsAt(pos, lock);
    const { pts, finish } = weekPoints(season, week, pos);
    out.lists[pos] = entries;
    out.points[pos] = { pts, finish };
    if (!entries.length || !Object.keys(pts).length) continue;
    const board = computeBoard(entries);
    out.consensus[pos] = board.rows.map((r) => r.id);
    out.group[pos] = gradeList(out.consensus[pos], pts, GRADE_DEPTH[pos]);
    for (const e of entries) {
      (out.perUser[e.userId] ||= {})[pos] = gradeList(e.list, pts, GRADE_DEPTH[pos]);
      if (entries.length < 2) continue;
      e.list.forEach((id, i) => {
        const mine = i + 1, grp = board.byId[id]?.rank, fin = finish[id];
        if (!fin || !grp || Math.abs(mine - grp) < TAKE_GAP || Math.min(mine, grp) > GRADE_DEPTH[pos]) return;
        const margin = Math.abs(grp - fin) - Math.abs(mine - fin);
        if (margin === 0) return;
        out.takes.push({ userId: e.userId, pos, id, mine, group: grp, finish: fin, pts: pts[id], right: margin > 0, margin,
          heat: Math.abs(margin) / Math.sqrt(Math.min(mine, grp, fin)), week });
      });
    }
  }
  gradeCache.set(key, { stamp, value: out });
  return out;
}
const sumGrades = (gs) => gs.reduce((a, g) => ({ correct: a.correct + (g?.correct || 0), pairs: a.pairs + (g?.pairs || 0) }), { correct: 0, pairs: 0 });
const pct = (g) => (g && g.pairs ? g.correct / g.pairs : null);
async function gradedWeeks() {
  const s = await nflState();
  const weeks = [];
  for (let w = 1; w <= lastCompletedWeek(s); w++) {
    const g = await gradeWeek(s.season, w);
    if (Object.keys(g.perUser).length) weeks.push(g);
  }
  return { season: s.season, weeks };
}
function allUsers() {
  // Usernames are half of a login, so other people's never leave the server: the app identifies people by id.
  return db.prepare('SELECT id, display_name AS displayName FROM users ORDER BY id').all();
}

// ---------- "has he played this season?" ----------
// Only players with at least one game this season can be picked. The rule switches on once week 1
// is in the books (so nobody's pool is empty before the season starts). Custom players are exempt.
async function playedFilter() {
  const s = await nflState();
  if (lastCompletedWeek(s) < 1) return null;
  const rows = db.prepare('SELECT DISTINCT player_id FROM stats WHERE season=?').all(s.season);
  if (!rows.length) return null; // stats not loaded yet: don't empty everyone's pool
  return { season: s.season, played: new Set(rows.map((r) => r.player_id)) };
}
const isCustom = (id) => !!db.prepare('SELECT custom FROM players WHERE id=?').get(id)?.custom;

// Remove no-shows from everyone's *current* lists (past weeks keep what people actually had).
async function scrubUnplayed() {
  const f = await playedFilter();
  if (!f) return;
  const period = periodOf(await nflState());
  const latest = db.prepare(`SELECT r.user_id, r.pos, r.list, r.tiers FROM rankings r
    WHERE r.period = (SELECT MAX(period) FROM rankings r2 WHERE r2.user_id=r.user_id AND r2.pos=r.pos AND r2.period<=?)`).all(period);
  for (const r of latest) {
    const list = JSON.parse(r.list);
    let tiers = JSON.parse(r.tiers);
    const keep = [];
    list.forEach((id) => {
      if (f.played.has(id) || isCustom(id)) keep.push(id);
      else tiers = tiers.map((t) => (t > keep.length ? t - 1 : t)); // shift tier lines up past the removed player
    });
    if (keep.length === list.length) continue;
    tiers = normalizeTiers(tiers, keep.length);
    const t = now();
    db.prepare(`INSERT INTO rankings(user_id,period,pos,list,tiers,updated_at) VALUES(?,?,?,?,?,?)
      ON CONFLICT(user_id,period,pos) DO UPDATE SET list=excluded.list, tiers=excluded.tiers, updated_at=excluded.updated_at`)
      .run(r.user_id, period, r.pos, JSON.stringify(keep), JSON.stringify(tiers), t);
    db.prepare('INSERT INTO ranking_log(user_id,pos,list,tiers,saved_at) VALUES(?,?,?,?,?)').run(r.user_id, r.pos, JSON.stringify(keep), JSON.stringify(tiers), t);
    console.log(`Removed ${list.length - keep.length} player(s) who haven't played from user ${r.user_id}'s ${r.pos} list.`);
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
  const u = db.prepare(`SELECT u.id, u.username, u.display_name AS displayName, u.theme, u.last_seen AS lastSeen FROM sessions s JOIN users u ON u.id=s.user_id
    WHERE s.token=? AND s.expires_at>?`).get(token, now());
  if (!u) return null;
  const t = now();
  if (!u.lastSeen || t - u.lastSeen > 10 * 60 * 1000) db.prepare('UPDATE users SET last_seen=? WHERE id=?').run(t, u.id);
  const { lastSeen, ...user } = u;
  return { ...user, isAdmin: ADMIN_USERNAMES.has(u.username.toLowerCase()) };
}
function requireAdmin(req) {
  const u = requireUser(req);
  if (!u.isAdmin) throw new HttpError(403, 'Admins only');
  return u;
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
    SELECT r.user_id AS userId, u.display_name AS displayName, r.list, r.tiers, r.period, r.updated_at AS updatedAt
    FROM rankings r JOIN users u ON u.id=r.user_id
    WHERE r.pos=? AND r.period = (SELECT MAX(period) FROM rankings r2 WHERE r2.user_id=r.user_id AND r2.pos=r.pos AND r2.period<=?)
  `).all(pos, period).map((r) => ({ ...r, list: JSON.parse(r.list), tiers: JSON.parse(r.tiers) }));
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
    case 'GET /api/admin/users': {
      requireAdmin(req);
      const users = db.prepare(`SELECT u.id, u.username, u.display_name AS displayName, u.created_at AS createdAt, u.last_seen AS lastSeen,
          (SELECT MAX(saved_at) FROM ranking_log l WHERE l.user_id=u.id) AS lastSave,
          (SELECT COUNT(*) FROM ranking_log l WHERE l.user_id=u.id) AS saves
        FROM users u`).all()
        .map((u) => ({ ...u, isAdmin: ADMIN_USERNAMES.has(u.username.toLowerCase()), lastActive: Math.max(u.createdAt, u.lastSeen || 0, u.lastSave || 0) }))
        .sort((a, b) => a.lastActive - b.lastActive);
      return send(res, 200, { users });
    }
    case 'POST /api/admin/delete-user': {
      const me = requireAdmin(req);
      const b = await readJson(req);
      const u = db.prepare('SELECT id, username FROM users WHERE id=?').get(Number(b.id));
      if (!u) throw new HttpError(404, 'No such account');
      if (u.id === me.id) throw new HttpError(400, "You can't remove your own account here");
      if (ADMIN_USERNAMES.has(u.username.toLowerCase())) throw new HttpError(400, "Admins can't be removed");
      db.prepare('DELETE FROM users WHERE id=?').run(u.id); // sessions, rankings and their save log go with it
      gradeCache.clear();
      return send(res, 200, { ok: true });
    }
    case 'GET /api/me': {
      const s = await nflState();
      const user = currentUser(req);
      return send(res, 200, {
        user, state: { ...s, period: periodOf(s), nextLock: await nextLock(s), scoring: SCORING_LABEL },
        needsCode: !!GROUP_CODE, positions: POSITIONS, users: user ? allUsers() : [],
      });
    }
    case 'POST /api/signup': {
      const b = await readJson(req);
      if (throttled(ip)) throw new HttpError(429, 'Too many attempts, try again later');
      const username = str(b.username, 24).toLowerCase();
      const displayName = str(b.displayName, 30);
      const password = typeof b.password === 'string' ? b.password : '';
      if (!/^[a-z0-9_.-]{2,24}$/.test(username)) throw new HttpError(400, 'Username: 2–24 letters, numbers, _ . -');
      if (!displayName) throw new HttpError(400, 'Pick a display name. That\'s what everyone sees, so your username stays private');
      if (displayName.toLowerCase() === username) throw new HttpError(400, 'Your display name can\'t be your username. Everyone sees it, and your username is half your login');
      if (password.length < 6) throw new HttpError(400, 'Password must be at least 6 characters');
      if (GROUP_CODE && str(b.code, 100) !== GROUP_CODE) { recordFailure(ip); throw new HttpError(403, 'Wrong group code'); }
      if (db.prepare('SELECT 1 FROM users WHERE username=?').get(username)) throw new HttpError(409, 'Username taken');
      const theme = TEAMS[str(b.theme, 4)] ? str(b.theme, 4) : null;
      const { lastInsertRowid } = db.prepare('INSERT INTO users(username,display_name,pass_hash,created_at,theme) VALUES(?,?,?,?,?)')
        .run(username, displayName, hashPassword(password), now(), theme);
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
      if (displayName && displayName.toLowerCase() === me.username.toLowerCase()) throw new HttpError(400, 'Your display name can\'t be your username. Everyone sees it, and your username is half your login');
      if (typeof b.theme === 'string') {
        if (b.theme && !TEAMS[b.theme]) throw new HttpError(400, 'Unknown team');
        db.prepare('UPDATE users SET theme=? WHERE id=?').run(b.theme || null, me.id);
      }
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
      const f = await playedFilter();
      const players = db.prepare(`SELECT id,name,pos,team,custom FROM players WHERE pos=? AND (team IS NOT NULL OR custom=1)
        ORDER BY custom DESC, pop IS NULL, pop, name`).all(pos)
        .filter((p) => !f || p.custom || f.played.has(p.id));
      return send(res, 200, { players, playedOnly: !!f });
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
        const r = db.prepare('SELECT list, tiers, period, updated_at FROM rankings WHERE user_id=? AND pos=? AND period<=? ORDER BY period DESC LIMIT 1')
          .get(me.id, pos, periodOf(s));
        out[pos] = r ? { list: JSON.parse(r.list), tiers: JSON.parse(r.tiers), period: r.period, updatedAt: r.updated_at } : { list: [], tiers: [], period: null };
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
      const f = await playedFilter();
      const noShow = f ? list.filter((id) => !f.played.has(id) && !isCustom(id)) : [];
      if (noShow.length) {
        const names = noShow.map((id) => db.prepare('SELECT name FROM players WHERE id=?').get(id).name);
        throw new HttpError(400, `${names.join(', ')} ${names.length > 1 ? "haven't" : "hasn't"} played this season. Remove ${names.length > 1 ? 'them' : 'him'} to save.`);
      }
      // tier breaks: indices where a new tier starts (1..len-1)
      const tiers = normalizeTiers(Array.isArray(b.tiers) ? b.tiers.slice(0, 30) : [], list.length);
      const period = periodOf(await nflState());
      const t = now();
      db.prepare(`INSERT INTO rankings(user_id,period,pos,list,tiers,updated_at) VALUES(?,?,?,?,?,?)
        ON CONFLICT(user_id,period,pos) DO UPDATE SET list=excluded.list, tiers=excluded.tiers, updated_at=excluded.updated_at`)
        .run(me.id, period, pos, JSON.stringify(list), JSON.stringify(tiers), t);
      db.prepare('INSERT INTO ranking_log(user_id,pos,list,tiers,saved_at) VALUES(?,?,?,?,?)').run(me.id, pos, JSON.stringify(list), JSON.stringify(tiers), t);
      return send(res, 200, { ok: true, period });
    }
    case 'GET /api/standings': {
      requireUser(req);
      const { season, weeks } = await gradedWeeks();
      const users = {};
      const group = { total: { correct: 0, pairs: 0 }, perPos: {}, weekly: [] };
      const takes = [];
      for (const g of weeks) {
        for (const [uid, byPos] of Object.entries(g.perUser)) {
          const u = (users[uid] ||= { userId: Number(uid), total: { correct: 0, pairs: 0 }, perPos: {}, weekly: [], record: { w: 0, l: 0 } });
          const wk = sumGrades(Object.values(byPos));
          u.total = sumGrades([u.total, wk]);
          for (const [pos, gr] of Object.entries(byPos)) u.perPos[pos] = sumGrades([u.perPos[pos], gr]);
          if (wk.pairs) u.weekly.push({ week: g.week, acc: pct(wk) });
        }
        const gw = sumGrades(Object.values(g.group));
        group.total = sumGrades([group.total, gw]);
        for (const [pos, gr] of Object.entries(g.group)) group.perPos[pos] = sumGrades([group.perPos[pos], gr]);
        if (gw.pairs) group.weekly.push({ week: g.week, acc: pct(gw) });
        for (const t of g.takes) { const u = users[t.userId]; if (u) u.record[t.right ? 'w' : 'l']++; takes.push(t); }
      }
      for (const u of Object.values(users)) {
        const mine = takes.filter((t) => t.userId === u.userId);
        u.best = mine.filter((t) => t.right).sort((a, b) => b.heat - a.heat).slice(0, 3);
        u.worst = mine.filter((t) => !t.right).sort((a, b) => b.heat - a.heat).slice(0, 3);
        u.bestWeek = u.weekly.reduce((b, w) => (!b || w.acc > b.acc ? w : b), null);
      }
      const ids = new Set(takes.map((t) => t.id));
      return send(res, 200, { season, scoring: SCORING_LABEL, depth: GRADE_DEPTH, weeks: weeks.map((g) => g.week),
        users: Object.values(users), group, players: playersById(ids) });
    }
    case 'GET /api/recap': {
      requireUser(req);
      const s = await nflState();
      const last = lastCompletedWeek(s);
      const week = Number(url.searchParams.get('week')) || last;
      if (week < 1 || week > last) throw new HttpError(400, 'That week isn\'t finished yet');
      const g = await gradeWeek(s.season, week);
      const prevLock = week > 1 ? await lockAt(s.season, week - 1) : null;
      const ids = new Set(g.takes.map((t) => t.id));
      const top = {}, movers = {}, flip = {};
      for (const pos of POSITIONS) {
        const { pts, finish } = g.points[pos];
        const cons = g.consensus[pos] || [];
        top[pos] = Object.keys(pts).sort((a, b) => finish[a] - finish[b]).slice(0, 5).map((id) => {
          ids.add(id);
          const ranks = {};
          for (const e of g.lists[pos]) { const i = e.list.indexOf(id); if (i >= 0) ranks[e.userId] = i + 1; }
          return { id, pts: pts[id], finish: finish[id], groupRank: cons.indexOf(id) + 1 || null, ranks };
        });
        if (prevLock == null) continue;
        const before = listsAt(pos, prevLock);
        const prevCons = computeBoard(before).rows.map((r) => r.id);
        movers[pos] = cons.map((id, i) => ({ id, to: i + 1, from: prevCons.indexOf(id) + 1 }))
          .filter((m) => m.from && m.from !== m.to);
        movers[pos].forEach((m) => ids.add(m.id));
        for (const e of g.lists[pos]) {
          const old = before.find((b) => b.userId === e.userId);
          if (!old) continue;
          const f = (flip[e.userId] ||= { userId: e.userId, moved: 0, added: 0, dropped: 0 });
          e.list.forEach((id, i) => { const j = old.list.indexOf(id); if (j < 0) f.added++; else f.moved += Math.abs(i - j); });
          f.dropped += old.list.filter((id) => !e.list.includes(id)).length;
        }
      }
      const rankers = Object.entries(g.perUser).map(([uid, byPos]) => ({ userId: Number(uid), total: sumGrades(Object.values(byPos)), perPos: byPos }));
      const weeks = (await gradedWeeks()).weeks.map((w) => w.week);
      return send(res, 200, { season: s.season, week, weeks, scoring: SCORING_LABEL, lock: g.lock,
        rankers, group: sumGrades(Object.values(g.group)), takes: g.takes, top, movers, flip: Object.values(flip), players: playersById(ids) });
    }
    case 'GET /api/player': {
      requireUser(req);
      const id = url.searchParams.get('id') || '';
      const player = db.prepare('SELECT id,name,pos,team,custom FROM players WHERE id=?').get(id);
      if (!player) throw new HttpError(404, 'No such player');
      const s = await nflState();
      const season = s.season;
      const last = lastCompletedWeek(s);
      for (let w = 1; w <= last; w++) await ensureStats(season, w);
      const weeks = [];
      for (let w = 1; w <= last; w++) {
        const { pts, finish } = weekPoints(season, w, player.pos);
        const row = db.prepare('SELECT line FROM stats WHERE season=? AND week=? AND player_id=?').get(season, w, id);
        weeks.push(row ? { week: w, played: true, pts: pts[id], finish: finish[id], line: JSON.parse(row.line) } : { week: w, played: false });
      }
      const totals = db.prepare(`SELECT s.player_id id, SUM(s.${PTS_COL}) total FROM stats s JOIN players p ON p.id=s.player_id
        WHERE s.season=? AND s.week<=? AND p.pos=? GROUP BY s.player_id ORDER BY total DESC`).all(season, last, player.pos);
      const seasonRank = totals.findIndex((t) => t.id === id) + 1 || null;
      const line = {};
      for (const w of weeks) if (w.line) for (const [k, v] of Object.entries(w.line)) line[k] = (line[k] || 0) + v;
      const played = weeks.filter((w) => w.played);
      const total = played.reduce((a, w) => a + w.pts, 0);
      // ranking history: group consensus + each person, per saved week this season
      // every week from the first save this season to now (weeks nobody saved still show carried-over lists)
      const first = db.prepare('SELECT MIN(period) p FROM rankings WHERE pos=? AND period>=? AND period<?').get(player.pos, season * 100, (season + 1) * 100).p;
      const periods = [];
      if (first) for (let p = first; p <= Math.max(first, periodOf(s)); p++) periods.push(p);
      const history = periods.map((period) => {
        const entries = effectiveRankings(player.pos, period);
        const board = computeBoard(entries);
        const ranks = {};
        for (const e of entries) { const i = e.list.indexOf(id); if (i >= 0) ranks[e.userId] = i + 1; }
        return { period, group: board.byId[id]?.rank ?? null, ranks };
      });
      return send(res, 200, { player, season, scoring: SCORING_LABEL, weeks,
        summary: { total, games: played.length, ppg: played.length ? total / played.length : 0, seasonRank, line }, history });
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
refreshPlayers().then(prefetchStats).then(scrubUnplayed);
setInterval(() => refreshPlayers(), 6 * 3600 * 1000).unref();
setInterval(() => prefetchStats().then(scrubUnplayed), 3600 * 1000).unref();
server.listen(PORT, () => {
  console.log(`🏈 NFL Rankings running at http://localhost:${PORT}`);
  if (!GROUP_CODE) console.log('   (Tip: set GROUP_CODE=something so only your friends can sign up)');
});
