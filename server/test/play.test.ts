import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { createApp } from '../src/app.js';
import { memoryCache, ResolverRegistry } from '../src/core/bookies/registry.js';
import { enqueueNotification } from '../src/services/notifications.js';
import { clearDb, createUser, sql, startTestDb, stopTestDb } from './helpers/db.js';

before(startTestDb);
after(stopTestDb);
beforeEach(clearDb);

type Call = (method: string, path: string, as?: string, body?: unknown) => Promise<{ status: number; body: any }>;
async function withServer(fn: (call: Call) => Promise<void>) {
  const server = createApp({ registry: new ResolverRegistry([], memoryCache(), { minIntervalMs: 0 }) }).listen(0);
  try {
    await fn(async (method, path, as, body) => {
      const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`, {
        method,
        headers: { 'content-type': 'application/json', ...(as ? { 'x-user-id': as } : {}) },
        body: body ? JSON.stringify(body) : undefined,
      });
      return { status: res.status, body: await res.json() };
    });
  } finally {
    server.close();
  }
}

test('an account that no longer exists is told apart from one that skipped the age step', async () => {
  const gone = '00000000-0000-4000-8000-000000000001';
  const minor = (await createUser({ over18_confirmed: false })).id;
  await withServer(async (call) => {
    for (const id of [gone, minor]) assert.equal((await call('GET', '/rooms', id)).body.code, 'age_unconfirmed');
    assert.equal((await call('GET', '/me', gone)).status, 404);
    assert.equal((await call('GET', '/me', minor)).body.over18Confirmed, false);
  });
});

const LEGS = JSON.stringify([
  { eventId: 'e', homeTeam: 'A', awayTeam: 'B', market: '1X2', selection: 'Home', odds: 2, kickoff: new Date(Date.now() + 5 * 3600_000) },
]);
async function addPick() {
  const tipster = await createUser({});
  const [p] = await sql<{ id: string }>(
    `insert into picks (tipster_id, bookie, code, legs, total_odds, stake_units, locked_at, first_kickoff, commit_hash, salt)
     values ($1, 'sportybet', 'ABC123', $2, 2, 1, now(), now() + interval '5 hours', 'h', 's') returning id`,
    [tipster.id, LEGS],
  );
  return p!.id;
}
async function addSpotted(kickoff = `now() + interval '5 hours'`) {
  const [s] = await sql<{ id: string }>(
    `insert into spotted_slips (slip_key, bookie, code, legs, total_odds, first_kickoff, first_sighting)
     values ('k', 'sportybet', 'SPOT12', $1, 2, ${kickoff}, '{"source":"telegram","channel":"@tips"}') returning id`,
    [LEGS],
  );
  return s!.id;
}

const GATED: Array<[string, string]> = [
  ['GET', '/feed?tab=all'], ['GET', '/feed/winners'], ['POST', '/convert'], ['POST', '/me/bets'],
  ['GET', '/rooms'], ['POST', '/picks'], ['GET', '/picks/preview/sportybet/ABC123'], ['POST', '/me/subscriptions'],
];

test('without confirming 18+, no betting route works, whatever the app shows', () =>
  withServer(async (call) => {
    const { id } = await createUser({ over18_confirmed: false });
    for (const [method, path] of GATED) {
      const res = await call(method, path, id, method === 'POST' ? {} : undefined);
      assert.deepEqual([res.status, res.body.code], [403, 'age_unconfirmed'], path);
    }
    assert.equal((await call('POST', '/me/onboarding', id, { over18Confirmed: false, mainBookie: 'sportybet' })).status, 400);
    assert.equal((await call('POST', '/me/onboarding', id, { mainBookie: 'sportybet' })).status, 400);
    assert.equal((await call('POST', '/me/onboarding', id, { over18Confirmed: true, mainBookie: 'sportybet' })).status, 200);
    assert.equal((await call('GET', '/feed?tab=all', id)).status, 200);
  }));

test('a break blocks the feed, copying and alerts, and cannot be shortened', () =>
  withServer(async (call) => {
    const { id } = await createUser({});
    const [pick, spotted] = [await addPick(), await addSpotted()];
    const started = await call('POST', '/me/break', id, { days: 7 });
    assert.equal(started.body.blocked.reason, 'on_break');
    for (const [method, path] of [...GATED, ['GET', `/picks/${pick}`], ['POST', `/picks/${pick}/copy`], ['POST', `/spotted/${spotted}/copy`]] as const) {
      const res = await call(method, path, id, method === 'POST' ? {} : undefined);
      assert.deepEqual([res.status, res.body.code], [403, 'on_break'], path);
    }
    assert.equal((await call('GET', '/me', id)).status, 200);
    assert.equal((await call('GET', '/me/bets', id)).status, 200);

    assert.equal((await call('POST', '/me/break', id, { days: 1 })).body.breakUntil, started.body.breakUntil);
    assert.equal((await call('POST', '/me/break', id, { days: 0 })).status, 400);

    const alert = { userId: id, title: 't', body: 'b' };
    assert.equal((await enqueueNotification({ ...alert, type: 'tipster_pick' })).reason, 'on_break');
    assert.deepEqual(await enqueueNotification({ ...alert, type: 'bet_settled' }), { created: true, pushed: false });

    await sql(`update users set break_until = now() - interval '1 second' where id = $1`, [id]);
    assert.equal((await call('GET', '/feed?tab=all', id)).status, 200);
  }));

test('the daily time limit counts open minutes and blocks once used up', () =>
  withServer(async (call) => {
    const { id } = await createUser({});
    await call('POST', '/me/play-limits', id, { dailyMinutes: 5 });
    assert.equal((await call('POST', '/me/activity', id)).body.minutesToday, 0);
    const elapse = (s: number) => sql(`update play_time set last_seen = last_seen - make_interval(secs => $1)`, [s]);
    await elapse(3600);
    assert.equal((await call('POST', '/me/activity', id)).body.minutesToday, 0, 'closed for an hour is not an hour of use');
    for (let i = 0; i < 5; i++) {
      assert.equal((await call('GET', '/feed?tab=all', id)).status, 200);
      await elapse(60);
      await call('POST', '/me/activity', id);
    }
    const blocked = await call('GET', '/feed?tab=all', id);
    assert.deepEqual([blocked.status, blocked.body.code], [403, 'time_limit']);
    await sql(`update play_time set day = day - 1`);
    assert.equal((await call('GET', '/feed?tab=all', id)).status, 200, 'a new day starts fresh');
  }));

test('tightening a limit is instant; loosening or removing it takes 24 hours', () =>
  withServer(async (call) => {
    const { id } = await createUser({});
    const set = async (dailyMinutes: number | null) => (await call('POST', '/me/play-limits', id, { dailyMinutes })).body;
    assert.equal((await set(60)).dailyMinutes, 60);
    assert.equal((await set(30)).dailyMinutes, 30);
    for (const looser of [120, null]) {
      const s = await set(looser);
      assert.equal(s.dailyMinutes, 30);
      assert.equal(s.pending.dailyMinutes.value, looser);
      assert.ok(new Date(s.pending.dailyMinutes.at).getTime() > Date.now() + 23 * 3600_000);
    }
    assert.equal((await set(20)).pending.dailyMinutes, null, 'tightening cancels a waiting increase');
    await set(null);
    await sql(`update play_limits set pending_at = now() - interval '1 second'`);
    const after = (await call('GET', '/me/play', id)).body;
    assert.deepEqual([after.dailyMinutes, after.pending.dailyMinutes], [null, null]);
  }));

test('the weekly stake limit stops tracked bets, including copies, even all at once', () =>
  withServer(async (call) => {
    const { id } = await createUser({});
    const pick = await addPick();
    await call('POST', '/me/play-limits', id, { weeklyStakeNaira: 2500 });
    const copy = () => call('POST', `/picks/${pick}/copy`, id, { bookie: 'sportybet', stakeNaira: 1000 });
    const out = await Promise.all([copy(), copy(), copy(), copy()]);
    assert.deepEqual(out.map((o) => o.status).sort(), [200, 200, 403, 403]);
    assert.equal(out.find((o) => o.status === 403)!.body.code, 'stake_limit');
    assert.equal((await sql('select copy_count from picks'))[0]!.copy_count, 2, 'a refused copy is not counted');
    assert.equal((await call('GET', '/me/play', id)).body.stakedThisWeekNaira, 2000);
    await sql(`update user_bets set created_at = now() - interval '8 days'`);
    assert.equal((await copy()).status, 200);
  }));

test('copying returns the code with its bookie and records the event', () =>
  withServer(async (call) => {
    const { id } = await createUser({});
    const pick = await addPick();
    const res = await call('POST', `/picks/${pick}/copy`, id, { bookie: 'sportybet' });
    assert.equal((await sql('select * from user_bets')).length, 0, 'copying alone never records a bet');
    assert.deepEqual([res.body.code, res.body.bookie, res.body.copyCount], ['ABC123', 'sportybet', 1]);
    assert.equal((await call('POST', `/picks/${pick}/copy`, id, { bookie: 'bet9ja' })).status, 400, 'the code only works on SportyBet');

    const slip = await addSpotted();
    assert.equal((await call('POST', `/spotted/${slip}/copy`)).status, 401);
    const spotted = await call('POST', `/spotted/${slip}/copy`, id);
    assert.deepEqual(spotted.body, { code: 'SPOT12', bookie: 'sportybet' });
    assert.deepEqual((await sql('select spotted_slip_key from copies where pick_id is null')).map((c) => c.spotted_slip_key), ['k']);
    await sql(`update spotted_slips set first_kickoff = now() - interval '1 minute'`);
    assert.equal((await call('POST', `/spotted/${slip}/copy`, id)).status, 409);
  }));

test('deleting an account erases limits, time and breaks', () =>
  withServer(async (call) => {
    const { id } = await createUser({});
    await call('POST', '/me/play-limits', id, { dailyMinutes: 30, weeklyStakeNaira: 100 });
    await call('POST', '/me/activity', id);
    await call('POST', '/me/break', id, { days: 1 });
    await sql('select delete_account($1)', [id]);
    assert.equal((await sql('select 1 from play_limits')).length + (await sql('select 1 from play_time')).length, 0);
    assert.equal((await sql('select break_until from users where id = $1', [id]))[0]!.break_until, null);
  }));
