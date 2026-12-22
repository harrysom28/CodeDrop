import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fixtureKey, normTeam, splitMatch } from '../src/core/fixtureKey.js';
import { likelyBookies } from '../src/core/bookies/guessBookie.js';
import { manageBetCodesResolvers, parseMbcView, parseStartTime } from '../src/core/bookies/managebetcodes.js';
import { memoryCache, ResolverRegistry } from '../src/core/bookies/registry.js';
import { CodeNotFoundError, ResolverUnavailableError, type CodeResolver } from '../src/core/bookies/types.js';
import { BOOKIES } from '../src/core/types.js';
import { slipKey } from '../src/core/commit.js';

const now = new Date('2026-11-25T12:00:00Z');

test('team names normalise across bookie spellings', () => {
  assert.equal(normTeam('Man Utd'), normTeam('Manchester United FC'));
  assert.equal(normTeam('Brighton & Hove Albion'), normTeam('Brighton'));
  assert.equal(normTeam('Atlético Madrid'), normTeam('Atl. Madrid'));
  assert.equal(normTeam('Spurs'), 'tottenham hotspur');
});

test('fixture key uses the Lagos date so a 23:30 WAT kickoff stays on its day', () => {
  // 23:30 WAT on 30 Nov = 22:30 UTC on 30 Nov
  assert.equal(fixtureKey('Arsenal', 'Chelsea', new Date('2026-11-30T22:30:00Z')), 'fx:arsenal|chelsea|2026-11-30');
  // 00:30 WAT on 1 Dec = 23:30 UTC on 30 Nov → Lagos date is 1 Dec
  assert.equal(fixtureKey('Arsenal', 'Chelsea', new Date('2026-11-30T23:30:00Z')), 'fx:arsenal|chelsea|2026-12-01');
});

test('splitMatch handles the common separators', () => {
  assert.deepEqual(splitMatch('Arsenal vs Brighton'), { homeTeam: 'Arsenal', awayTeam: 'Brighton' });
  assert.deepEqual(splitMatch('Enyimba - Rangers Int.'), { homeTeam: 'Enyimba', awayTeam: 'Rangers Int.' });
  assert.deepEqual(splitMatch('PSG v Lyon'), { homeTeam: 'PSG', awayTeam: 'Lyon' });
  assert.equal(splitMatch('just one team'), null);
});

test('start_time: documented "hh:mm PM DD/MM" form in Lagos time, picking the nearest year', () => {
  assert.equal(parseStartTime('06:00 PM 21/10', new Date('2026-10-20T10:00:00Z'))?.toISOString(), '2026-10-21T17:00:00.000Z');
  assert.equal(parseStartTime('12:30 AM 02/01', new Date('2026-12-30T10:00:00Z'))?.toISOString(), '2027-01-01T23:30:00.000Z');
  assert.equal(parseStartTime('2026-11-28T15:00:00Z', now)?.toISOString(), '2026-11-28T15:00:00.000Z');
  assert.equal(parseStartTime(1795700000, now)?.getTime(), 1795700000_000);
  assert.equal(parseStartTime('tomorrow', now), null);
});

// Shape from managebetcodes.app/docs/view (fields as documented there).
const mbcBody = {
  bookmaker: { key: 'bet9ja', name: 'Bet9ja' },
  code: '3KV6LN7',
  status: 'PENDING',
  selections: [
    { match: 'Man Utd vs Liverpool', market: '1X2', selection: 'Home', odds: 2.45, initial_odds: 2.4, score: null, status: 'PENDING', section: 'England Premier League', sport: 'Football', start_time: '05:30 PM 29/11', match_time: null },
    { match: 'Real Madrid vs Getafe', market: 'Over/Under 2.5', selection: 'Over', odds: '1.55', status: 'PENDING', sport: 'Football', start_time: '09:00 PM 29/11' },
  ],
  total_odds: 3.8,
  billing: { action: 'view', price: 1 },
};

test('Manage Bet Codes view parses into a slip keyed by fixture', () => {
  const slip = parseMbcView('bet9ja', '3KV6LN7', mbcBody, now);
  assert.equal(slip.bookie, 'bet9ja');
  assert.equal(slip.legs.length, 2);
  assert.deepEqual(slip.legs[0], {
    eventId: 'fx:manchester united|liverpool|2026-11-29',
    homeTeam: 'Man Utd',
    awayTeam: 'Liverpool',
    league: 'England Premier League',
    market: '1X2',
    selection: 'Home',
    odds: 2.45,
    kickoff: new Date('2026-11-29T16:30:00Z'),
  });
  assert.equal(slip.legs[1]?.odds, 1.55);
});

test('the same slip on two bookies gets the same slipKey, so it merges into one card', () => {
  const b9 = parseMbcView('bet9ja', '3KV6LN7', mbcBody, now);
  const sporty = parseMbcView(
    'sportybet',
    'B7K2QX',
    { selections: mbcBody.selections.map((s) => ({ ...s, match: s.match.replace('Man Utd', 'Manchester United') })) },
    now,
  );
  assert.equal(slipKey(b9.legs), slipKey(sporty.legs));
});

