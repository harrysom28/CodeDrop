# Blocked on Harrison

Items that need a credential, a human decision, or a captured response before they can go live. Do not invent endpoints or keys to unblock these.

## Supabase (DB + Auth + Realtime)
- [x] Project created: `codedrop` (`dlorvogeabmpqaevcngp`, `eu-west-2`, `https://dlorvogeabmpqaevcngp.supabase.co`).
- [x] Initial schema, RLS, atomic RPCs, and Realtime publication applied (the two 20261221 migrations).
- [x] Copy the **Secret key** (`sb_secret_...`) from Supabase Dashboard → Settings → API Keys into `server/.env` as `SUPABASE_SECRET_KEY` (never commit it).
- [x] Apply, in this order, `supabase/migrations/20261222120000_email_auth_and_atomic_ops.sql` and `20261222130000_account_deletion_totals_subscribe.sql` (SQL Editor or `supabase db push`). The server needs both.
- [x] Applied `supabase/migrations/20261222140000_code_queue.sql` (saved-codes queue).
- [ ] Apply, in this order: `20261222150000_channel_claims_opt_out.sql`, `20261222160000_play_limits.sql`, `20261222170000_edits_and_credit.sql`. The server needs all three.
- [ ] Apply `supabase/migrations/20261228120000_more_bets_and_naira.sql` before running this version of the server. It is needed even with naira off.
- [ ] Email sign-in: set the two email templates and custom SMTP, as described in `supabase/README.md`, then flip `AUTH_MODE=supabase` and `EXPO_PUBLIC_AUTH_MODE=supabase`.
- [ ] Optional: enable Google (and Apple, for iOS) in Supabase Auth, then set `EXPO_PUBLIC_AUTH_PROVIDERS`.
- [x] Old Mongo database: the 7 channels were copied over; it held no users or picks.

## Bookie resolvers
- [ ] **Manage Bet Codes (`MBC_API_KEY`):** set key and run `npm run bookie:probe -- <bookie> <CODE>` once per bookie to verify live kickoff times & market wording.
- [ ] **SportyBet direct:** probe got HTTP 403 CloudFront — keep MBC as fallback or capture a browser response into `server/fixtures/sportybet-<CODE>.json`.
- [ ] Convert: no bookie can mint a target booking code yet — need partner create-code APIs.

## Results
- [ ] API-Football / api-sports.io key (`API_FOOTBALL_KEY`).

## Payments / subscriptions
- [ ] Paystack secret + webhook secret (`rawBody` HMAC verification is now wired).
- [ ] Paystack transfers and account-name checks for withdrawals are built, but have only run against a stand-in. Try them with Paystack test keys: turn on `transfer.*` webhooks and turn off the transfer OTP.
- [ ] Naira betting (`MONEY_PLAY_ENABLED`, off by default). Before turning it on: betting licence, Paystack keys, a working ID check (below), and enough money in the Paystack balance to pay winners. Each withdrawal needs an admin to approve it (`/admin/withdrawals`).
- [ ] **Legal review of tipster subscriptions** before `SUBSCRIPTIONS_ENABLED=true`.

## ID verification
- [ ] Choose Dojah vs Smile ID and implement the real HTTP call. Adapter now fails closed (`501`) unless `ID_VERIFIER_ALLOW_STUB=true` in non-production.

## Anchoring
- [ ] Base L2 RPC (`ANCHOR_RPC_URL`) + hot-wallet key (`ANCHOR_PRIVATE_KEY`). Merkle roots/proofs work in our database; the on-chain write still has to be built.
