# CodeDrop

Verified tipster and copy-betting app for Nigerian bettors. Tipsters lock picks before kickoff and can't change them afterwards. Booking codes are pulled in from public Telegram channels, and users copy slips straight into their own bookie.

> "CodeDrop" is a working name. Check CAC, the app stores and trademarks before launch.

## What's here

```
server/               Node.js + TypeScript + Express + Supabase (Postgres)
packages/shared/      Zod contracts used by server + app
app/                  Expo + expo-router (Android first)
supabase/migrations/  Database schema, access rules and functions
```

## Run it

```bash
cd server
cp .env.example .env          # fill in SUPABASE_SECRET_KEY etc.
npm install
npm test                      # starts a throwaway Postgres; needs initdb/pg_ctl on PATH, or set TEST_DATABASE_URL
npm run typecheck
npm run dev                   # API on :4000
```

### Telegram listener

1. Use a **dedicated** Telegram account (separate SIM), not a personal one.
2. Get `TELEGRAM_API_ID` / `TELEGRAM_API_HASH` from <https://my.telegram.org> → API development tools.
3. `npm run telegram:login` logs in and saves the session to `.env`. To add a second reader account: `npm run telegram:login -- --extra`. Channels are shared out between readers, and one covers for another that is offline or rate-limited.
4. Add channels: `POST /admin/channels {"usernames": ["@channel1", ...]}` (admin user).
5. `npm run telegram:join` a few times a day. It joins at most 10 per run, slowly, to avoid Telegram limits.
6. `npm run telegram:listen` runs forever under pm2 or Docker on the server. It only saves codes, to `found_codes`.
7. `npm run worker` decodes them. Run exactly one worker.

Saved codes are retried for 24 hours if a bookie or Manage Bet Codes is down. After downtime the listener reads back up to 24 hours of missed posts and edits. A code edited out of a post is dropped if its games hadn't started; after kickoff it stays on the channel's record. To see where codes end up: `select bookie, status, count(*) from found_codes group by 1, 2;`

Only public channels are read. A channel's proven owner (or an admin) can remove it with `POST /channels/:username/opt-out`, which erases what we hold and refuses anything new.

## API

Betting routes also need the 18+ confirmation, no active break and time left today; otherwise 403 with a `code`.

Auth: `AUTH_MODE=dev` → send `x-user-id: <user UUID>`. `AUTH_MODE=supabase` → `Authorization: Bearer <Supabase access token>` (creates the user on first request). Setup steps: `supabase/README.md`.

| Method | Path | What |
|---|---|---|
| GET | `/health` | Status + bookies we can decode |
| POST | `/dev/login` | Dev-only: `{email}` → upsert user (not in production) |
| GET | `/me` | Current user profile |
| POST | `/me/onboarding` | `{over18Confirmed: true, favouriteClubs, mainBookie, unitNaira}` |
| PATCH | `/me` | `{handle?, displayName?}` — handle is unique `[a-z0-9_]{3,20}` |
| DELETE | `/me` | Delete the account: erases personal data and login, keeps locked picks without a name |
| GET | `/account/delete` | Public web page to delete an account without the app |
| POST | `/convert` | `{code, from, to}` — reads the slip so its legs can be added on the target by hand; no bookie can create a code yet (auth required) |
| GET | `/me/play` | Break, time and stake limits, and whether betting screens are blocked |
| POST | `/me/activity` | App check-in, once a minute while open; counts today's time |
| POST | `/me/play-limits` | `{weeklyStakeNaira?, dailyMinutes?}` — tightening is instant, loosening takes 24h |
| POST | `/me/break` | `{days: 1\|7\|30}` — can be extended, never shortened |
| POST | `/spotted/:id/copy` | Record a copy of a spotted code and return it |
| POST | `/me/bets` | Track a bet by code `{code, bookie, stakeNaira, source}` |
| GET | `/me/bets?status=open\|settled` | User bet list |
| GET | `/me/bets/summary?month=YYYY-MM` | P/L split + insight line |
| POST | `/admin/legs/settle` | Manual leg result (admin) |
| GET | `/picks/preview/:bookie/:code` | Legs inside a booking code |
| POST | `/picks` | Lock a pick `{code, bookie, stakeUnits, note, visibility}` or `{legs, …}` |
| GET | `/picks/:id` | A pick. VIP content and salt stay hidden until settled |
| POST | `/picks/:id/copy` | Record a copy (closed once games start) |
| GET | `/feed?tab=following\|trending\|spotted` | Feed tabs |
| POST/DELETE | `/follows/:tipsterId` | Follow / unfollow |
| GET | `/leaderboard?days=90` | Ranked, ID-verified tipsters |
| GET | `/tipsters/:id` | Profile, score, followers |
| POST | `/admin/channels` | Track Telegram channels (admin) |
| GET | `/channels/:username/record` | A channel's private record, for the claim flow (admin) |

