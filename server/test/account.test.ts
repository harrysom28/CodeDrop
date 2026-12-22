import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { createApp } from '../src/app.js';
import { setAuthModeForTests } from '../src/config.js';
import { memoryCache, ResolverRegistry } from '../src/core/bookies/registry.js';
import { setTokenVerifier } from '../src/middleware/auth.js';
import { purgeDeletedLogins } from '../src/services/account.js';
import { postEntry, tipsterAccount, userAccount } from '../src/services/ledger.js';
import { clearDb, createAuthUser, createUser, setAuthOutage, sql, startTestDb, stopTestDb } from './helpers/db.js';

before(startTestDb);
after(async () => {
  setAuthModeForTests(undefined);
  setTokenVerifier(undefined);
  await stopTestDb();
});
beforeEach(async () => {
  setAuthOutage(false);
  await clearDb();
});

async function signedIn(fields: Record<string, unknown> = {}) {
  const authUid = await createAuthUser();
  const email = 'ada@example.com';
  const { id } = await createUser({ auth_uid: authUid, email, ...fields });
  setAuthModeForTests('supabase');
  setTokenVerifier(async () => ({ authUid, email }));
  return { id, authUid };
}

async function call(method: string, path: string) {
  const server = createApp({ registry: new ResolverRegistry([], memoryCache(), { minIntervalMs: 0 }) }).listen(0);
  try {
    const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`, {
      method,
      headers: { authorization: 'Bearer t' },
    });
    return { status: res.status, text: await res.text() };
  } finally {
    server.close();
  }
}

test('deleting an account erases personal data and the login, but keeps locked picks', async () => {
  const { id } = await signedIn({
    handle: 'ada_tips', display_name: 'Ada L', phone: '+2348011111111', id_verified: true, id_provider_ref: 'ref-1',
    expo_push_tokens: ['tok'], favourite_clubs: ['Enyimba'],
  });
  const other = (await createUser({ handle: 'other' })).id;
  const [pick] = await sql<{ id: string }>(
    `insert into picks (tipster_id, legs, total_odds, stake_units, note, locked_at, first_kickoff, commit_hash, salt)
     values ($1, '[]', 2, 1, 'call Ada', now(), now(), 'h', 's') returning id`, [id]);
  await sql(`insert into follows (follower_id, tipster_id) values ($1, $2), ($2, $1)`, [id, other]);
  await sql(`insert into user_bets (user_id, bookie, legs, stake_naira, source, first_kickoff) values ($1, 'sportybet', '[]', 100, 'own', now())`, [id]);
  await sql(`insert into copies (user_id, pick_id) values ($1, $2)`, [id, pick!.id]);
  await sql(`insert into notifications (user_id, type, title, body) values ($1, 'mention', 't', 'b')`, [id]);
  await sql(`insert into spend_limits (user_id) values ($1)`, [id]);
  await sql(`insert into channels (username, claimed_by) values ('adas', $1), ('others', $2)`, [id, other]);
  await sql(`insert into channel_claims (channel_id, user_id, token_hash, expires_at) select c.id, u.id, 'h', now() from channels c, users u`);
  await sql(`with r as (insert into rooms (kind, key, title) values ('club', 'x', 'X') returning id)
    insert into room_messages (room_id, user_id, author_label, text) select r.id, u.id, '@' || u.handle, 'hi' from r, users u`);

  assert.equal((await call('DELETE', '/me')).status, 204);

  const [user] = await sql('select * from users where id = $1', [id]);
  assert.ok(user!.deleted_at);
  for (const col of ['auth_uid', 'email', 'phone', 'handle', 'display_name', 'id_provider_ref']) assert.equal(user![col], null, col);
  assert.equal(user!.id_verified, false);
  assert.deepEqual([user!.expo_push_tokens, user!.favourite_clubs], [[], []]);
  assert.equal((await sql('select 1 from auth.users')).length, 0);
  for (const table of ['follows', 'user_bets', 'copies', 'notifications', 'spend_limits']) {
    assert.equal((await sql(`select 1 from ${table}`)).length, 0, table);
  }

  const [kept] = await sql('select * from picks');
  assert.equal(kept!.tipster_id, id);
  assert.equal(kept!.commit_hash, 'h');
  assert.equal(kept!.note, null);

  const messages = Object.fromEntries((await sql('select * from room_messages')).map((m) => [m.user_id, m]));
  assert.deepEqual([messages[id]!.text, messages[id]!.author_label, messages[id]!.hidden], [null, null, true]);
  assert.equal(messages[other]!.text, 'hi');
  assert.equal((await sql('select 1 from room_message_removals')).length, 1);

  const channels = Object.fromEntries((await sql('select * from channels')).map((c) => [c.username, c]));
  assert.equal(channels.adas!.claimed_by, null);
  assert.equal(channels.others!.claimed_by, other);
  assert.deepEqual([...new Set((await sql('select user_id from channel_claims')).map((c) => c.user_id))], [other]);

  assert.equal((await call('GET', `/tipsters/${id}`)).status, 401); // the old token is dead
  setTokenVerifier(undefined);
  setAuthModeForTests('dev');
  assert.equal((await call('GET', `/tipsters/${id}`)).status, 404);
});

test('an auth outage still deletes the data, blocks the login, and is finished later', async () => {
  const { id, authUid } = await signedIn();
  setAuthOutage(true);
  assert.equal((await call('DELETE', '/me')).status, 204);
  const row = async () => (await sql('select email, auth_uid from users where id = $1', [id]))[0]!;
  assert.deepEqual(await row(), { email: null, auth_uid: authUid });
  assert.equal((await call('GET', '/me')).status, 401);
  assert.equal((await row()).email, null);
  assert.deepEqual(await purgeDeletedLogins(), { removed: 0, failed: 1 });

  setAuthOutage(false);
  assert.deepEqual(await purgeDeletedLogins(), { removed: 1, failed: 0 });
  assert.equal((await row()).auth_uid, null);
  assert.equal((await sql('select 1 from auth.users')).length, 0);
});

test('money must be dealt with first: wallet, earnings, or a running subscription block deletion', async () => {
  const { id } = await signedIn({ handle: 'keeper' });
  const refused = async (message: RegExp) => {
    const res = await call('DELETE', '/me');
    assert.equal(res.status, 409);
    assert.match(res.text, message);
    assert.equal((await sql('select handle from users where id = $1', [id]))[0]!.handle, 'keeper');
  };
  for (const account of [userAccount(id), tipsterAccount(id)]) {
    await postEntry({ account, credit: 10, ref: randomUUID() });
    await refused(/wallet still has money/);
    await postEntry({ account, debit: 10, ref: randomUUID() });
  }
  await sql(
    `insert into subscriptions (subscriber_id, tipster_id, amount_naira, period_start, period_end) values ($1, $2, 1, now(), now())`,
    [(await createUser()).id, id],
  );
  await refused(/subscription in progress/);
});
