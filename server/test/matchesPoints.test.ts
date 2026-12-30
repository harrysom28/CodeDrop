import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { createApp } from '../src/app.js';
import { memoryCache, ResolverRegistry } from '../src/core/bookies/registry.js';
import { refreshMatches, settleMatches } from '../src/jobs/matches.js';
import { apiFootballFeed } from '../src/services/results/matchFeed.js';
import { opponentStake } from '../src/services/points.js';
import { clearDb, createAuthUser, createUser, sql, sqlAs, startTestDb, stopTestDb } from './helpers/db.js';
import { deleteAccount } from '../src/services/account.js';

before(startTestDb);
after(stopTestDb);
beforeEach(clearDb);

const HOUR = 3600_000;
const now = () => Date.now();

/** A tiny API-Football: one league, with games that tests can finish or move. */
function fakeApi() {
  const TEAMS = ['Arsenal', 'Chelsea', 'Everton', 'Leeds', 'Fulham', 'Brighton'];
  const row = (id: number, home: string, away: string, at: number, status = 'NS', score?: [number, number], half?: [number, number]) => ({
    fixture: { id, timestamp: Math.round(at / 1000), status: { short: status } },
    league: { name: 'Premier League', country: 'England' },
    teams: { home: { name: home }, away: { name: away } },
    goals: { home: score?.[0] ?? null, away: score?.[1] ?? null },
    score: { halftime: { home: half?.[0] ?? null, away: half?.[1] ?? null }, fulltime: { home: score?.[0] ?? null, away: score?.[1] ?? null } },
  });
  const past = Array.from({ length: 30 }, (_, i) =>
    row(1000 + i, TEAMS[i % 6]!, TEAMS[(i + 1 + (i % 4)) % 6]!, now() - (i + 2) * 48 * HOUR, 'FT', [i % 3, i % 2]),
  );
  const games = [row(1, 'Arsenal', 'Chelsea', now() + 5 * HOUR), row(2, 'Everton', 'Leeds', now() + 6 * HOUR), row(3, 'Fulham', 'Brighton', now() + 7 * HOUR)];
  const calls: string[] = [];
  let down = false;
  const odds = (id: number, home: string) => ({
    fixture: { id },
    bookmakers: [
      { bets: [{ id: 1, values: [{ value: 'Home', odd: home }, { value: 'Draw', odd: '4.00' }, { value: 'Away', odd: '6.00' }] }] },
      {
        bets: [
          { id: 5, values: [{ value: 'Over 2.5', odd: '1.90' }, { value: 'Under 2.5', odd: '1.90' }] },
          { id: 8, values: [{ value: 'Yes', odd: '1.80' }, { value: 'No', odd: '2.00' }] },
          { id: 13, values: [{ value: 'Home', odd: '2.20' }, { value: 'Draw', odd: '2.30' }, { value: 'Away', odd: '6.00' }] },
          { id: 7, values: ['Home', 'Draw', 'Away'].flatMap((a) => ['Home', 'Draw', 'Away'].map((b) => ({ value: `${a}/${b}`, odd: '7.00' }))) },
        ],
      },
    ],
  });
  const feed = apiFootballFeed({
    apiKey: 'k',
    leagues: [39],
    fetchFn: async (url) => {
      calls.push(url);
      const q = new URL(url).searchParams;
      let response: unknown[] = [];
      if (url.includes('/leagues')) response = [{ seasons: [{ year: 2027, current: true }] }];
      else if (url.includes('/odds')) response = q.get('page') === '1' ? [odds(1, '1.50')] : [odds(2, '1.60')];
      else if (q.get('ids')) response = games.filter((g) => q.get('ids')!.split('-').includes(String(g.fixture.id)));
      else if (q.get('season') === '2027') response = [...past, ...games];
      return { ok: true, status: 200, json: async () => (down ? { errors: { requests: 'limit reached' } } : { response, paging: { total: 2 } }) };
    },
  });
  return {
    feed,
    calls,
    fail: (v: boolean) => (down = v),
    finish: (i: number, h: number, a: number, half?: [number, number]) => Object.assign(games[i]!, row(i + 1, games[i]!.teams.home.name, games[i]!.teams.away.name, games[i]!.fixture.timestamp * 1000, 'FT', [h, a], half)),
    postpone: (i: number) => (games[i]!.fixture.status.short = 'PST'),
    move: (i: number, at: number) => (games[i]!.fixture.timestamp = Math.round(at / 1000)),
  };
}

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

