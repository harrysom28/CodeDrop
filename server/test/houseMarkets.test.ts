import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bestPick, matchOptions } from '../src/core/forecast.js';
import { extraOptions, extraPrices, settleOption } from '../src/core/houseMarkets.js';
import { settleMarket } from '../src/core/markets.js';

const game = { homeTeam: 'Arsenal', awayTeam: 'Chelsea' };
const bet = (id: number, values: Record<string, number>) => ({ id, values: Object.entries(values).map(([value, odd]) => ({ value, odd: String(odd) })) });
/** 2-1 at full time, 0-1 at half-time. */
const score = { home: 2, away: 1, halfTime: { home: 0, away: 1 } };

test('every bet type settles from the two scores', () => {
  const cases: Array<[string, string, string]> = [
    ['Over/Under', 'Over 1.5', 'won'], ['Over/Under', 'Under 3.5', 'won'], ['Over/Under', 'Over 3.5', 'lost'],
    ['Both Teams to Score', 'Yes', 'won'], ['Odd/Even', 'Odd', 'won'], ['Odd/Even', 'Even', 'lost'],
    ['Correct Score', '2-1', 'won'], ['Correct Score', '1-2', 'lost'],
    ['Handicap', 'Home -1', 'lost'], ['Handicap', 'Draw -1', 'won'], ['Handicap', 'Away -1', 'lost'], ['Handicap', 'Home +1', 'won'], ['Handicap', 'Away -2', 'won'],
    ['Result & Both Score', 'Home/Yes', 'won'], ['Result & Both Score', 'Home/No', 'lost'],
    ['Result & Goals', 'Home/Over 2.5', 'won'], ['Result & Goals', 'Home/Under 2.5', 'lost'],
    ['Home Goals', 'Over 1.5', 'won'], ['Away Goals', 'Over 1.5', 'lost'], ['Home Win to Nil', 'Yes', 'lost'], ['Away Win to Nil', 'Yes', 'lost'],
    ['1st Half Result', 'Away', 'won'], ['1st Half Double Chance', 'X2', 'won'], ['1st Half Double Chance', '1X', 'lost'], ['1st Half Double Chance', '12', 'won'],
    ['1st Half Goals', 'Over 0.5', 'won'], ['1st Half Both Score', 'No', 'won'],
    ['2nd Half Result', 'Home', 'won'], ['2nd Half Goals', 'Over 1.5', 'won'],
    ['Half-time/Full-time', 'Away/Home', 'won'], ['Half-time/Full-time', 'Draw/Home', 'lost'],
    ['Highest Scoring Half', '2nd Half', 'won'],
    ['1X2', 'Home', 'won'], ['Double Chance', '12', 'won'], ['Draw No Bet', 'Away', 'lost'],
  ];
  for (const [market, selection, expected] of cases) assert.equal(settleOption(market, selection, score), expected, `${market} ${selection}`);
  assert.equal(settleOption('Draw No Bet', 'Home', { home: 1, away: 1 }), 'void');
  for (const market of ['1st Half Result', '2nd Half Result', 'Half-time/Full-time', 'Highest Scoring Half']) {
    assert.equal(settleOption(market, 'Home', { home: 2, away: 1 }), 'pending', `${market} waits for the half-time score`);
  }
});

test("tipsters' slips are still settled by the strict rules alone", () => {
  for (const [m, s] of [['Correct Score', '2-1'], ['1st Half Result', 'Away'], ['Handicap', 'Home +1']]) {
    assert.equal(settleMarket(m!, s!, { home: 2, away: 1, finished: true }), 'pending');
  }
});

test('prices are averaged, the margin comes out, and half-priced bets are left alone', () => {
  const prices = extraPrices([
    { bets: [bet(8, { Yes: 1.8, No: 2 }), bet(20, { 'Home/Draw': 1.2, 'Home/Away': 1.4, 'Draw/Away': 1.9 })] },
    { bets: [bet(8, { Yes: 2, No: 1.8 }), bet(21, { Odd: 1.9 })] },
  ]);
  assert.deepEqual(prices['Both Teams to Score|Yes'], { odds: 1.9, chance: 0.5 });
  assert.equal(prices['Odd/Even|Odd'], undefined);
  const covers = ['1X', '12', 'X2'].map((s) => prices[`1st Half Double Chance|${s}`]!.chance);
  assert.ok(Math.abs(covers.reduce((a, b) => a + b) - 2) < 1e-9, 'two of the three always win');
});

test('every offered bet is labelled, pays less than its fair price, and can be settled', () => {
  const scores = Object.fromEntries(['0:0', '1:0', '0:1', '1:1', '2:0', '0:2', '2:1', '1:2', '2:2', '3:0', '7:0'].map((s) => [s, 9]));
  const extra = extraPrices([{ bets: [bet(10, scores), bet(29, { Yes: 3, No: 1.3 }), bet(9, { 'Home -1': 3.75, 'Draw -1': 3.75, 'Away -1': 1.73 })] }]);
  const options = extraOptions(game, extra);
  assert.ok(!options.some((o) => o.selection === '7-0' || o.selection === 'No'));
  assert.deepEqual(options.filter((o) => o.market === 'Handicap').map((o) => o.label), ['Arsenal (-1)', 'Draw (Arsenal -1)', 'Chelsea (+1)']);
  for (const o of options) {
    assert.ok(o.label && o.odds * o.chance < 1, o.label);
    assert.notEqual(settleOption(o.market, o.selection, score), 'pending', o.label);
    assert.ok(o.market.length <= 40 && o.selection.length <= 40);
  }
});

test('more bet types never change what our own picks choose from', () => {
  const odds = { home: 1.9, draw: 3.5, away: 4.2 };
  const chances = { home: 0.5, draw: 0.27, away: 0.23 };
  const plain = bestPick(matchOptions(game, odds, chances));
  const extra = extraPrices([{ bets: [bet(5, { 'Over 0.5': 1.25, 'Under 0.5': 4 }), bet(8, { Yes: 1.22, No: 4 })] }]);
  assert.deepEqual(bestPick(matchOptions(game, { ...odds, extra }, chances)), plain);
});
