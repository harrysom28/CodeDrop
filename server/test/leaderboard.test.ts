import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { createApp } from '../src/app.js';
import { memoryCache, ResolverRegistry } from '../src/core/bookies/registry.js';
import { scoreTipster, type SettledPickStat } from '../src/core/ranking.js';
import { channelRecordFor } from '../src/services/claim.js';
import { fetchAll, getSupabase } from '../src/supabase.js';
import { clearDb, createUser, sql, startTestDb, stopTestDb } from './helpers/db.js';

before(startTestDb);
after(stopTestDb);
beforeEach(clearDb);

async function get(path: string) {
  const server = createApp({ registry: new ResolverRegistry([], memoryCache(), { minIntervalMs: 0 }) }).listen(0);
  try {
    const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`);
    return (await res.json()) as any;
  } finally {
    server.close();
  }
}

/** Settled picks, one minute apart, oldest first. */
async function record(tipsterId: string, picks: SettledPickStat[], sourceVerified = true) {
  await sql(
    `insert into picks (tipster_id, legs, total_odds, stake_units, profit_units, clv, source_verified, result, settled_at, locked_at, first_kickoff, commit_hash, salt)
     select $1, '[]', 2, p.stake, p.profit, p.clv, $5, 'won', now() - interval '30 days' + p.n * interval '1 minute', now(), now(), gen_random_uuid()::text, 's'
     from unnest($2::float8[], $3::float8[], $4::float8[]) with ordinality as p(stake, profit, clv, n)`,
    [tipsterId, picks.map((p) => p.stakeUnits), picks.map((p) => p.profitUnits), picks.map((p) => p.clv ?? null), sourceVerified],
  );
}

test('records past 1,000 picks are counted in full and match the reference scoring', async () => {
  const picks = (n: number, seed: number): SettledPickStat[] =>
    Array.from({ length: n }, (_, i) => ({
      stakeUnits: 1 + ((i * seed) % 3),
      profitUnits: (i * seed) % 5 < 2 ? 2.4 : -1,
      clv: i % 4 ? ((i * seed) % 7) / 100 : undefined,
    }));
  const big = (await createUser({ id_verified: true, handle: 'big' })).id;
  const small = (await createUser({ id_verified: true, handle: 'small' })).id;
  const unverified = (await createUser({ handle: 'unverified' })).id;
  const fresh = (await createUser({ id_verified: true, handle: 'fresh' })).id;
  const bigPicks = picks(1500, 3);
  const smallPicks = picks(120, 7);
  await record(big, bigPicks);
  await record(big, picks(50, 2), false); // manual legs never count
  await record(small, smallPicks);
  await record(unverified, picks(200, 3));
  await record(fresh, picks(10, 3));

  const { items } = await get('/leaderboard?days=90');
  assert.deepEqual(new Set(items.map((i: any) => i.tipster.handle)), new Set(['big', 'small']));
  assert.deepEqual(items.map((i: any) => i.rank), [1, 2]);
  assert.ok(items[0].adjustedRoi >= items[1].adjustedRoi);
  for (const [id, source] of [[big, bigPicks], [small, smallPicks]] as const) {
    const { rank: _r, tipster: _t, ...score } = items.find((i: any) => i.tipsterId === id);
    assert.deepEqual(score, JSON.parse(JSON.stringify(scoreTipster(id, source))));
  }

  const profile = await get(`/tipsters/${big}`);
  assert.equal(profile.score.settled, 1500);
  assert.equal((await get(`/tipsters/${(await createUser()).id}`)).score, null);
});

test('channel record counts every slip once', async () => {
  await sql(
    `with s as (
       insert into spotted_slips (slip_key, bookie, code, legs, total_odds, first_kickoff, first_sighting, result, settled_at)
       select 'k' || n, 'sportybet', 'C' || n, '[]', 3, now(), '{}', case when n % 4 = 0 then 'won' else 'lost' end, now() + n * interval '1 second'
       from generate_series(1, 1200) n returning id
     )
     insert into spotted_sightings (spotted_slip_id, source, channel, message_id, posted_at, bookie, code)
     select id, 'telegram', '@tips', '1', now(), 'sportybet', 'C' from s`,
  );
  const out = await channelRecordFor('Tips');
  assert.equal(out.settled, 1200);
  assert.equal(out.hitRate, 0.25);
  assert.equal(out.profitUnits, 300 * 2 - 900);
  assert.equal((await channelRecordFor('nobody')).hitRate, null);
});

test('fetchAll reads past the row cap', async () => {
  const tipster = (await createUser()).id;
  await sql(`with u as (insert into users select from generate_series(1, 2100) returning id)
    insert into follows (follower_id, tipster_id) select id, $1 from u`, [tipster]);
  const rows = await fetchAll(
    (from, to) => getSupabase().from('follows').select('follower_id').eq('tipster_id', tipster).order('follower_id').range(from, to),
    'followers',
  );
  assert.equal(new Set(rows.map((r) => r.follower_id)).size, 2100);
});
