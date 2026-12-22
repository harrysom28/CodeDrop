# Deploy (Dokploy on a VPS)

Same pattern as Keke Ride: one Compose stack, health checks, restart unless-stopped.

1. Copy `server/.env.example` to the host. Fill Supabase, Telegram session, `MBC_API_KEY`, `API_FOOTBALL_KEY`. Never commit secrets.
2. Set `AUTH_MODE=supabase`, `NODE_ENV=production`, `SUBSCRIPTIONS_ENABLED=false` until legal review.
3. Point Dokploy at this repo. Services: `api`, `worker`, `listener`. The database is Supabase, so nothing stateful runs on the VPS. Apply new files in `supabase/migrations/` before deploying the server code that needs them.
4. Compose publishes the API on `127.0.0.1:4000` only, so put it behind a TLS reverse proxy. The server refuses to start in production without `SUPABASE_URL`, `SUPABASE_SECRET_KEY`, `SUPABASE_PUBLISHABLE_KEY` and `AUTH_MODE=supabase`.
5. Health: `GET /health` — Dokploy should restart `api` if it fails. `worker` and `listener` have `restart: unless-stopped`.
6. Android: `eas build --profile preview` for internal APK; `--profile production` for Play. Set the `EXPO_PUBLIC_*` values from `app/.env.example` as EAS environment variables first, with `EXPO_PUBLIC_AUTH_MODE=supabase`.