const idOf = async (n: number) => (await sql<{ id: string }>('select id from fixtures where source_id = $1', [`af:${n}`]))[0]!.id;
const balance = async (id: string) => (await sql<{ balance: number }>('select balance from points_accounts where user_id = $1', [id]))[0]?.balance;
/** Kickoffs move into the past so the games are due. */
const playGames = () => sql(`update fixtures set kickoff = kickoff - interval '12 hours'`);
const HOME = { market: '1X2', selection: 'Home' };

test('the agent saves real upcoming games with odds, form and one pick each', async () => {
  const api = fakeApi();
  assert.deepEqual(await refreshMatches(api.feed), { saved: 3, failed: 0, errors: [] });
  assert.ok(api.calls.some((c) => c.includes('page=2')), 'reads every page of odds');
  assert.equal(api.calls.filter((c) => c.includes('/leagues')).length, 1, 'asks for the season once');
  assert.ok(api.calls.filter((c) => c.includes('/odds')).every((c) => c.includes('season=2027')), "uses the league's own season year");
  await withServer(async (call) => {
    const { body } = await call('GET', '/matches');
    assert.deepEqual(body.items.map((m: any) => [m.homeTeam, m.pricedByBookies]), [['Arsenal', true], ['Everton', true], ['Fulham', false]]);
    assert.ok(body.items.every((m: any) => m.pick.chance > 0 && m.pick.odds >= 1.2));
    const detail = (await call('GET', `/matches/${body.items[0].id}`)).body;
    assert.equal(detail.form.home.length, 5);
    assert.match(detail.facts[0], /^Arsenal won \d, drew \d and lost \d of their last 5\.$/);
    const { slip } = (await call('GET', '/matches/slip?games=3')).body;
    assert.equal(slip.legs.length, 3);
    assert.equal((await call('GET', '/matches/slip?games=5')).body.slip, null);
  });
});

test('one failing refresh is reported and leaves the saved games alone', async () => {
  const api = fakeApi();
  await refreshMatches(api.feed);
  api.fail(true);
  assert.equal((await refreshMatches(api.feed)).failed, 1);
  assert.equal((await sql('select 1 from fixtures')).length, 3);
});

test('match pages count what public slips picked, and never reveal subscriber-only picks', async () => {
  await refreshMatches(fakeApi().feed);
  const [f] = await sql<{ id: string; kickoff: Date }>(`select id, kickoff from fixtures where source_id = 'af:1'`);
  const tipster = await createUser();
  const legs = (selection: string) => JSON.stringify([{ eventId: 'e', homeTeam: 'Arsenal FC', awayTeam: 'Chelsea', market: '1X2', selection, odds: 1.5, kickoff: f!.kickoff }]);
  await sql(`insert into spotted_slips (slip_key, bookie, code, legs, total_odds, first_kickoff, first_sighting) values ('k','sportybet','S1',$1,1.5,$2,'{}')`, [legs('1'), f!.kickoff]);
  for (const [vis, sel] of [['public', 'Home'], ['vip', 'Away']]) {
    await sql(`insert into picks (tipster_id, legs, total_odds, stake_units, locked_at, first_kickoff, commit_hash, salt, visibility) values ($1,$2,1.5,1,now(),$3,$4,'s',$4)`, [tipster.id, legs(sel!), f!.kickoff, vis]);
  }
  await withServer(async (call) => {
    const { tipsters } = (await call('GET', `/matches/${f!.id}`)).body;
    assert.deepEqual(tipsters, { slips: 2, top: [{ label: 'Arsenal to win', count: 2 }] });
  });
});

test('points: a welcome once, a daily top-up once a day, and nothing for signed-out people', async () => {
  const u = (await createUser()).id;
  await withServer(async (call) => {
    assert.deepEqual((await call('GET', '/me/points', u)).body, { currency: 'points', balance: 1000, dailyReady: true });
    await Promise.all([1, 2, 3].map(() => call('POST', '/me/points/daily', u)));
    assert.deepEqual((await call('GET', '/me/points', u)).body, { currency: 'points', balance: 1100, dailyReady: false });
    assert.equal((await call('GET', '/me/points')).status, 401);
  });
  await assert.rejects(sqlAs('authenticated', 'select * from points_accounts'), /permission denied/);
  await assert.rejects(sqlAs('authenticated', `select points_apply('${u}', 5000, 'daily', 'x')`), /permission denied/);
});

