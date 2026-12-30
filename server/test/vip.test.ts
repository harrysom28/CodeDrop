import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { createApp } from '../src/app.js';
import { memoryCache, ResolverRegistry } from '../src/core/bookies/registry.js';
import { clearDb, createUser, sql, startTestDb, stopTestDb } from './helpers/db.js';

before(startTestDb);
after(stopTestDb);
beforeEach(clearDb);

const SECRETS = /VIPCODE|SecretHome|SecretAway|SecretPick|secret note|secretsalt/;

async function seed() {
  const [tipster, free, subscriber, lapsed] = await Promise.all(
    ['tipster', 'free', 'subscriber', 'lapsed'].map((handle) => createUser({ handle })),
  );
  const legs = [{
    eventId: 'e', homeTeam: 'SecretHome', awayTeam: 'SecretAway', market: '1X2', selection: 'SecretPick', odds: 2,
    kickoff: new Date(Date.now() + 5 * 3600_000), result: 'pending',
  }];
  const [pick] = await sql<{ id: string }>(
    `insert into picks (tipster_id, bookie, code, legs, total_odds, stake_units, note, visibility, locked_at, first_kickoff, commit_hash, salt)
     values ($1, 'sportybet', 'VIPCODE', $2, 2, 1, 'secret note', 'vip', now(), now() + interval '5 hours', 'hash', 'secretsalt') returning id`,
    [tipster!.id, JSON.stringify(legs)],
  );
  await sql(
    `insert into subscriptions (subscriber_id, tipster_id, amount_naira, period_start, period_end, status) values
     ($1, $3, 500, now() - interval '1 day', now() + interval '29 days', 'escrow'),
     ($2, $3, 500, now() - interval '40 days', now() - interval '10 days', 'released')`,
    [subscriber!.id, lapsed!.id, tipster!.id],
  );
  await sql(`insert into follows (follower_id, tipster_id) select id, $1 from users where id <> $1`, [tipster!.id]);
  return { tipster: tipster!.id, free: free!.id, subscriber: subscriber!.id, lapsed: lapsed!.id, pick: pick!.id };
}

async function withServer(fn: (call: (method: string, path: string, as?: string, body?: unknown) => Promise<{ status: number; text: string }>) => Promise<void>) {
  const server = createApp({ registry: new ResolverRegistry([], memoryCache(), { minIntervalMs: 0 }) }).listen(0);
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    await fn(async (method, path, as, body) => {
      const res = await fetch(base + path, {
        method,
        headers: { 'content-type': 'application/json', ...(as ? { 'x-user-id': as } : {}) },
        body: body ? JSON.stringify(body) : undefined,
      });
      return { status: res.status, text: await res.text() };
    });
  } finally {
    server.close();
  }
}

test('VIP content reaches only the tipster and current subscribers, on every route', async () => {
  const u = await seed();
  await withServer(async (call) => {
    const paths = [`/picks/${u.pick}`, `/picks/${u.pick}/proof`, `/tipsters/${u.tipster}`, '/feed/winners', '/leaderboard',
      '/feed?tab=all', '/feed?tab=trending', '/feed?tab=consistent', '/feed?tab=spotted', '/feed?tab=following'];
    for (const [who, id] of [['signed out', undefined], ['free', u.free], ['lapsed', u.lapsed]] as const) {
      for (const path of paths) {
        const res = await call('GET', path, id);
        assert.doesNotMatch(res.text, SECRETS, `${who} ${path}`);
        const wantsLogin = !id && path.endsWith('following');
        assert.equal(res.status, wantsLogin ? 401 : 200, `${who} ${path}`);
      }
      const detail = JSON.parse((await call('GET', `/picks/${u.pick}`, id)).text);
      assert.deepEqual([detail.locked, detail.legs, detail.code, detail.bookie], [true, [], null, null]);
      assert.equal(detail.tipsterHandle, 'tipster', 'who posted it is public');
    }

    for (const id of [u.subscriber, u.tipster]) {
      for (const path of [`/picks/${u.pick}`, '/feed?tab=all', '/feed?tab=trending']) {
        const { text } = await call('GET', path, id);
        assert.match(text, /VIPCODE/, path);
        assert.match(text, /SecretHome/, path);
        assert.doesNotMatch(text, /secretsalt/, 'the salt stays hidden until it settles, for everyone');
      }
    }
    assert.match((await call('GET', '/feed?tab=following', u.subscriber)).text, /VIPCODE/);
  });
});

test('copying a VIP pick needs a current subscription, checked on the server', async () => {
  const u = await seed();
  await withServer(async (call) => {
    const copy = (id?: string) => call('POST', `/picks/${u.pick}/copy`, id, { bookie: 'sportybet', stakeNaira: 100 });
    assert.equal((await copy()).status, 401);
    for (const id of [u.free, u.lapsed]) {
      const res = await copy(id);
      assert.equal(res.status, 403);
      assert.doesNotMatch(res.text, SECRETS);
      assert.doesNotMatch((await call('GET', '/me/bets', id)).text, SECRETS);
    }
    assert.equal((await sql('select copy_count from picks'))[0]!.copy_count, 0);
    assert.equal((await copy(u.subscriber)).status, 200);
    assert.match((await call('GET', '/me/bets', u.subscriber)).text, /VIPCODE/);
  });
});
