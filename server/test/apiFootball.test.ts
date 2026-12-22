import { test } from 'node:test';
import assert from 'node:assert/strict';
import { apiFootballProvider, FIXTURE_TTL_MS, VOID_AFTER_MS, type ApiFootballFixture } from '../src/services/results/apiFootball.js';
import { settleOne } from '../src/services/settle.js';
import type { Leg } from '../src/core/types.js';

const HOUR = 3600_000;
const KICKOFF = new Date('2026-12-05T15:00:00Z');
const leg = (over: Partial<Leg> = {}): Leg => ({
  eventId: 'e', homeTeam: 'Arsenal', awayTeam: 'Chelsea', market: '1X2', selection: 'Home', odds: 2, kickoff: KICKOFF, ...over,
});

type Goals = [number, number];
function game(status: string, opts: { goals?: Goals; fulltime?: Goals; at?: Date; home?: string } = {}): ApiFootballFixture {
  const pair = (g?: Goals) => ({ home: g?.[0] ?? null, away: g?.[1] ?? null });
  return {
    fixture: { id: 1, timestamp: (opts.at ?? KICKOFF).getTime() / 1000, status: { short: status } },
    teams: { home: { name: opts.home ?? 'Arsenal' }, away: { name: 'Chelsea' } },
    goals: pair(opts.goals),
    score: { fulltime: pair(opts.fulltime) },
  };
}

/** A provider over a fake API whose fixtures, clock and failures the test controls. */
function setup(fixtures: ApiFootballFixture[], hoursAfterKickoff = 3) {
  const s = { fixtures, now: KICKOFF.getTime() + hoursAfterKickoff * HOUR, calls: [] as string[], status: 200, errors: [] as unknown };
  const provider = apiFootballProvider({
    apiKey: 'k',
    now: () => new Date(s.now),
    fetchFn: async (url) => {
      const day = new URL(url).searchParams.get('date')!;
      s.calls.push(day);
      const response = s.fixtures.filter((f) => new Date(f.fixture.timestamp * 1000).toISOString().startsWith(day));
      return { ok: s.status === 200, status: s.status, json: async () => ({ errors: s.errors, response }) };
    },
  });
  return { s, provider };
}

test('a game seen in progress settles once it finishes, on a long-lived provider', async () => {
  const { s, provider } = setup([game('2H', { goals: [1, 0] })]);
  assert.equal(await provider.legResult(leg()), 'pending');
  assert.equal(await provider.legResult(leg({ selection: 'Away' })), 'pending');
  assert.equal(s.calls.length, 1, 'one request serves the whole run');

  s.fixtures = [game('FT', { goals: [2, 0], fulltime: [2, 0] })];
  s.now += FIXTURE_TTL_MS + 1;
  assert.equal(await provider.legResult(leg()), 'won');
  assert.equal(s.calls.length, 2);
});

test('a failed request is an error, not an empty day, and is tried again', async () => {
  const { s, provider } = setup([game('FT', { goals: [1, 0], fulltime: [1, 0] })]);
  s.status = 500;
  await assert.rejects(provider.legResult(leg()), /HTTP 500/);
  await assert.rejects(provider.legResult(leg()), /HTTP 500/);
  assert.equal(s.calls.length, 1, 'not hammered within a run');
  s.status = 200;
  s.now += 2 * 60_000;
  s.errors = { requests: 'You have reached the request limit for the day' };
  await assert.rejects(provider.legResult(leg()), /request limit/);
  s.errors = [];
  s.now += 2 * 60_000;
  assert.equal(await provider.legResult(leg()), 'won');
});

test('only the 90-minute score counts', async () => {
  const aet = [game('AET', { goals: [3, 1], fulltime: [1, 1] })];
  assert.equal(await setup(aet).provider.legResult(leg()), 'lost');
  assert.equal(await setup(aet).provider.legResult(leg({ selection: 'Draw' })), 'won');
  assert.equal(await setup(aet).provider.legResult(leg({ market: 'Over/Under 2.5', selection: 'Over 2.5' })), 'lost');
  const pens = [game('PEN', { goals: [1, 1], fulltime: [0, 0] })];
  assert.equal(await setup(pens).provider.legResult(leg({ market: 'BTTS', selection: 'Yes' })), 'lost');
  assert.equal(await setup([game('AET', { goals: [2, 1] })]).provider.legResult(leg()), 'pending', '90-minute score missing');
  assert.equal(await setup([game('FT', { goals: [2, 1] })]).provider.legResult(leg()), 'won');
  assert.equal(await setup([game('FT')]).provider.legResult(leg()), 'pending', 'no score is not 0-0');
});

test('corners stay pending even when the game has finished', async () => {
  const { provider } = setup([game('FT', { goals: [6, 5], fulltime: [6, 5] })]);
  assert.equal(await provider.legResult(leg({ market: 'Corners Over/Under 9.5', selection: 'Over 9.5' })), 'pending');
});

test('a called-off game is void after 48 hours, whatever the market', async () => {
  for (const status of ['PST', 'CANC', 'ABD', 'SUSP', 'AWD', 'WO']) {
    const { s, provider } = setup([game(status, { goals: [1, 0] })]);
    const corners = leg({ market: 'Corners', selection: 'Over 9.5' });
    assert.equal(await provider.legResult(leg()), 'pending', status);
    s.now = KICKOFF.getTime() + VOID_AFTER_MS + 1;
    assert.equal(await provider.legResult(leg()), 'void', status);
    assert.equal(await provider.legResult(corners), 'void', status);
  }
});

test('a game replayed inside the window settles on its result; after it, void', async () => {
  const played = { goals: [2, 0] as Goals, fulltime: [2, 0] as Goals };
  const soon = [game('PST'), game('FT', { ...played, at: new Date(KICKOFF.getTime() + 28 * HOUR) })];
  assert.equal(await setup(soon, 31).provider.legResult(leg()), 'won');
  const moved = [game('FT', { ...played, at: new Date(KICKOFF.getTime() + 28 * HOUR) })];
  assert.equal(await setup(moved, 31).provider.legResult(leg()), 'won', 'original entry replaced by the new date');
  const late = [game('PST'), game('FT', { ...played, at: new Date(KICKOFF.getTime() + 50 * HOUR) })];
  assert.equal(await setup(late, 72).provider.legResult(leg()), 'void');
});

test('a game we cannot find waits for a person instead of being voided', async () => {
  const { provider } = setup([game('PST', { home: 'Someone Else' })], 24 * 10);
  assert.equal(await provider.legResult(leg()), 'pending');
});

test('games that cannot have finished cost no request', async () => {
  const { s, provider } = setup([game('1H')], 1);
  assert.equal(await provider.legResult(leg()), 'pending');
  assert.equal(s.calls.length, 0);
});

test('a void leg drops out of the slip; a slip of only voids returns the stake', async () => {
  const { provider } = setup([game('PST'), game('FT', { home: 'Leeds', goals: [1, 0], fulltime: [1, 0] })], 60);
  const both = await settleOne({ legs: [leg(), leg({ homeTeam: 'Leeds', odds: 1.5 })], stakeUnits: 2 }, provider);
  assert.deepEqual([both.result, both.profitUnits], ['won', 1]);
  const only = await settleOne({ legs: [leg()], stakeUnits: 2 }, provider);
  assert.deepEqual([only.result, only.profitUnits], ['void', 0]);
});
