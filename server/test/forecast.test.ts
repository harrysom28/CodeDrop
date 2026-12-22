import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  bestPick,
  blend,
  expectedGoals,
  formFacts,
  goalChances,
  marketChances,
  matchOptions,
  recentForm,
  slipForOdds,
  slipOfGames,
  type PlayedMatch,
} from '../src/core/forecast.js';

const near = (a: number, b: number, by = 0.001) => assert.ok(Math.abs(a - b) <= by, `${a} is not near ${b}`);
const day = (n: number) => new Date(Date.UTC(2026, 8, 1) + n * 86_400_000);
/** Strong beats Weak-like sides 3-0 all season. */
const season: PlayedMatch[] = Array.from({ length: 20 }, (_, i) => [
  { homeTeam: 'Strong', awayTeam: `Other ${i}`, kickoff: day(i), homeGoals: 3, awayGoals: 0 },
  { homeTeam: `Other ${i}`, awayTeam: 'Weak', kickoff: day(i), homeGoals: 2, awayGoals: 1 },
]).flat();

test('bookmaker odds become chances that add up to one', () => {
  const c = marketChances({ home: 1.38, draw: 5.5, away: 6.5, over25: 1.44, under25: 2.75 });
  near(c.home! + c.draw! + c.away!, 1);
  near(c.over25! + c.under25!, 1);
  assert.ok(c.home! < 1 / 1.38, 'the margin is taken out');
});

test('a side that wins big is expected to outscore one that loses', () => {
  const g = expectedGoals('Strong', 'Weak', season, day(30))!;
  assert.ok(g.home > 2 * g.away);
  const c = goalChances(g);
  near(c.home + c.draw + c.away, 1);
  assert.ok(c.home > 0.6);
});

test('nothing after the forecast date is used, and new teams get no goals forecast', () => {
  assert.equal(expectedGoals('Strong', 'Weak', season, day(3)), undefined);
  assert.equal(expectedGoals('Strong', 'Promoted', season, day(30)), undefined);
  assert.equal(recentForm('Strong', season, day(3)).length, 3);
});

test('without a goals forecast the market stands alone', () => {
  const market = marketChances({ home: 2, draw: 3.4, away: 3.9 });
  assert.deepEqual(blend(market, undefined), market);
  assert.equal(blend(market, goalChances({ home: 1, away: 1 })).over25, undefined);
});

test('options use bookmaker prices when there are any, and our own with a margin when not', () => {
  const c = goalChances({ home: 1.8, away: 0.9 });
  const priced = matchOptions({ homeTeam: 'A', awayTeam: 'B' }, { home: 1.6, draw: 4, away: 6 }, c);
  assert.equal(priced.find((o) => o.selection === 'Home')!.odds, 1.6);
  assert.equal(priced.find((o) => o.selection === '1X')!.odds, 1.14);
  for (const o of matchOptions({ homeTeam: 'A', awayTeam: 'B' }, undefined, c)) assert.ok(o.odds * o.chance <= 0.95 + 1e-9, o.label);
});

const option = (label: string, odds: number, chance: number) => ({ market: '1X2' as const, selection: 'Home', label, odds, chance });
const games = [0.8, 0.75, 0.7, 0.65, 0.6, 0.55].map((chance, i) => ({ id: `g${i}`, options: [option(`pick ${i}`, 0.95 / chance + 0.1, chance)] }));

test('a five-game slip takes the five likeliest picks and multiplies the chances honestly', () => {
  const slip = slipOfGames(games, 5)!;
  assert.deepEqual(slip.legs.map((l) => l.gameId), ['g0', 'g1', 'g2', 'g3', 'g4']);
  near(slip.chance, 0.8 * 0.75 * 0.7 * 0.65 * 0.6);
  assert.equal(slipOfGames(games, 7), undefined, 'never pads a slip with games it does not have');
});

test('an odds-based slip reaches the target and stops, or says it cannot', () => {
  const slip = slipForOdds(games, 3)!;
  assert.ok(slip.odds >= 3 && slip.odds / slip.legs.at(-1)!.odds < 3);
  assert.equal(slipForOdds(games, 1000), undefined);
});

test('picks that pay almost nothing are never the best pick', () => {
  assert.equal(bestPick([option('sure thing', 1.05, 0.95), option('real pick', 1.4, 0.7)])!.label, 'real pick');
});

test('form facts are counted from the games, and stay quiet with too few', () => {
  const form = recentForm('Strong', season, day(30));
  assert.equal(formFacts('Strong', form)[0], 'Strong won 5, drew 0 and lost 0 of their last 5.');
  assert.deepEqual(formFacts('Strong', form.slice(0, 2)), []);
});
