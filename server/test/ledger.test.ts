import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { config } from '../src/config.js';
import { balanceOf, escrowAccount, postEntry, tipsterAccount, transfer, userAccount } from '../src/services/ledger.js';
import { settleEscrowMonth } from '../src/services/subscriptions.js';
import { clearDb, createUser, sql, startTestDb, stopTestDb } from './helpers/db.js';

before(startTestDb);
after(stopTestDb);
beforeEach(clearDb);

const AFTER_PERIOD = new Date('2026-10-01');
const FEE = Math.floor((10_000 * config.PLATFORM_FEE_BPS) / 10_000);

/** A ₦10,000 September subscription sitting in escrow, with one settled pick in the month. */
async function fundedEscrow(profitUnits: number) {
  const subscriber = (await createUser()).id;
  const tipster = (await createUser({ id_verified: true })).id;
  await postEntry({ account: 'platform:paystack', debit: 10_000, ref: 'fund' });
  await postEntry({ account: userAccount(subscriber), credit: 10_000, ref: 'fund' });
  const [sub] = await sql<{ id: string }>(
    `insert into subscriptions (subscriber_id, tipster_id, amount_naira, period_start, period_end)
     values ($1, $2, 10000, '2026-09-01', '2026-09-30') returning id`,
    [subscriber, tipster],
  );
  await transfer({ from: userAccount(subscriber), to: escrowAccount(sub!.id), amount: 10_000, ref: `subscribe:${sub!.id}` });
  await sql(
    `insert into picks (tipster_id, legs, total_odds, stake_units, locked_at, first_kickoff, commit_hash, salt, result, profit_units, settled_at)
     values ($1, '[]', 2, 1, '2026-09-09', '2026-09-10', $2, 's', $3, $4, '2026-09-11')`,
    [tipster, randomUUID(), profitUnits > 0 ? 'won' : 'lost', profitUnits],
  );
  return { subscriber, tipster, subId: sub!.id };
}

test('double-entry transfer moves balance and refuses an overdraft', async () => {
  const account = userAccount(randomUUID());
  await postEntry({ account: 'platform:paystack', debit: 5000, ref: 't1' });
  await postEntry({ account, credit: 5000, ref: 't1' });
  assert.equal(await balanceOf(account), 5000);
  await transfer({ from: account, to: 'platform:fees', amount: 1000, ref: 'fee' });
  assert.equal(await balanceOf(account), 4000);
  assert.equal(await balanceOf('platform:fees'), 1000);
  await assert.rejects(transfer({ from: account, to: 'platform:fees', amount: 4001, ref: 'fee2' }), /Insufficient balance/);
});

test('escrow: a winning month releases to the tipster minus the fee', async () => {
  const { tipster, subId } = await fundedEscrow(5);
  const out = await settleEscrowMonth(subId, AFTER_PERIOD);
  assert.deepEqual(out, { status: 'released', profit: 5, amount: 10_000 });
  assert.equal(await balanceOf(tipsterAccount(tipster)), 10_000 - FEE);
  assert.equal(await balanceOf('platform:fees'), FEE);
  assert.equal(await balanceOf(escrowAccount(subId)), 0);
});

test('escrow: a losing month refunds half', async () => {
  const { subscriber, tipster, subId } = await fundedEscrow(-3);
  const out = await settleEscrowMonth(subId, AFTER_PERIOD);
  assert.equal(out.status, 'partial_refund');
  assert.equal(await balanceOf(userAccount(subscriber)), 5000);
  assert.equal(await balanceOf(tipsterAccount(tipster)), 5000 - FEE / 2);
  assert.equal(await balanceOf(escrowAccount(subId)), 0);
});

test('escrow: a failure partway moves nothing, and the retry pays the right amounts', async () => {
  const { tipster, subId } = await fundedEscrow(5);
  await sql(`alter table ledger_entries add constraint block_fees check (account <> 'platform:fees')`);
  try {
    await assert.rejects(settleEscrowMonth(subId, AFTER_PERIOD), /block_fees/);
  } finally {
    await sql('alter table ledger_entries drop constraint block_fees');
  }
  assert.equal(await balanceOf(escrowAccount(subId)), 10_000);
  assert.equal(await balanceOf(tipsterAccount(tipster)), 0);

  await settleEscrowMonth(subId, AFTER_PERIOD);
  assert.equal(await balanceOf(tipsterAccount(tipster)), 10_000 - FEE);
  assert.equal(await balanceOf('platform:fees'), FEE);
});

test('escrow: two workers at once pay out once', async () => {
  const { tipster, subId } = await fundedEscrow(5);
  const runs = await Promise.allSettled([settleEscrowMonth(subId, AFTER_PERIOD), settleEscrowMonth(subId, AFTER_PERIOD)]);
  assert.equal(runs.filter((r) => r.status === 'fulfilled').length, 1);
  assert.equal(await balanceOf(tipsterAccount(tipster)), 10_000 - FEE);
});

test('escrow: an unfinished period is refused', async () => {
  const { subId } = await fundedEscrow(5);
  await assert.rejects(settleEscrowMonth(subId, new Date('2026-09-15')), /Period not finished/);
});
