import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { setAuthModeForTests } from '../src/config.js';
import { createApp } from '../src/app.js';
import { memoryCache, ResolverRegistry } from '../src/core/bookies/registry.js';
import { HttpError } from '../src/errors.js';
import { setTokenVerifier } from '../src/middleware/auth.js';
import { upsertSupabaseUser } from '../src/services/users.js';
import { clearDb, createAuthUser, createUser, sql, sqlAs, startTestDb, stopTestDb } from './helpers/db.js';

before(startTestDb);

after(async () => {
  setTokenVerifier(undefined);
  setAuthModeForTests(undefined);
  await stopTestDb();
});

beforeEach(async () => {
  await clearDb();
  setTokenVerifier(undefined);
  setAuthModeForTests(undefined);
});

function appServer() {
  const registry = new ResolverRegistry([], memoryCache(), { minIntervalMs: 0 });
  return createApp({ registry }).listen(0);
}

async function withServer(fn: (base: string) => Promise<void>) {
  const server = appServer();
  try {
    await fn(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
  } finally {
    server.close();
  }
}

test('GET /me requires auth', () =>
  withServer(async (base) => {
    assert.equal((await fetch(`${base}/me`)).status, 401);
  }));

test('dev auth: onboarding, get me, patch handle', () =>
  withServer(async (base) => {
    const user = await createUser({ email: 'one@example.com' });
    const headers = { 'content-type': 'application/json', 'x-user-id': user.id };

    const badAge = await fetch(`${base}/me/onboarding`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ over18Confirmed: false, mainBookie: 'sportybet' }),
    });
    assert.equal(badAge.status, 400);

    const onboard = await fetch(`${base}/me/onboarding`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        over18Confirmed: true,
        favouriteClubs: ['Enyimba'],
        mainBookie: 'sportybet',
        unitNaira: 2000,
      }),
    });
    assert.equal(onboard.status, 200);
    const onboarded = (await onboard.json()) as { over18Confirmed: boolean; unitNaira: number; onboardedAt: string };
    assert.equal(onboarded.over18Confirmed, true);
    assert.equal(onboarded.unitNaira, 2000);
    assert.ok(onboarded.onboardedAt);

    const me = await fetch(`${base}/me`, { headers: { 'x-user-id': user.id } });
    assert.equal(me.status, 200);
    const meBody = (await me.json()) as { mainBookie: string; favouriteBookies: string[] };
    assert.equal(meBody.mainBookie, 'sportybet');
    assert.deepEqual(meBody.favouriteBookies, ['sportybet']);

    const two = await fetch(`${base}/me/onboarding`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        over18Confirmed: true,
        favouriteBookies: ['bet9ja', 'sportybet'],
        unitNaira: 2000,
      }),
    });
    assert.equal(two.status, 200);
    const twoBody = (await two.json()) as { mainBookie: string; favouriteBookies: string[] };
    assert.equal(twoBody.mainBookie, 'bet9ja');
    assert.deepEqual(twoBody.favouriteBookies, ['bet9ja', 'sportybet']);

    const badHandle = await fetch(`${base}/me`, {
      method: 'PATCH',
      headers,
      body: JSON.stringify({ handle: 'AB' }),
    });
    assert.equal(badHandle.status, 400);

    const patch = await fetch(`${base}/me`, {
      method: 'PATCH',
      headers,
      body: JSON.stringify({ handle: 'Tip_King', displayName: 'Tip King' }),
    });
    assert.equal(patch.status, 200);
    const patched = (await patch.json()) as { handle: string; displayName: string };
    assert.equal(patched.handle, 'tip_king');
    assert.equal(patched.displayName, 'Tip King');

    const setBookies = (favouriteBookies: string[]) =>
      fetch(`${base}/me`, { method: 'PATCH', headers, body: JSON.stringify({ favouriteBookies }) });
    const changed = (await (await setBookies(['betking', 'bet9ja', 'betking'])).json()) as Record<string, unknown>;
    assert.deepEqual([changed.favouriteBookies, changed.mainBookie, changed.handle], [['betking', 'bet9ja'], 'betking', 'tip_king']);
    for (const bad of [[], ['nosuch']]) assert.equal((await setBookies(bad)).status, 400);

    const other = await createUser({ email: 'two@example.com' });
    const clash = await fetch(`${base}/me`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json', 'x-user-id': other.id },
      body: JSON.stringify({ handle: 'tip_king' }),
    });
    assert.equal(clash.status, 409);
  }));

