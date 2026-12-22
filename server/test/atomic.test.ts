import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { createApp } from '../src/app.js';
import { memoryCache, ResolverRegistry } from '../src/core/bookies/registry.js';
import { reportMessage } from '../src/services/rooms.js';
import { clearDb, createUser, sql, sqlAs, startTestDb, stopTestDb } from './helpers/db.js';

before(startTestDb);
after(stopTestDb);
beforeEach(clearDb);

async function openPick(tipsterId: string, kickoffSql = `now() + interval '1 day'`) {
  const [row] = await sql<{ id: string }>(
    `insert into picks (tipster_id, bookie, code, legs, total_odds, stake_units, locked_at, first_kickoff, commit_hash, salt)
     values ($1, 'sportybet', 'ABC123', '[{"eventId":"e"}]', 2, 1, now(), ${kickoffSql}, $2, 's') returning id`,
    [tipsterId, randomUUID()],
  );
  return row!.id;
}

test('simultaneous copies are all counted; a stake also tracks a bet; started picks are closed', async () => {
  const server = createApp({ registry: new ResolverRegistry([], memoryCache(), { minIntervalMs: 0 }) }).listen(0);
  try {
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const user = (await createUser()).id;
    const tipster = (await createUser()).id;
    const copy = (id: string, body: object = {}) =>
      fetch(`${base}/picks/${id}/copy`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-user-id': user },
        body: JSON.stringify({ bookie: 'sportybet', ...body }),
      });

    const id = await openPick(tipster);
    const all = await Promise.all(Array.from({ length: 8 }, () => copy(id)));
    assert.ok(all.every((r) => r.status === 200));
    const staked = (await (await copy(id, { stakeNaira: 500 })).json()) as { copyCount: number; betId: string };
    assert.equal(staked.copyCount, 9);
    assert.equal((await sql('select count(*)::int as n from copies'))[0]!.n, 9);
    const [bet] = await sql('select * from user_bets');
    assert.equal(bet!.id, staked.betId);
    assert.equal(bet!.code, 'ABC123');
    assert.equal(Number(bet!.stake_naira), 500);

    assert.equal((await copy(await openPick(tipster, `now() - interval '1 minute'`))).status, 409);
  } finally {
    server.close();
  }
});

test('a message hidden by reports is announced by id only; its text stays private', async () => {
  const author = (await createUser()).id;
  const [room] = await sql<{ id: string }>(`insert into rooms (kind, key, title) values ('club', 'x', 'X') returning id`);
  const [msg] = await sql<{ id: string }>(
    `insert into room_messages (room_id, user_id, text) values ($1, $2, 'bad') returning id`,
    [room!.id, author],
  );
  for (let i = 1; i <= 5; i++) {
    const out = await reportMessage(msg!.id, (await createUser()).id);
    assert.equal(out.hidden, i === 5);
    assert.equal((await sqlAs('anon', 'select id from room_messages')).length, i === 5 ? 0 : 1);
  }
  const removals = await sqlAs('anon', 'select message_id, room_id from room_message_removals');
  assert.deepEqual(removals, [{ message_id: msg!.id, room_id: room!.id }]);
});

test('public clients cannot read private tables or call server functions', async () => {
  for (const table of ['users', 'picks', 'ledger_entries', 'subscriptions', 'user_bets']) {
    await assert.rejects(sqlAs('anon', `select 1 from ${table}`), /permission denied/);
    await assert.rejects(sqlAs('authenticated', `select 1 from ${table}`), /permission denied/);
  }
  await assert.rejects(
    sqlAs('authenticated', `select * from settle_escrow(gen_random_uuid(), now(), 0)`),
    /permission denied/,
  );
});
