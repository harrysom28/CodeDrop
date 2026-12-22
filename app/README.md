# CodeDrop Android app

Expo SDK 58, expo-router, dark theme only. Use **Node 22.13+ / 24.3+ / 26+** (not Node 25 — outside Expo’s engine range).

```bash
cp .env.example .env
npm ci
npx expo start
```

Point `EXPO_PUBLIC_API_URL` at the machine running `server` (`npm run dev`). Physical devices cannot use `127.0.0.1` — use your LAN IP.

Sign-in follows `EXPO_PUBLIC_AUTH_MODE`, which must match the server's `AUTH_MODE`:

- `dev`: any email signs in through `POST /dev/login`, no code.
- `supabase`: a one-time code by email. Set `EXPO_PUBLIC_AUTH_PROVIDERS=google` (or `google,apple`) to add those buttons once they're enabled in Supabase. See `../supabase/README.md`.