test('house bets use our own odds, take the stake at once and pay exactly once', async () => {
  const api = fakeApi();
  await refreshMatches(api.feed);
  const [a, b] = [(await createUser()).id, (await createUser()).id];
  const legs = [{ fixtureId: await idOf(1), ...HOME }, { fixtureId: await idOf(2), ...HOME }];
  await withServer(async (call) => {
    assert.equal((await call('POST', '/me/wagers', a, { legs, stake: 100, odds: 9 })).body.code, 'odds_changed');
    assert.equal((await call('POST', '/me/wagers', a, { legs: [legs[0], legs[0]], stake: 100, odds: 1 })).status, 400);
    assert.equal((await call('POST', '/me/wagers', a, { legs, stake: 2000, odds: 1 })).body.code, 'not_enough_points');
    assert.equal(await balance(a), undefined, 'a refused bet changes nothing');
    const placed = await call('POST', '/me/wagers', a, { legs, stake: 100, odds: 2.4 });
    assert.deepEqual([placed.status, placed.body.odds, placed.body.toReturn], [201, 2.4, 240]);
    await call('POST', '/me/wagers', b, { legs: [{ ...legs[0], selection: 'Away' }], stake: 50, odds: 6 });
    assert.equal(await balance(a), 900);

    await playGames();
    assert.equal((await call('POST', '/me/wagers', a, { legs, stake: 100, odds: 1 })).body.code, 'game_started');
    api.finish(0, 2, 0);
    await settleMatches(api.feed);
    assert.deepEqual([await balance(a), await balance(b)], [900, 950], 'one game still to finish');
    api.finish(1, 1, 0);
    await settleMatches(api.feed);
    await settleMatches(api.feed);
    assert.deepEqual([await balance(a), await balance(b)], [1140, 950]);
    const mine = (await call('GET', '/me/wagers', a)).body;
    assert.deepEqual([mine.wagers[0].result, mine.wagers[0].payout], ['won', 240]);
    const { record } = (await call('GET', '/matches')).body;
    assert.equal(record.settled, 2);
  });
});

test('two bets at once cannot spend the same points', async () => {
  await refreshMatches(fakeApi().feed);
  const u = (await createUser()).id;
  const legs = [{ fixtureId: await idOf(1), ...HOME }];
  await withServer(async (call) => {
    const out = await Promise.all([1, 2, 3].map(() => call('POST', '/me/wagers', u, { legs, stake: 600, odds: 1.5 })));
    assert.deepEqual(out.map((r) => r.status).sort(), [201, 409, 409]);
    assert.equal(await balance(u), 400);
  });
});

test('fair challenge stakes put more on the likelier side', () => {
  assert.equal(opponentStake(100, 0.5), 100);
  assert.equal(opponentStake(100, 0.8), 25);
  assert.equal(opponentStake(100, 0.2), 400);
});

test('a challenge can be taken once, never by its creator, and the winner gets the whole pot', async () => {
  const api = fakeApi();
  await refreshMatches(api.feed);
  const [ada, tunde, kc] = [(await createUser({ handle: 'ada' })).id, (await createUser({ handle: 'tunde' })).id, (await createUser()).id];
  await withServer(async (call) => {
    const made = (await call('POST', '/challenges', ada, { fixtureId: await idOf(1), ...HOME, stake: 100 })).body;
    assert.equal((await call('POST', `/challenges/${made.id}/accept`, ada)).body.code, 'own_challenge');
    const [first, second] = await Promise.all([tunde, kc].map((u) => call('POST', `/challenges/${made.id}/accept`, u)));
    assert.deepEqual([first!.status, second!.status].sort(), [200, 409]);
    const taker = first!.status === 200 ? tunde : kc;
    assert.equal((await call('POST', `/challenges/${made.id}/cancel`, ada)).status, 409, 'no backing out once taken');
    assert.equal((await sql(`select 1 from notifications where user_id = $1 and type = 'challenge'`, [ada])).length, 1);

    await playGames();
    api.finish(0, 0, 0);
    await settleMatches(api.feed);
    await settleMatches(api.feed);
    assert.equal(await balance(ada), 900);
    assert.equal(await balance(taker), 1000 + 100, 'a draw means Arsenal did not win');
    assert.equal((await call('GET', '/me/wagers', ada)).body.challenges[0].result, 'lost');
    assert.equal((await call('GET', '/me/wagers', taker)).body.challenges[0].result, 'won');
  });
});

