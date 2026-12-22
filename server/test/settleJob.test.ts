import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { serializeLegs } from '../src/db.js';
import { runSettlement } from '../src/jobs/settle.js';
import { buildLockedPick } from '../src/services/picks.js';
import type { Leg } from '../src/core/types.js';
import type { ResultsProvider } from '../src/services/settle.js';
import { clearDb, createUser, sql, startTestDb, stopTestDb } from './helpers/db.js';

before(startTestDb);
after(stopTestDb);
beforeEach(clearDb);

async function finishedPick(tipsterId: string, homeTeam: string) {
  const kickoff = new Date(Date.now() - 3 * 3600_000);
  const legs: Leg[] = [{ eventId: 'e1', homeTeam, awayTeam: 'B', market: '1X2', selection: 'Home', odds: 2, kickoff }];
  const locked = buildLockedPick({ tipsterId, legs, stakeUnits: 1, now: new Date(kickoff.getTime() - 3600_000) });
  const [row] = await sql<{ id: string }>(
    `insert into picks (tipster_id, legs, total_odds, stake_units, locked_at, first_kickoff, commit_hash, salt)
     values ($1, $2, $3, 1, $4, $5, $6, $7) returning id`,
    [tipsterId, JSON.stringify(serializeLegs(legs)), locked.totalOdds, locked.lockedAt, locked.firstKickoff, locked.commitHash, locked.salt],
  );
  return row!.id;
}

const homeWins: ResultsProvider = {
  async legResult(leg) {
    if (leg.homeTeam === 'Broken') throw new Error('provider down');
    return 'won';
  },
  async closingOdds() {
    return 1.8;
  },
};

test('settles finished picks, reveals them and records a clean run', async () => {
  const id = await finishedPick((await createUser()).id, 'A');
  const out = await runSettlement(homeWins);
  assert.equal(out.settled, 1);
  assert.equal(out.failed, 0);

  const [pick] = await sql('select * from picks where id = $1', [id]);
  assert.equal(pick!.result, 'won');
  assert.equal(pick!.revealed, true);
  assert.equal(pick!.profit_units, 1);
  assert.ok(pick!.clv !== null);
  assert.ok(pick!.settled_at);
  assert.equal((await sql('select ok from job_runs'))[0]!.ok, true);
});

test('one failing pick does not stop the rest, and the run is recorded as failed', async () => {
  const tipster = (await createUser()).id;
  const broken = await finishedPick(tipster, 'Broken');
  const fine = await finishedPick(tipster, 'A');

  const out = await runSettlement(homeWins);
  assert.equal(out.settled, 1);
  assert.equal(out.failed, 1);
  assert.match(out.errors[0]!, /provider down/);

  const results = Object.fromEntries((await sql('select id, result from picks')).map((r) => [r.id, r.result]));
  assert.equal(results[fine], 'won');
  assert.equal(results[broken], 'pending');
  assert.equal((await sql('select ok from job_runs'))[0]!.ok, false);
});

test('a rejected database write is reported, not counted as settled', async () => {
  await finishedPick((await createUser()).id, 'A');
  await sql(`alter table picks add constraint block_settle check (result = 'pending')`);
  try {
    const out = await runSettlement(homeWins);
    assert.equal(out.settled, 0);
    assert.equal(out.failed, 1);
  } finally {
    await sql('alter table picks drop constraint block_settle');
  }
});

test('rows that can never settle automatically do not crowd out ones that can', async () => {
  const tipster = (await createUser()).id;
  await sql(
    `insert into picks (tipster_id, legs, total_odds, stake_units, locked_at, first_kickoff, commit_hash, salt)
     select $1, $2, 2, 1, now() - interval '9 days', now() - interval '8 days', 'h' || n, 's' from generate_series(1, 1050) n`,
    [tipster, JSON.stringify([{ eventId: 'x', homeTeam: 'Stuck', awayTeam: 'B', market: 'Corners', selection: 'Over', odds: 2, kickoff: new Date() }])],
  );
  const fine = await finishedPick(tipster, 'A');
  const out = await runSettlement({ legResult: async (leg) => (leg.homeTeam === 'Stuck' ? 'pending' : 'won') });
  assert.deepEqual([out.settled, out.pendingManual, out.failed], [1, 1050, 0]);
  assert.equal((await sql('select result from picks where id = $1', [fine]))[0]!.result, 'won');
});
