import { Router } from 'express';
import { config } from '../config.js';
import { HttpError } from '../errors.js';

/**
 * Public web page for deleting an account without the app (a Google Play requirement).
 * It signs in with an emailed code through Supabase, then calls DELETE /me.
 */
const attr = (s: string) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');

const page = (url: string, key: string) => `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Delete your CodeDrop account</title>
<style>
  body { margin: 0; background: #0C0F0E; color: #E9EFEC; font: 16px/1.5 system-ui, sans-serif; }
  main { max-width: 30rem; margin: 0 auto; padding: 2.5rem 1rem; }
  h1 { font-size: 1.6rem; line-height: 1.2; margin: 0 0 1rem; }
  label { display: block; margin: 1.5rem 0 .4rem; font-weight: 600; }
  input { box-sizing: border-box; width: 100%; min-height: 48px; padding: 0 14px; font: inherit; color: inherit;
    background: #070908; border: 1px solid #4A5651; border-radius: 12px; }
  button { width: 100%; min-height: 48px; margin-top: 1rem; font: inherit; font-weight: 600; border: 0;
    border-radius: 12px; background: #B8F04A; color: #0C0F0E; cursor: pointer; }
  button.danger { background: #FF6B5E; }
  button:disabled { opacity: .5; cursor: default; }
  :focus-visible { outline: 2px solid #B8F04A; outline-offset: 2px; }
  [hidden] { display: none; }
</style>
</head>
<body data-url="${attr(url)}" data-key="${attr(key)}">
<main>
  <h1>Delete your CodeDrop account</h1>
  <p>This permanently removes your email, profile, tracked bets, follows, notifications and room messages. It can't be undone.</p>
  <p>Picks you locked stay on record without your name, and we keep payment records.</p>
  <form id="email-form">
    <label for="email">Account email</label>
    <input id="email" type="email" autocomplete="email" required>
    <button>Email me a code</button>
  </form>
  <form id="code-form" hidden>
    <label for="code">Code from the email</label>
    <input id="code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6,10}" maxlength="10" required>
    <button class="danger">Delete my account permanently</button>
  </form>
  <p id="status" role="status"></p>
</main>
<script src="/account/delete.js"></script>
</body>
</html>`;

const script = `(() => {
  const { url, key } = document.body.dataset;
  const $ = (id) => document.getElementById(id);
  const say = (text) => { $('status').textContent = text; };
  let email = '';
  let token = '';
  const auth = (path, body) => fetch(url + '/auth/v1/' + path, {
    method: 'POST',
    headers: { apikey: key, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  const onSubmit = (form, fn) => form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const button = form.querySelector('button');
    button.disabled = true;
    say('Please wait…');
    try { await fn(); } catch { say('Something went wrong. Check your connection and try again.'); }
    button.disabled = false;
  });

  onSubmit($('email-form'), async () => {
    email = $('email').value.trim().toLowerCase();
    const res = await auth('otp', { email, create_user: false });
    if (res.status === 429) return say('Too many requests. Wait a minute and try again.');
    if (res.status >= 500) return say("We couldn't send the email. Try again shortly.");
    $('code-form').hidden = false;
    $('code').focus();
    say('If ' + email + ' has an account, a code is on its way.');
  });

  onSubmit($('code-form'), async () => {
    if (!token) {
      const res = await auth('verify', { type: 'email', email, token: $('code').value.trim() });
      const body = await res.json().catch(() => ({}));
      if (!res.ok || !body.access_token) return say('That code is wrong or has expired.');
      token = body.access_token;
    }
    const res = await fetch('/me', { method: 'DELETE', headers: { authorization: 'Bearer ' + token } });
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      if (res.status === 401) token = '';
      return say(body.error || 'Something went wrong. Try again.');
    }
    $('email-form').hidden = true;
    $('code-form').hidden = true;
    say('Your account has been deleted.');
  });
})();
`;

export function accountPageRouter() {
  const r = Router();

  r.get('/account/delete', (_req, res) => {
    const { SUPABASE_URL: url, SUPABASE_PUBLISHABLE_KEY: key } = config;
    if (!url || !key) throw new HttpError(503, 'Account deletion page is not configured');
    res.setHeader(
      'content-security-policy',
      `default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; connect-src 'self' ${new URL(url).origin}; form-action 'none'; base-uri 'none'; frame-ancestors 'none'`,
    );
    res.type('html').send(page(url.replace(/\/$/, ''), key));
  });

  r.get('/account/delete.js', (_req, res) => {
    res.type('js').send(script);
  });

  return r;
}