test('untaken challenges, withdrawn ones and called-off games give the points back', async () => {
  const api = fakeApi();
  await refreshMatches(api.feed);
  const [ada, tunde] = [(await createUser()).id, (await createUser()).id];
  await withServer(async (call) => {
    const make = async (n: number) => (await call('POST', '/challenges', ada, { fixtureId: await idOf(n), ...HOME, stake: 100 })).body.id;
    const [withdrawn, untaken, taken] = [await make(1), await make(1), await make(2)];
    await call('POST', `/challenges/${taken}/accept`, tunde);
    const bet = await call('POST', '/me/wagers', tunde, { legs: [{ fixtureId: await idOf(2), ...HOME }], stake: 50, odds: 1.6 });
    assert.equal(bet.status, 201);
    assert.equal((await call('POST', `/challenges/${withdrawn}/cancel`, tunde)).status, 409, "not someone else's to withdraw");
    assert.equal((await call('POST', `/challenges/${withdrawn}/cancel`, ada)).status, 200);
    assert.equal(await balance(ada), 800);

    api.postpone(1);
    await playGames();
    await settleMatches(api.feed);
    assert.equal(await balance(ada), 900, `${untaken} came back at kickoff; the postponed game waits`);
    await sql(`update fixtures set kickoff = kickoff - interval '3 days' where source_id = 'af:2'`);
    await settleMatches(api.feed);
    assert.deepEqual([await balance(ada), await balance(tunde)], [1000, 1000]);
  });
});

test('a game moved by days is void on the old date and listed again on the new one', async () => {
  const api = fakeApi();
  await refreshMatches(api.feed);
  const u = (await createUser()).id;
  const old = await idOf(1);
  await withServer(async (call) => {
    await call('POST', '/me/wagers', u, { legs: [{ fixtureId: old, ...HOME }], stake: 100, odds: 1.5 });
    api.move(0, now() + 5 * 24 * HOUR);
    await refreshMatches(api.feed);
    assert.notEqual(await idOf(1), old);
    await settleMatches(api.feed);
    assert.equal(await balance(u), 1000);
  });
});

test('a break blocks every points game but not collecting what you already won', async () => {
  const api = fakeApi();
  await refreshMatches(api.feed);
  const u = (await createUser()).id;
  const legs = [{ fixtureId: await idOf(1), ...HOME }];
  await withServer(async (call) => {
    await call('POST', '/me/wagers', u, { legs, stake: 100, odds: 1.5 });
    await sql(`update users set break_until = now() + interval '1 day' where id = $1`, [u]);
    for (const [method, path] of [['GET', '/matches'], ['POST', '/me/wagers'], ['POST', '/me/points/daily'], ['GET', '/challenges'], ['POST', '/challenges']] as const) {
      assert.equal((await call(method, path, u, method === 'POST' ? {} : undefined)).body.code, 'on_break', `${method} ${path}`);
    }
    assert.equal((await call('GET', '/me/wagers', u)).status, 200);
    await playGames();
    api.finish(0, 1, 0);
    await settleMatches(api.feed);
    assert.equal(await balance(u), 1050);
  });
});

test('deleting an account removes its points and bets, and an opponent can still win', async () => {
  const api = fakeApi();
  await refreshMatches(api.feed);
  const auth = await createAuthUser();
  const [gone, stays] = [(await createUser({ auth_uid: auth })).id, (await createUser()).id];
  await withServer(async (call) => {
    const taken = (await call('POST', '/challenges', gone, { fixtureId: await idOf(1), ...HOME, stake: 100 })).body;
    await call('POST', '/challenges', gone, { fixtureId: await idOf(2), ...HOME, stake: 100 });
    await call('POST', `/challenges/${taken.id}/accept`, stays);
    await deleteAccount(gone);
    assert.equal((await call('GET', '/challenges', stays)).body.items.length, 0);
    await playGames();
    api.finish(0, 0, 1);
    await settleMatches(api.feed);
    assert.equal(await balance(stays), 1100);
    assert.equal(await balance(gone), undefined);
  });
});

