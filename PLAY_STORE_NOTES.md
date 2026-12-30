# Play Store listing notes

These answers hold only while `MONEY_PLAY_ENABLED` is off. With naira betting on, CodeDrop takes real stakes: "not a bookmaker" and "no in-app staking" would be false, and Play's real-money gambling rules would apply.

CodeDrop is **not a bookmaker**. Users copy booking codes into SportyBet / Bet9ja / etc. and stake there. Our in-app wallet is for tipster subscriptions and earnings only.

## Content rating (typical answers — confirm with Play Console)

- **Gambling:** Yes, the *subject* is sports betting. There is no in-app staking, no real-money wagering through Google Play Billing, and no simulated casino.
- **Age:** 18+. Onboarding requires an 18+ confirmation.
- **User-generated content:** Yes (picks, rooms). Moderation: word filter, reports (auto-hide at 5), mute/ban, admin queue.
- Do **not** use “sure odds”, “fixed”, or “guaranteed” in the store listing or screenshots.

## Declarations still for Harrison

- [ ] Final package name (placeholder `com.codedrop.app`).
- [ ] Privacy policy URL.
- [ ] Data safety form: email address, push tokens, wallet KYC references (no raw BVN/NIN).
- [x] Account deletion: in the app under Settings → Delete account.
- [ ] Enter the web deletion link in Play Console: `https://<your API domain>/account/delete` (needs `AUTH_MODE=supabase` and `SUPABASE_PUBLISHABLE_KEY` on the server).
- [ ] Privacy policy must say what stays after deletion: locked picks without a name, and payment records.
- [ ] Whether Play treats copy-betting + subscription wallet as “gambling” for the target country.