test('empty selections is not-found; a leg with no kickoff is a resolver problem, not a silent drop', () => {
  assert.throws(() => parseMbcView('bet9ja', 'X', { selections: [] }, now), CodeNotFoundError);
  assert.throws(
    () => parseMbcView('bet9ja', 'X', { selections: [{ match: 'A vs B', market: '1X2', selection: 'Home', odds: 2 }] }, now),
    ResolverUnavailableError,
  );
});

function fakeMbc(responses: Record<string, { status: number; body: unknown }>) {
  const calls: string[] = [];
  const fetchFn = async (url: string, init?: { headers?: Record<string, string> }) => {
    calls.push(url);
    assert.equal(init?.headers?.['X-API-Key'], 'mbc_test');
    const bookmaker = new URL(url).searchParams.get('bookmaker')!;
    const r = responses[bookmaker] ?? { status: 404, body: { error: { code: 'slip_not_found' } } };
    return { ok: r.status < 300, status: r.status, json: async () => r.body };
  };
  return { fetchFn, calls };
}

test('MBC resolver: maps 1xbet to onexbet, sends the key, maps errors', async () => {
  const { fetchFn, calls } = fakeMbc({
    onexbet: { status: 200, body: mbcBody },
    bet9ja: { status: 429, body: { error: { code: 'api_quota_exhausted' } } },
  });
  const rs = manageBetCodesResolvers(['1xbet', 'bet9ja', 'betking'], { apiKey: 'mbc_test', fetchFn, minIntervalMs: 0, now: () => now });
  const [onex, b9, bk] = rs as [CodeResolver, CodeResolver, CodeResolver];
  assert.equal((await onex.resolve('7UD9F')).legs.length, 2);
  assert.match(calls[0]!, /bookmaker=onexbet/);
  await assert.rejects(b9.resolve('3KV6LN7'), /out of Manage Bet Codes credits/);
  await assert.rejects(bk.resolve('H62W15'), CodeNotFoundError);
});

test('registry: SportyBet direct first, Manage Bet Codes as fallback when direct is down', async () => {
  const direct: CodeResolver = {
    bookie: 'sportybet',
    source: 'direct',
    resolve: async () => {
      throw new ResolverUnavailableError('sportybet', 'HTTP 403');
    },
  };
  const { fetchFn } = fakeMbc({ sportybet: { status: 200, body: mbcBody } });
  const reg = new ResolverRegistry(
    [direct, ...manageBetCodesResolvers(['sportybet'], { apiKey: 'mbc_test', fetchFn, minIntervalMs: 0, now: () => now })],
    memoryCache(),
    { minIntervalMs: 0 },
  );
  const slip = await reg.resolve('B7K2QX', 'sportybet');
  assert.equal(slip?.legs.length, 2);
});

test('registry: unlabelled 7-char digit-first code tries Bet9ja first and caches the hit', async () => {
  const { fetchFn, calls } = fakeMbc({ bet9ja: { status: 200, body: mbcBody } });
  const reg = new ResolverRegistry(
    manageBetCodesResolvers(BOOKIES, { apiKey: 'mbc_test', fetchFn, minIntervalMs: 0, now: () => now }),
    memoryCache(),
    { minIntervalMs: 0 },
  );
  const slip = await reg.resolve('3KV6LN7', 'unknown');
  assert.equal(slip?.bookie, 'bet9ja');
  assert.equal(calls.length, 1, 'guessed right first time, one paid call');
  await reg.resolve('3KV6LN7', 'unknown');
  assert.equal(calls.length, 1, 'second time from cache');
});

test('registry: a code missing everywhere is cached as missing per bookie and costs nothing twice', async () => {
  const { fetchFn, calls } = fakeMbc({});
  const reg = new ResolverRegistry(
    manageBetCodesResolvers(['sportybet', 'bet9ja'], { apiKey: 'mbc_test', fetchFn, minIntervalMs: 0, now: () => now }),
    memoryCache(),
    { minIntervalMs: 0 },
  );
  assert.equal(await reg.resolve('ZZZZZZ', 'unknown'), null);
  const first = calls.length;
  assert.equal(await reg.resolve('ZZZZZZ', 'unknown'), null);
  assert.equal(calls.length, first);
});

test('likelyBookies orders by code shape but keeps every enabled bookie', () => {
  assert.equal(likelyBookies('3KV6LN7', BOOKIES)[0], 'bet9ja');
  assert.equal(likelyBookies('B2QXT66', BOOKIES)[0], 'msport');
  assert.equal(likelyBookies('BW843B5861', BOOKIES)[0], 'betway');
  assert.equal(likelyBookies('3F8KQ2', BOOKIES)[0], 'sportybet');
  assert.equal(likelyBookies('7UD9F', BOOKIES)[0], 'betking');
  assert.equal(likelyBookies('3F8KQ2', BOOKIES).length, BOOKIES.length);
  assert.deepEqual(likelyBookies('3KV6LN7', ['sportybet']), ['sportybet']);
});