## Must be done before real users

- [x] **Auth:** Supabase email codes, plus optional Google/Apple (`AUTH_MODE=supabase`). Needs the dashboard setup in `supabase/README.md`.
- [ ] **SportyBet lookup:** CloudFront 403 from this host — need a browser-captured fixture.
- [x] **More bookies:** stubs + `ENABLED_BOOKIES` + `POST /convert` + team matching (need real fixtures).
- [x] **Results feed:** API-Football mapper + admin settle + worker (needs key). CLV stays blank until `ODDS_SNAPSHOTS_ENABLED=true`, which uses paid lookups.
- [ ] **On-chain anchoring:** Merkle roots and proofs work, but only in our own database. The Base write isn't built; `ANCHORING_ENABLED` just batches roots.
- [x] **ID verification:** Dojah/Smile interface (stub until keys); never stores raw BVN/NIN.
- [x] **Subscriptions + escrow + wallet:** double-entry ledger; `SUBSCRIPTIONS_ENABLED=false` by default.
- [x] **Rooms:** Supabase Realtime + REST, slow mode, reports, word filter, moderation queue.
- [ ] Legal review of subscriptions before enabling in production.
- [ ] Paystack / API-Football / ID-provider credentials (see `server/TODO_HARRISON.md`).

## Processes

```bash
npm run dev       # API
npm run worker    # decoding, settlement, escrow; closing odds and Merkle batching if enabled
npm run telegram:listen
```

## Mobile app

```bash
cd app
cp .env.example .env
npm install
npx expo start
```

Tabs: Feed · Rooms · Leaders · Convert · Me. With `EXPO_PUBLIC_AUTH_MODE=dev` any email signs in through `POST /dev/login` (development builds only; release builds always use `supabase`); with `supabase` the app emails a one-time code. Keep it in step with the server's `AUTH_MODE`.

```bash
cd app && eas build --profile preview
```

`PLAY_STORE_NOTES.md` · `DEPLOY.md` · CI in `.github/workflows/ci.yml`.

## Docker

```bash
docker compose up --build
```

Dokploy services: `api` (`GET /health`), `worker`, `listener`. The database is hosted by Supabase.

## Feed quality (`server/src/core/quality.ts`)

The feed ranks and labels slips; it never hides them for being low quality, so it isn't empty in the early days.

- **Source tiers:** a channel's or tipster's settled record decides `new` / `tracking` / `proven`. Proven needs 15+ results and a better-than-prior hit rate, or any profit. Everyone starts at a neutral prior, so a new source ranks above one with a bad record.
- **Chance:** every card shows the implied win chance (1 ÷ total odds).
- **Ranking:** source quality first, then chance, then freshness. Slips posted by several channels use the best channel's record.
- **Consistent tab:** 1–4 legs, each leg 1.15–2.10, total under 6. If fewer than 10 qualify, the rules relax and the app shows a note.
- **Winners strip:** `GET /feed/winners`, the last 36 hours of wins, widening to 7 days when quiet.

All thresholds are in `QUALITY`; tighten them once there's enough settled data.
