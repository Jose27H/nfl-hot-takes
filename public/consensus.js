// Shared ranking math, used by both the server and the browser.

// How many of each list get graded (fantasy-relevant depth per position).
export const GRADE_DEPTH = { QB: 12, RB: 24, WR: 24, TE: 12 };
// A "take" is a rank at least this many spots away from the group's.
export const TAKE_GAP = 3;

// entries: [{ userId, list: [playerId...] }]
// Consensus = average rank among the people who ranked the player. Leaving a player off your list
// doesn't drag him down. Ties go to the player more people ranked.
// A player needs MIN_RANKERS people to rank him before he makes the board (fewer if fewer people have lists).
export const MIN_RANKERS = 2;
export function computeBoard(entries) {
  const lists = entries.filter((e) => e.list.length);
  const all = new Set(lists.flatMap((e) => e.list));
  const need = Math.min(MIN_RANKERS, lists.length);
  const rows = [...all].map((id) => {
    let sum = 0, count = 0; const ranks = {};
    for (const e of lists) {
      const i = e.list.indexOf(id);
      if (i >= 0) { ranks[e.userId] = i + 1; sum += i + 1; count++; }
    }
    const actual = Object.values(ranks);
    return { id, avg: sum / count, count, ranks, spread: actual.length > 1 ? Math.max(...actual) - Math.min(...actual) : 0 };
  }).filter((r) => r.count >= need);
  rows.sort((a, b) => a.avg - b.avg || b.count - a.count || (a.id < b.id ? -1 : 1));
  rows.forEach((r, i) => (r.rank = i + 1));
  return { rows, lists, byId: Object.fromEntries(rows.map((r) => [r.id, r])) };
}

// Pairwise accuracy: for every pair in the (played) top-N of a list, did the higher-ranked player score more?
// pts: { playerId: points } for players who played that week.
export function gradeList(list, pts, depth) {
  const played = list.filter((id) => id in pts).slice(0, depth);
  let correct = 0, pairs = 0;
  for (let i = 0; i < played.length; i++) {
    for (let j = i + 1; j < played.length; j++) {
      const a = pts[played[i]], b = pts[played[j]];
      correct += a > b ? 1 : a === b ? 0.5 : 0;
      pairs++;
    }
  }
  return { correct, pairs };
}

// Tier 1 is "Elite": always exactly the top this-many players.
export const ELITE_SIZE = 3;
export const tierLabel = (n) => (n === 1 ? 'Elite' : `Tier ${n}`);

// Valid, sorted tier breaks for a list of `len` players. Elite is always exactly the top 3:
// breaks inside it are dropped and the line after #3 is always there.
export function normalizeTiers(tiers, len) {
  const set = new Set((tiers || []).map(Number).filter((t) => Number.isInteger(t) && t > ELITE_SIZE && t < len));
  if (len > ELITE_SIZE) set.add(ELITE_SIZE);
  return [...set].sort((a, b) => a - b);
}

// Tier number (1-based) of each index in a list, given tier-break indices.
export function tierOf(index, breaks) {
  let t = 1;
  for (const b of breaks) if (b <= index) t++;
  return t;
}

// Group tiers: average the tier each person put a player in, among the people who ranked him.
// Returns the indices in `rows` where a new group tier starts (Elite capped at ELITE_SIZE).
export function groupTierBreaks(rows, entries) {
  const users = entries.filter((e) => e.list.length).map((e) => ({ ...e, tiers: normalizeTiers(e.tiers, e.list.length) }));
  if (!users.length) return normalizeTiers([], rows.length);
  const breaks = [];
  let maxTier = 1;
  rows.forEach((r, i) => {
    let sum = 0, count = 0;
    for (const e of users) {
      const idx = e.list.indexOf(r.id);
      if (idx >= 0) { sum += tierOf(idx, e.tiers); count++; }
    }
    const t = count ? Math.round(sum / count) : maxTier;
    if (i > 0 && t > maxTier) breaks.push(i);
    if (t > maxTier) maxTier = t;
  });
  return normalizeTiers(breaks, rows.length);
}
