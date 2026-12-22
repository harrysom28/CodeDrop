import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { createApp } from '../src/app.js';
import { config } from '../src/config.js';
import { memoryCache, ResolverRegistry } from '../src/core/bookies/registry.js';
import { runAnchoring } from '../src/jobs/anchor.js';
import { parseLegs } from '../src/db.js';
import { applyClosingOddsFromSnapshots, snapshotOpenPickOdds } from '../src/services/oddsSnapshots.js';
import { clearDb, createUser, sql, startTestDb, stopTestDb } from './helpers/db.js';

/** Numbers and proofs the app shows must be real or blank. */

before(startTestDb);
after(stopTestDb);
beforeEach(clearDb);

const MIN = 60_000;

async function addPick(kickoff: Date, price = 2) {
  const legs = [{ eventId: 'e', homeTeam: 'A', awayTeam: 'B', market: '1X2', selection: 'Home', odds: price, kickoff }];
  const [p] = await sql(
    `insert into picks (tipster_id, bookie, code, legs, total_odds, stake_units, source_verified, locked_at, first_kickoff, commit_hash, salt)
     values ($1, 'sportybet', 'ABC123', $2, 2, 1, true, now(), $3, $4, 's') returning *`,
    [(await createUser()).id, JSON.stringify(legs), kickoff, String(Math.random())],
  );
  return p!;
}

test('closing odds are fresh prices taken near kickoff, never the cached opening price', async () => {
  const kickoff = new Date(Date.now() + 5 * 3600_000);
  let price = 2;
  let lookups = 0;
  const registry = new ResolverRegistry(
    [{
      bookie: 'sportybet',
      resolve: async (code) => {
        lookups++;
        return { bookie: 'sportybet', code, legs: [{ eventId: 'e', homeTeam: 'A', awayTeam: 'B', market: '1X2', selection: 'Home', odds: price, kickoff }] };
      },
    }],
    memoryCache(),
    { minIntervalMs: 0 },
  );
  await registry.resolve('ABC123', 'sportybet');
  const pick = await addPick(kickoff);
  price = 1.6;

  assert.equal(await snapshotOpenPickOdds(registry), 0, 'hours early: no lookup spent');
  assert.equal(lookups, 1);
  assert.equal(await snapshotOpenPickOdds(registry, new Date(kickoff.getTime() - 10 * MIN)), 1);
  const [leg] = await applyClosingOddsFromSnapshots(pick.id, parseLegs(pick.legs));
  assert.equal(leg!.closingOdds, 1.6);

  await sql(`update odds_snapshots set captured_at = $1`, [new Date(kickoff.getTime() - 3 * 60 * MIN)]);
  const [stale] = await applyClosingOddsFromSnapshots(pick.id, parseLegs(pick.legs));
  assert.equal(stale!.closingOdds, undefined, 'a price from hours before is not a closing price');
});

test('a proof never claims a blockchain transaction that does not exist', async () => {
  const pick = await addPick(new Date(Date.now() + 3600_000));
  const enabled = config.ANCHORING_ENABLED;
  config.ANCHORING_ENABLED = true;
  try {
    assert.equal((await runAnchoring()).anchored, 1);
    assert.equal((await runAnchoring()).anchored, 0, 'each pick is batched once');
  } finally {
    config.ANCHORING_ENABLED = enabled;
  }
  const server = createApp({ registry: new ResolverRegistry([], memoryCache()) }).listen(0);
  try {
    const proof = async () =>
      (await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/picks/${pick.id}/proof`)).json() as Promise<{ merkleRoot: string; anchorTx: string | null }>;
    assert.equal((await proof()).anchorTx, null);
    assert.ok((await proof()).merkleRoot);
    await sql(`update picks set anchor_tx = 'pending:abc'`);
    assert.equal((await proof()).anchorTx, null);
  } finally {
    server.close();
  }
});
