# 🏈 Hot Takes HQ

Rank NFL fantasy players (QB / RB / WR / TE) with your friends, every week, and see exactly who has the worst takes.

- **Accounts**: everyone signs up with a username + password.
- **My Rankings**: drag players into order per position. Save any time; saves count for the current NFL week, so you can re-rank every week (or not — your last list carries over).
- **The Board**: group consensus per position, with every friend's rank side-by-side (green = higher than the group, red = lower), a 🔥 "beef meter" for the most disputed players, week-over-week movement arrows, a week picker for history, the hottest takes, who agrees with who, and the most contrarian friend.
- **Tiers**: tap ✂ on a player to start a new tier there; the board shows group tiers averaged from everyone's.
- **Who Knows Ball** standings: every week, each person's lists are graded against real fantasy points — season accuracy, per position, vs the group consensus, with a week-by-week chart.
- **Hits & misses**: every hot take (a rank 3+ spots off the group's) gets graded once the games are played — ✅ if you were closer to where the player actually finished, ❌ if the group was.
- **Weekly recap**: ranker of the week, worst ranker, best/worst call, flip-flopper, biggest risers/fallers, and the week's top finishers vs where the group had them.
- **Player pages**: season stats, fantasy points by week, game log, and a chart of how everyone has ranked him over time.
- **Copy buttons** produce plain-text lists for the group chat.

Players, stats, the schedule and the current week come from Sleeper's free public API (players refreshed daily, stats hourly). If a player is missing you can add them by hand.

**Grading is cheat-proof**: every save is logged, and each week is graded using your list exactly as it stood at that week's first kickoff. Edits after kickoff count toward the next week.

## Run it

Needs Node 22.13+ (no `npm install`; it uses Node's built-in SQLite).

```bash
GROUP_CODE=pickacode npm start      # → http://localhost:3000
```

Optional settings (environment variables): `SCORING` = `ppr` (default), `half` or `std` for grading.
`ADMIN_USERNAMES` = comma-separated usernames that can remove accounts (default `jose27h`). Admins get a "🛠️ Admin: manage accounts" button on their account page, listing everyone least-active first.

`GROUP_CODE` is optional but recommended: anyone signing up must enter it, so randos with the link can't join. Data lives in `./data/nfl.db` (set `DATA_DIR` to move it). **Back this file up — it's everything.**

## Put it online for your friends

It's one small server plus one SQLite file, so the host needs a **persistent disk**.

**Home server (Portainer + Pangolin)**:
1. Portainer → Stacks → Add stack → **Repository**. Point it at this repo, compose path `docker-compose.yml`.
2. Under Environment variables add `GROUP_CODE=pickacode` (and `HOST_PORT=xxxx` if 3000 is taken).
3. Deploy. Portainer builds the image; data lives in the `nfl-data` volume.
4. Pangolin → add an HTTP resource, e.g. `nfl.yourdomain.com` → target `http://<server-ip>:3000` (or `http://nfl-rankings:3000` if Newt shares a Docker network with it). **Turn off Pangolin's auth for this resource** so friends can reach it without Pangolin accounts. The app has its own logins.
5. To update after pushing changes: open the stack → **Pull and redeploy** (enable "Re-pull image and redeploy" / rebuild), or turn on GitOps auto-updates.

Back up the volume now and then: `docker run --rm -v nfl_ranking_nfl-data:/d -v $PWD:/b alpine cp /d/nfl.db /b/nfl-backup.db` (the volume name is prefixed with your stack name, so check `docker volume ls`).

**Railway** (easiest): new project → deploy from your GitHub repo (it picks up the Dockerfile) → add a Volume mounted at `/data` → set the `GROUP_CODE` variable → generate a domain.

**Fly.io**:
```bash
fly launch --no-deploy
fly volumes create data --size 1
# in fly.toml add:  [mounts] source="data" destination="/data"
fly secrets set GROUP_CODE=pickacode
fly deploy
```

**Quick and free, from your own laptop** (only up while your laptop is on):
```bash
GROUP_CODE=pickacode npm start
cloudflared tunnel --url http://localhost:3000   # brew install cloudflared; prints a public https URL
```

Avoid hosts without persistent disks (e.g. Render's free tier): the database would be wiped on every restart.

## How the math works

- **Consensus** = average rank across everyone who ranked that position. If you left a player off your list, he counts as (your list length + 1) for you.
- **Hot takes** = biggest gaps between your rank and the consensus rank, weighted toward the top of the list (#2 vs #8 is spicier than #30 vs #36).
- **Agreement** = average number of spots two people are apart on the players in either of their top 12.
- **Accuracy** = for every pair of players in your graded list (top 12 QB/TE, top 24 RB/WR, only players who played), did the one you ranked higher actually score more? Accuracy is the share you got right.
- **Hot take verdict** = right if |your rank − actual finish| < |group rank − actual finish|.
