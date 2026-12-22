# Supabase setup

## Migrations

Apply the files in `migrations/` in order, with the dashboard's SQL Editor or the CLI:

```bash
npx supabase link --project-ref dlorvogeabmpqaevcngp
npx supabase db push
```

If earlier files were applied through the SQL Editor, the CLI doesn't know about them. Keep using the editor, or mark them with `supabase migration repair --status applied <version>` first.

## Email sign-in

In the dashboard, under Authentication:

1. **Email provider:** keep it on, with "Confirm email" on. The server only links accounts by confirmed addresses.
2. **Templates:** the app asks for a code, but Supabase's default emails contain only a link. Put the code in both **Confirm signup** (new people) and **Magic link** (returning people):

   ```html
   <h2>Your CodeDrop code</h2>
   <p style="font-size:24px;letter-spacing:4px"><strong>{{ .Token }}</strong></p>
   <p>If you didn't ask for this, ignore this email.</p>
   ```

   Leave `{{ .ConfirmationURL }}` out: opening the link would use up the code.
3. **SMTP:** add a real email provider. Supabase's built-in sender is for testing only: it is heavily rate-limited and may only deliver to your own team's addresses.

## Google and Apple (optional)

1. Enable the provider under Authentication → Sign In / Providers with its client ID and secret.
2. Under URL Configuration, add `codedrop://auth-callback` to the redirect URLs.
3. Set `EXPO_PUBLIC_AUTH_PROVIDERS=google` (or `google,apple`) in the app.

Test these in a development or preview build; Expo Go uses a different redirect address. Apple's rules generally require offering Apple sign-in on iOS when Google is offered.

## Switching it on

Set `AUTH_MODE=supabase` on the server and `EXPO_PUBLIC_AUTH_MODE=supabase` in the app together.
