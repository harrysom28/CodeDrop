import { test, before, after, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { createApp } from '../src/app.js';
import { setMoneyPlayForTests, config } from '../src/config.js';
import { memoryCache, ResolverRegistry } from '../src/core/bookies/registry.js';
import { deleteAccount } from '../src/services/account.js';
import { settlePointsPlays } from '../src/services/points.js';
import { setPaystackForTests } from '../src/services/paystack.js';
import { clearDb, createUser, sql, startTestDb, stopTestDb } from './helpers/db.js';

/** A pretend Paystack that remembers transfers, as the real one does. */
const bank = { transfers: new Map<string, string>(), sent: 0, refuse: false, drop: false, charges: new Map<string, any>() };
const reply = (status: number, data?: unknown, message = '') => ({ status, json: async () => ({ status: status < 400, message, data }) });
async function paystack(url: string, init?: RequestInit) {
  const path = new URL(url).pathname;
  const body = init?.body ? JSON.parse(String(init.body)) : {};
  if (path === '/transaction/initialize') {
    bank.charges.set(body.reference, { reference: body.reference, status: 'abandoned', amount: body.amount, currency: body.currency, metadata: body.metadata });
    return reply(200, { authorization_url: 'https://checkout.paystack.test/x', reference: body.reference });
  }
  if (path.startsWith('/transaction/verify/')) {
    const c = bank.charges.get(path.split('/').pop()!);
    return c ? reply(200, c) : reply(404, undefined, 'Transaction reference not found');
  }
  if (path === '/bank') return reply(200, [{ name: 'Test Bank', code: '058' }]);
  if (path === '/bank/resolve') return reply(200, { account_name: 'ADA OBI' });
  if (path === '/transferrecipient') return reply(200, { recipient_code: 'RCP_1' });
  if (path.startsWith('/transfer/verify/')) {
    const id = path.split('/').pop()!;
    return bank.transfers.has(id) ? reply(200, { reference: id, status: bank.transfers.get(id) }) : reply(404, undefined, 'Transfer not found');
  }
  if (path === '/transfer') {
    if (bank.refuse) return reply(400, undefined, 'Your balance is not enough');
    if (bank.transfers.has(body.reference)) return reply(400, undefined, 'Duplicate reference');
    bank.transfers.set(body.reference, 'pending');
    bank.sent++;
    if (bank.drop) throw new Error('connection lost');
    return reply(200, { reference: body.reference, status: 'pending' });
  }
  throw new Error(`unexpected ${path}`);
}

before(startTestDb);
after(stopTestDb);
beforeEach(async () => {
  await clearDb();
  bank.transfers.clear();
  bank.charges.clear();
  Object.assign(bank, { sent: 0, refuse: false, drop: false });
  setMoneyPlayForTests(true);
  setPaystackForTests(paystack);
});
afterEach(() => {
  setMoneyPlayForTests(undefined);
  setPaystackForTests(undefined);
  config.ADMIN_USER_IDS.length = 0;
});

type Call = (method: string, path: string, as?: string, body?: unknown, headers?: Record<string, string>) => Promise<{ status: number; body: any }>;
async function withServer(fn: (call: Call) => Promise<void>) {
  const server = createApp({ registry: new ResolverRegistry([], memoryCache(), { minIntervalMs: 0 }) }).listen(0);
  try {
    await fn(async (method, path, as, body, headers) => {
      const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`, {
        method,
        headers: { 'content-type': 'application/json', ...(as ? { 'x-user-id': as } : {}), ...headers },
        body: body ? JSON.stringify(body) : undefined,
      });
      const text = await res.text();
      return { status: res.status, body: text.startsWith('{') ? JSON.parse(text) : text };
    });
  } finally {
    server.close();
  }
}
const webhook = (call: Call, event: unknown) =>
  call('POST', '/webhooks/paystack', undefined, event, {
    'x-paystack-signature': createHmac('sha512', config.PAYSTACK_WEBHOOK_SECRET ?? 'sk_test_fake').update(JSON.stringify(event)).digest('hex'),
  });

const wallet = async (account: string) => Number((await sql<{ b: string }>('select ledger_balance($1) as b', [account]))[0]!.b);
const of = (id: string) => wallet(`user:${id}`);
const fund = (id: string, n: number) => sql(`select ledger_transfer('platform:paystack', $1, $2, 'seed', 'deposit', $3, true)`, [`user:${id}`, n, `seed:${id}`]);
const points = async (id: string) => (await sql<{ balance: number }>('select balance from points_accounts where user_id = $1', [id]))[0]?.balance;
const HOME = { market: '1X2', selection: 'Home' };
async function fixture() {
  const options = JSON.stringify([{ ...HOME, label: 'Arsenal to win', odds: 2, chance: 0.5 }]);
  const [f] = await sql<{ id: string }>(
    `insert into fixtures (source_id, league, home_team, away_team, kickoff, options) values (gen_random_uuid()::text, 'L', 'Arsenal', 'Chelsea', now() + interval '3 hours', $1) returning id`, [options]);
  return f!.id;
}
const finish = (id: string, h: number, a: number) =>
  sql(`update fixtures set status = 'finished', home_goals = $2, away_goals = $3, kickoff = now() - interval '3 hours' where id = $1`, [id, h, a]);
/** Every naira that ever moved has a matching entry on the other side. */
const balanced = async () => assert.equal(Number((await sql<{ d: string }>('select coalesce(sum(credit - debit), 0) as d from ledger_entries'))[0]!.d), 0);

test('naira bets come out of the wallet and pay back into it, once, without touching points', async () => {
  const u = (await createUser()).id;
  await fund(u, 1000);
  const f = await fixture();
  const legs = [{ fixtureId: f, ...HOME }];
  await withServer(async (call) => {
    assert.deepEqual((await call('GET', '/me/points', u)).body, { currency: 'naira', balance: 1000, dailyReady: false });
    assert.equal((await call('POST', '/me/points/daily', u)).body.code, 'money_on', 'no free money');
    assert.equal((await call('POST', '/me/wagers', u, { legs, stake: 1500, odds: 2 })).body.code, 'not_enough_money');
    const both = await Promise.all([1, 2].map(() => call('POST', '/me/wagers', u, { legs, stake: 600, odds: 2 })));
    assert.deepEqual(both.map((r) => r.status).sort(), [201, 409], 'the same money is never staked twice');
    assert.deepEqual([await of(u), await wallet('platform:bets')], [400, 600]);
    await finish(f, 1, 0);
    await settlePointsPlays();
    await settlePointsPlays();
    assert.deepEqual([await of(u), await wallet('platform:bets')], [1600, -600]);
    assert.equal(await points(u), undefined);
    assert.equal((await call('GET', '/me/wagers', u)).body.wagers[0].currency, 'naira');
  });
  await balanced();
});

test('a bet settles in the currency it was placed in, whatever the setting is by then', async () => {
  const u = (await createUser()).id;
  await fund(u, 100);
  const f = await fixture();
  await withServer(async (call) => {
    setMoneyPlayForTests(false);
    await call('POST', '/me/wagers', u, { legs: [{ fixtureId: f, ...HOME }], stake: 100, odds: 2 });
    const open = (await call('POST', '/challenges', u, { fixtureId: f, ...HOME, stake: 100 })).body.id;
    setMoneyPlayForTests(true);
    const other = (await createUser()).id;
    await fund(other, 1000);
    assert.equal((await call('GET', '/challenges', other)).body.items.length, 0);
    assert.equal((await call('POST', `/challenges/${open}/accept`, other)).body.code, 'challenge_taken');
    await finish(f, 1, 0);
    await settlePointsPlays();
    assert.deepEqual([await points(u), await of(u)], [1100, 100], 'points never become naira');
  });
});

test('challenge pots are kept apart and go whole to the winner, or back to both', async () => {
  const [ada, obi] = [(await createUser()).id, (await createUser()).id];
  await fund(ada, 500);
  await fund(obi, 500);
  const [won, off] = [await fixture(), await fixture()];
  await withServer(async (call) => {
    for (const f of [won, off]) {
      const { id } = (await call('POST', '/challenges', ada, { fixtureId: f, ...HOME, stake: 200 })).body;
      assert.equal((await call('POST', `/challenges/${id}/accept`, obi)).status, 200);
    }
    assert.deepEqual([await of(ada), await of(obi), await wallet('platform:challenges')], [100, 100, 800]);
    await finish(won, 2, 0);
    await sql(`update fixtures set status = 'void' where id = $1`, [off]);
    await settlePointsPlays();
    assert.deepEqual([await of(ada), await of(obi), await wallet('platform:challenges'), await wallet('platform:bets')], [700, 300, 0, 0]);
  });
  await balanced();
});

test('the weekly stake limit counts naira bets, and a break stops deposits but not withdrawals', async () => {
  const u = (await createUser({ id_verified: true })).id;
  await fund(u, 5000);
  const legs = [{ fixtureId: await fixture(), ...HOME }];
  await sql(`select set_play_limit($1, 'weekly_stake', 1000)`, [u]);
  await withServer(async (call) => {
    assert.equal((await call('POST', '/me/wagers', u, { legs, stake: 800, odds: 2 })).status, 201);
    assert.equal((await call('POST', '/me/wagers', u, { legs, stake: 300, odds: 2 })).body.code, 'stake_limit');
    assert.equal(await of(u), 4200);
    await sql(`update users set break_until = now() + interval '1 day' where id = $1`, [u]);
    assert.equal((await call('POST', '/me/wallet/deposit', u, { amountNaira: 500 })).body.code, 'on_break');
    assert.equal((await call('POST', '/me/wallet/withdraw', u, { amountNaira: 500, accountNumber: '0123456789', bankCode: '058' })).status, 201);
  });
});

test('a payment is credited once, to whoever made it, and only when it really succeeded in naira', async () => {
  const [u, thief] = [(await createUser({ email: 'ada@example.com' })).id, (await createUser()).id];
  await withServer(async (call) => {
    const started = (await call('POST', '/me/wallet/deposit', u, { amountNaira: 2500 })).body;
    assert.match(started.url, /^https:/);
    const confirm = (as: string) => call('POST', `/me/wallet/deposit/${started.reference}/confirm`, as);
    assert.deepEqual((await confirm(u)).body, { paid: false, balance: 0 });
    const charge = bank.charges.get(started.reference);
    charge.status = 'success';
    assert.equal((await confirm(thief)).status, 404);
    const at = await Promise.all([confirm(u), webhook(call, { event: 'charge.success', data: charge })]);
    assert.deepEqual(at.map((r) => r.status), [200, 200], 'both arriving together is fine');
    assert.deepEqual((await confirm(u)).body, { paid: true, balance: 2500 });
    await webhook(call, { event: 'charge.success', data: { ...charge, reference: 'other', currency: 'USD' } });
    assert.equal((await call('POST', '/webhooks/paystack', undefined, { event: 'charge.success', data: { ...charge, reference: 'forged' } }, { 'x-paystack-signature': 'no' })).status, 401);
    assert.deepEqual([await of(u), await of(thief)], [2500, 0]);
    assert.equal((await call('POST', '/me/wallet/deposit', u, { amountNaira: 50 })).status, 400);
  });
  await balanced();
});

test('withdrawals need ID, hold the money, and leave only when an admin approves', async () => {
  const [u, admin] = [(await createUser()).id, (await createUser()).id];
  config.ADMIN_USER_IDS.push(admin);
  await fund(u, 3000);
  const ask = { amountNaira: 1000, accountNumber: '0123456789', bankCode: '058' };
  await withServer(async (call) => {
    const withdraw = (body = ask) => call('POST', '/me/wallet/withdraw', u, body);
    assert.equal((await withdraw()).body.code, 'id_required');
    await sql('update users set id_verified = true where id = $1', [u]);
    assert.equal((await withdraw({ ...ask, amountNaira: 4000 })).body.code, 'not_enough_money');
    const [paid, refused, failed] = [(await withdraw()).body.id, (await withdraw()).body.id, (await withdraw()).body.id];
    assert.deepEqual([await of(u), bank.sent], [0, 0]);
    assert.ok(!JSON.stringify(await sql('select * from withdrawals')).includes(ask.accountNumber), 'the full account number is not kept');
    const act = (id: string, what: string, as = admin) => call('POST', `/admin/withdrawals/${id}/${what}`, as);
    assert.equal((await act(paid, 'approve', u)).status, 403);

    assert.equal((await act(paid, 'approve')).body.status, 'sending');
    assert.equal((await act(paid, 'reject')).status, 409, 'too late to refuse');
    for (let i = 0; i < 2; i++) await webhook(call, { event: 'transfer.success', data: { reference: paid, status: 'success' } });
    assert.equal((await act(refused, 'reject')).body.status, 'refunded');
    assert.equal((await act(refused, 'approve')).status, 409);
    await act(failed, 'approve');
    for (let i = 0; i < 2; i++) await webhook(call, { event: 'transfer.failed', data: { reference: failed, status: 'failed' } });
    assert.deepEqual([await of(u), await wallet('platform:withdrawals'), bank.sent], [2000, 0, 2]);
    assert.deepEqual((await call('GET', '/me/wallet', u)).body.withdrawals.map((w: any) => w.status).sort(), ['paid', 'refunded', 'refunded']);
    await webhook(call, { event: 'transfer.reversed', data: { reference: paid, status: 'reversed' } });
    assert.equal(await of(u), 3000, 'the bank sent it back');
  });
  await balanced();
});

test('a lost answer from Paystack never sends twice or refunds money that went out', async () => {
  const [u, admin] = [(await createUser({ id_verified: true })).id, (await createUser()).id];
  config.ADMIN_USER_IDS.push(admin);
  await fund(u, 2000);
  await withServer(async (call) => {
    const { id } = (await call('POST', '/me/wallet/withdraw', u, { amountNaira: 1000, accountNumber: '0123456789', bankCode: '058' })).body;
    const act = (what: string) => call('POST', `/admin/withdrawals/${id}/${what}`, admin);
    bank.refuse = true;
    assert.equal((await act('approve')).body.code, 'transfer_refused');
    assert.equal((await call('GET', '/admin/withdrawals', admin)).body.items[0].status, 'pending', 'nothing was sent, so it can be retried or refused');
    Object.assign(bank, { refuse: false, drop: true });
    assert.equal((await act('approve')).status, 500);
    assert.equal((await act('reject')).status, 409);
    bank.transfers.set(id, 'success');
    assert.equal((await act('approve')).body.status, 'paid');
    assert.deepEqual([bank.sent, await of(u)], [1, 1000]);
  });
});

test('an account with naira in play cannot be deleted, and points alone never block it', async () => {
  const u = (await createUser()).id;
  await fund(u, 100);
  const f = await fixture();
  await withServer(async (call) => {
    await call('POST', '/me/wagers', u, { legs: [{ fixtureId: f, ...HOME }], stake: 100, odds: 2 });
    await assert.rejects(deleteAccount(u), /naira bets/);
    await finish(f, 0, 1);
    await settlePointsPlays();
    await deleteAccount(u);
  });
});

test('with naira off, nothing can be deposited, withdrawn or staked, but a late payment still arrives', async () => {
  setMoneyPlayForTests(false);
  const u = (await createUser({ id_verified: true, email: 'a@example.com' })).id;
  await fund(u, 1000);
  await withServer(async (call) => {
    for (const [path, body] of [['deposit', { amountNaira: 500 }], ['withdraw', { amountNaira: 500, accountNumber: '0123456789', bankCode: '058' }]] as const) {
      assert.equal((await call('POST', `/me/wallet/${path}`, u, body)).body.code, 'money_off');
    }
    assert.equal((await call('GET', '/me/wallet/banks', u)).body.code, 'money_off');
    await call('POST', '/me/wagers', u, { legs: [{ fixtureId: await fixture(), ...HOME }], stake: 100, odds: 2 });
    assert.deepEqual([await of(u), await points(u)], [1000, 900]);
    await webhook(call, { event: 'charge.success', data: { reference: 'late', status: 'success', amount: 50_000, currency: 'NGN', metadata: { userId: u } } });
    assert.equal(await of(u), 1500);
  });
});