test('dev login finds or creates a user by email', () =>
  withServer(async (base) => {
    const login = async (email: string) =>
      fetch(`${base}/dev/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email }),
      });
    assert.equal((await login('not-an-email')).status, 400);
    const first = (await (await login(' Dev@Example.com ')).json()) as { id: string; email: string };
    const again = (await (await login('dev@example.com')).json()) as { id: string };
    assert.equal(first.email, 'dev@example.com');
    assert.equal(again.id, first.id);
  }));

test('Supabase sign-in: same profile every time, even when first requests race', async () => {
  const identity = { authUid: await createAuthUser(), email: 'Ada@Example.com' };
  const ids = await Promise.all([1, 2, 3, 4].map(() => upsertSupabaseUser(identity)));
  assert.equal(new Set(ids).size, 1);
  assert.equal(await upsertSupabaseUser(identity), ids[0]);
  assert.equal((await sql('select email from users'))[0]!.email, 'ada@example.com');

  await upsertSupabaseUser({ ...identity, email: 'new@example.com' });
  assert.equal((await sql('select email from users'))[0]!.email, 'new@example.com');
});

test('Supabase sign-in adopts an unowned profile by email but never one that has an owner', async () => {
  const prior = await createUser({ email: 'prior@example.com' });
  const authUid = await createAuthUser();
  assert.equal(await upsertSupabaseUser({ authUid, email: 'prior@example.com' }), prior.id);

  await assert.rejects(upsertSupabaseUser({ authUid: await createAuthUser(), email: 'prior@example.com' }));
  assert.equal((await sql('select auth_uid from users where id = $1', [prior.id]))[0]!.auth_uid, authUid);
});

test('supabase mode: Bearer token serves /me, dev header is ignored, outages are not 401s', () =>
  withServer(async (base) => {
    const authUid = await createAuthUser();
    setAuthModeForTests('supabase');
    setTokenVerifier(async (token) => {
      if (token === 'outage') throw new HttpError(503, 'Sign-in is temporarily unavailable');
      if (token !== 'good-token') throw new Error('bad');
      return { authUid, email: 'http@example.com' };
    });
    const me = (headers: Record<string, string>) => fetch(`${base}/me`, { headers });

    assert.equal((await me({ authorization: 'Bearer bad' })).status, 401);
    assert.equal((await me({ authorization: 'Bearer outage' })).status, 503);
    const ok = await me({ authorization: 'Bearer good-token' });
    assert.equal(ok.status, 200);
    const body = (await ok.json()) as { id: string; email: string };
    assert.equal(body.email, 'http@example.com');
    assert.equal((await me({ 'x-user-id': body.id })).status, 401);
  }));

test('a public profile holds only the allowed fields', () =>
  withServer(async (base) => {
    const { id } = await createUser({
      email: 'private@example.com', phone: '+2348011111111', handle: 'tipster1', display_name: 'T One', role: 'admin',
      id_verified: true, id_provider: 'dojah', id_provider_ref: 'kyc-ref', over18_confirmed: true, unit_naira: 7777,
      main_bookie: 'bet9ja', favourite_clubs: ['Enyimba'], expo_push_tokens: ['ExponentPushToken[x]'],
    });
    await sql(`select ledger_transfer('platform:x', $1, 4321, 'seed', null, null, true)`, [`user:${id}`]);
    const viewer = await createUser({});
    for (const headers of [{}, { 'x-user-id': viewer.id }] as Record<string, string>[]) {
      const res = await fetch(`${base}/tipsters/${id}`, { headers });
      assert.equal(res.status, 200);
      const body = (await res.json()) as { tipster: Record<string, unknown> };
      assert.deepEqual(Object.keys(body).sort(), ['followers', 'isFollowing', 'score', 'tipster']);
      assert.deepEqual(Object.keys(body.tipster).sort(), ['createdAt', 'displayName', 'handle', 'id', 'idVerified']);
      assert.doesNotMatch(JSON.stringify(body), /private@|234801|kyc-ref|dojah|7777|4321|bet9ja|Enyimba|ExponentPush|admin/);
    }
  }));

test('nobody can act as someone else: identity comes only from the verified token', () =>
  withServer(async (base) => {
    const victim = await createUser({ handle: 'victim' });
    const authUid = await createAuthUser();
    const me = await createUser({ handle: 'realme', auth_uid: authUid });
    const [room] = await sql(`insert into rooms (kind, key, title) values ('club', 'x', 'X') returning id`);
    setAuthModeForTests('supabase');
    setTokenVerifier(async (token) => {
      if (token !== 'good') throw new Error('bad');
      return { authUid };
    });
    const post = (headers: Record<string, string>) =>
      fetch(`${base}/rooms/${room!.id}/messages?userId=${victim.id}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...headers },
        body: JSON.stringify({ text: 'hello there', userId: victim.id, user_id: victim.id }),
      });

    assert.equal((await post({})).status, 401);
    assert.equal((await post({ 'x-user-id': victim.id })).status, 401);
    assert.equal((await post({ 'x-user-id': victim.id, authorization: 'Bearer forged' })).status, 401);
    assert.equal((await sql('select 1 from room_messages')).length, 0);

    assert.equal((await post({ 'x-user-id': victim.id, authorization: 'Bearer good' })).status, 201);
    const [msg] = await sql('select user_id, author_label from room_messages');
    assert.deepEqual([msg!.user_id, msg!.author_label], [me.id, '@realme']);
  }));

test('realtime clients can listen to rooms but never write, signed in or not', async () => {
  const [room] = await sql(`insert into rooms (kind, key, title) values ('club', 'x', 'X') returning id`);
  const { id } = await createUser({});
  for (const role of ['anon', 'authenticated'] as const) {
    await assert.rejects(
      sqlAs(role, `insert into room_messages (room_id, user_id, text) values ('${room!.id}', '${id}', 'forged')`),
      /permission denied/,
    );
    await assert.rejects(sqlAs(role, `update room_messages set text = 'x'`), /permission denied/);
  }
});
