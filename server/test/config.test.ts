import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseConfig } from '../src/config.js';

const live = {
  NODE_ENV: 'production',
  AUTH_MODE: 'supabase',
  SUPABASE_URL: 'https://x.supabase.co',
  SUPABASE_SECRET_KEY: 'test-secret',
  SUPABASE_PUBLISHABLE_KEY: 'test-publishable',
};

test('production starts only with everything it needs', () => {
  assert.equal(parseConfig(live).AUTH_MODE, 'supabase');
  for (const key of ['SUPABASE_URL', 'SUPABASE_SECRET_KEY', 'SUPABASE_PUBLISHABLE_KEY', 'AUTH_MODE'] as const) {
    for (const value of [undefined, '', '  ']) {
      assert.throws(() => parseConfig({ ...live, [key]: value }), new RegExp(`Refusing to start.*${key}`), `${key}=${value}`);
    }
  }
  assert.throws(() => parseConfig({ ...live, AUTH_MODE: 'dev' }), /AUTH_MODE=supabase/);
});

test('an empty value is unset, so a blank secret is never used as a key', () => {
  const c = parseConfig({ PAYSTACK_SECRET_KEY: 'k', PAYSTACK_WEBHOOK_SECRET: '', MBC_API_KEY: '', PORT: '' });
  assert.equal(c.PAYSTACK_WEBHOOK_SECRET, undefined);
  assert.equal(c.MBC_API_KEY, undefined);
  assert.equal(c.PORT, 4000);
});

test('the money layer is off unless asked for', () => {
  const c = parseConfig(live);
  assert.deepEqual([c.SUBSCRIPTIONS_ENABLED, c.MONEY_PLAY_ENABLED, c.ID_VERIFIER, c.PAYSTACK_SECRET_KEY], [false, false, 'none', undefined]);
});

test('naira betting refuses to start live unless money can come in and go back out', () => {
  const on = { ...live, MONEY_PLAY_ENABLED: 'true' };
  assert.throws(() => parseConfig(on), /PAYSTACK_SECRET_KEY, ID_VERIFIER/);
  assert.throws(() => parseConfig({ ...on, PAYSTACK_SECRET_KEY: 'k' }), /ID_VERIFIER/);
  assert.equal(parseConfig({ ...on, PAYSTACK_SECRET_KEY: 'k', ID_VERIFIER: 'dojah' }).MONEY_PLAY_ENABLED, true);
});

test('docker compose publishes to loopback only and always runs as production', () => {
  const file = readFileSync(new URL('../../docker-compose.yml', import.meta.url), 'utf8');
  const ports = [...file.matchAll(/^\s+- "([\d.:]+:\d+)"$/gm)].map((m) => m[1]!);
  assert.ok(ports.length);
  for (const p of ports) assert.match(p, /^127\.0\.0\.1:/);
  const services = file.match(/^ {2}\w+:$/gm)!.length;
  assert.equal(file.match(/\*production$/gm)!.length, services);
});