test('only admins see what people play on', async () => {
  await refreshMatches(fakeApi().feed);
  const u = (await createUser()).id;
  await withServer(async (call) => {
    await call('POST', '/me/wagers', u, { legs: [{ fixtureId: await idOf(1), ...HOME }], stake: 100, odds: 1.5 });
    assert.equal((await call('GET', '/admin/points', u)).status, 403);
  });
  const [row] = await sql<{ out: any }>('select points_insights(30) as out');
  assert.deepEqual([row!.out.players, row!.out.houseBets, row!.out.markets, row!.out.leagues], [1, 1, { '1X2': 1 }, { 'Premier League': 1 }]);
});

test('a challenge for one person is seen, taken or declined only by them', async () => {
  const api = fakeApi();
  await refreshMatches(api.feed);
  const [ada, obi, kachi] = await Promise.all(['ada', 'obi', 'kachi'].map(async (handle) => (await createUser({ handle })).id));
  const [room] = await sql(`insert into rooms (kind, key, title, slow_mode_ms) values ('club', 'x', 'X', 0) returning id`);
  await withServer(async (call) => {
    const said = (await call('POST', `/rooms/${room!.id}/messages`, obi, { text: 'Arsenal are finished' })).body.id;
    const make = async (as = ada) => call('POST', '/challenges', as, { fixtureId: await idOf(1), ...HOME, stake: 100, toMessageId: said });
    assert.equal((await make(obi)).status, 400, 'not yourself');
    const first = (await make()).body.id;

    const [told] = await sql(`select title, data from notifications where user_id = $1`, [obi]);
    assert.deepEqual([told!.title, told!.data], ['@ada challenged you', { challengeId: first }]);
    const list = async (as?: string) => (await call('GET', '/challenges', as)).body.items;
    assert.deepEqual([(await list(obi))[0].forMe, (await list(ada))[0].invited], [true, 'obi']);
    assert.deepEqual([await list(kachi), await list()], [[], []]);
    for (const as of [kachi, undefined]) assert.equal((await call('GET', `/challenges/${first}`, as)).status, 404);
    assert.equal((await call('POST', `/challenges/${first}/accept`, kachi)).body.code, 'not_invited');
    assert.equal((await call('POST', `/challenges/${first}/cancel`, kachi)).status, 409);
    assert.equal((await call('POST', `/rooms/${room!.id}/messages`, ada, { challengeId: first })).status, 409, 'private ones are not posted');

    assert.equal((await call('POST', `/challenges/${first}/cancel`, obi)).status, 200);
    assert.equal(await balance(ada), 1000);
    assert.equal((await sql(`select 1 from notifications where user_id = $1 and title = 'Challenge declined'`, [ada])).length, 1);

    const second = (await make()).body.id;
    const taken = (await call('POST', `/challenges/${second}/accept`, obi)).body;
    assert.deepEqual([taken.status, taken.creatorId], ['accepted', undefined], 'account ids stay private');

    const made = await Promise.all([make(), make(), make(), make()]);
    assert.deepEqual(made.map((m) => m.status).sort(), [201, 201, 201, 409], 'three waiting at most');
    assert.equal(await balance(ada), 600, 'the refused one cost nothing');
    await call('POST', `/rooms/messages/${(await call('POST', `/rooms/${room!.id}/messages`, ada, { text: 'answer me' })).body.id}/block`, obi);
    assert.equal(await balance(ada), 900, 'blocking the sender gives the points back');
    assert.equal((await make()).body.code, 'not_available');
  });
});

test('challenge invitations stay quiet during a break, and are returned when the person leaves', async () => {
  const api = fakeApi();
  await refreshMatches(api.feed);
  const [ada, obi] = [(await createUser({ handle: 'ada' })).id, (await createUser({ handle: 'obi' })).id];
  const [room] = await sql(`insert into rooms (kind, key, title) values ('club', 'x', 'X') returning id`);
  const [said] = await sql(`insert into room_messages (room_id, user_id, author_label, text) values ($1, $2, '@obi', 'hi') returning id`, [room!.id, obi]);
  await sql(`update users set break_until = now() + interval '1 day' where id = $1`, [obi]);
  const body = { fixtureId: await idOf(1), ...HOME, stake: 100, toMessageId: said!.id };
  await withServer(async (call) => {
    assert.equal((await call('POST', '/challenges', (await createUser()).id, body)).body.code, 'name_required');
    assert.equal((await call('POST', '/challenges', ada, body)).status, 201);
    assert.equal((await sql('select 1 from notifications')).length, 0);
    await sql(`update users set deleted_at = now() where id = $1`, [obi]);
    assert.equal(await balance(ada), 1000);
  });
});

test('an open challenge can be posted once in its match chat, and the card follows what happens to it', async () => {
  const api = fakeApi();
  await refreshMatches(api.feed);
  const [ada, obi] = [(await createUser({ handle: 'ada' })).id, (await createUser({ handle: 'obi' })).id];
  await withServer(async (call) => {
    const chat = (await call('POST', `/matches/${await idOf(1)}/room`, ada)).body.id;
    const other = (await call('POST', `/matches/${await idOf(2)}/room`, ada)).body.id;
    await sql('update rooms set slow_mode_ms = 0');
    const id = (await call('POST', '/challenges', ada, { fixtureId: await idOf(1), ...HOME, stake: 100 })).body.id;
    const post = (as: string, room = chat) => call('POST', `/rooms/${room}/messages`, as, { challengeId: id });
    assert.equal((await post(obi)).status, 403);
    assert.equal((await post(ada, other)).status, 400);
    assert.equal((await post(ada)).status, 201);
    assert.equal((await post(ada)).body.code, 'already_posted');

    const card = async (as: string) => (await call('GET', `/rooms/${chat}/messages`, as)).body.items[0].challenge;
    const seen = await card(obi);
    assert.deepEqual([seen.id, seen.creator, seen.mine, seen.status], [id, 'ada', false, 'open']);
    await call('POST', `/challenges/${id}/accept`, obi);
    assert.deepEqual([(await card(ada)).status, (await card(ada)).opponent], ['accepted', 'obi']);
    assert.equal((await post(ada)).status, 409, 'too late to post');
    await playGames();
    api.finish(0, 2, 0);
    await settleMatches(api.feed);
    const kachi = (await createUser({ handle: 'kachi' })).id;
    const sides = [];
    for (const as of [ada, obi, kachi]) sides.push([(await card(as)).result, (await card(as)).taken]);
    assert.deepEqual(sides, [['won', false], ['lost', true], [null, false]], 'someone only looking is on neither side');
  });
});

test('the list shows the main bets, the match page all of them, and half-time bets settle on the half-time score', async () => {
  const api = fakeApi();
  await refreshMatches(api.feed);
  const u = (await createUser()).id;
  const [one, two] = [await idOf(1), await idOf(2)];
  await withServer(async (call) => {
    const [listed] = (await call('GET', '/matches')).body.items;
    const all = (await call('GET', `/matches/${one}`)).body.options as Array<{ market: string }>;
    assert.equal(listed.bets, all.length);
    assert.ok(listed.options.some((o: any) => o.market === 'Both Teams to Score'));
    assert.ok(!listed.options.some((o: any) => o.market === 'Half-time/Full-time') && all.some((o) => o.market === 'Half-time/Full-time'));
    const prices = (await call('GET', `/matches/prices?ids=${one},nonsense`)).body.items;
    assert.deepEqual([prices.length, prices[0].options.length], [1, all.length]);

    const place = (fixtureId: string, market: string, selection: string) =>
      call('POST', '/me/wagers', u, { legs: [{ fixtureId, market, selection }], stake: 100, odds: 1 });
    for (const [market, selection] of [['1st Half Result', 'Draw'], ['Half-time/Full-time', 'Draw/Home'], ['Draw No Bet', 'Away']]) {
      assert.equal((await place(one, market!, selection!)).status, 201, market);
    }
    assert.equal((await place(two, '1st Half Result', 'Home')).status, 201);
    await playGames();
    api.finish(0, 2, 1, [1, 1]);
    api.finish(1, 1, 0);
    await settleMatches(api.feed);
    assert.equal(await balance(u), 600 + 230 + 700);
    await sql(`update fixtures set kickoff = kickoff - interval '3 days'`);
    await settleMatches(api.feed);
    assert.equal(await balance(u), 600 + 230 + 700 + 100, 'no half-time score ever came, so the stake goes back');
  });
});
