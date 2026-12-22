import { test } from 'node:test';
import assert from 'node:assert/strict';
import { outcomeKey, settleMarket } from '../src/core/markets.js';

const ft = (home: number, away: number) => ({ home, away, finished: true });

test('1X2, double chance, DNB, BTTS, over/under', () => {
  assert.equal(settleMarket('1X2', 'Home', ft(2, 1)), 'won');
  assert.equal(settleMarket('1X2', 'Draw', ft(1, 1)), 'won');
  assert.equal(settleMarket('1X2', 'Away', ft(2, 1)), 'lost');

  assert.equal(settleMarket('Double Chance', '1X', ft(0, 0)), 'won');
  assert.equal(settleMarket('Double Chance', '12', ft(0, 0)), 'lost');
  assert.equal(settleMarket('Double Chance', 'X2', ft(0, 1)), 'won');

  assert.equal(settleMarket('Draw No Bet', 'Home', ft(1, 1)), 'void');
  assert.equal(settleMarket('Draw No Bet', 'Home', ft(2, 0)), 'won');

  assert.equal(settleMarket('BTTS', 'Yes', ft(1, 1)), 'won');
  assert.equal(settleMarket('GG/NG', 'No', ft(2, 0)), 'won');
  assert.equal(settleMarket('BTTS', 'Yes', ft(2, 0)), 'lost');

  assert.equal(settleMarket('Over/Under 2.5', 'Over 2.5', ft(2, 1)), 'won');
  assert.equal(settleMarket('Over/Under total=2.5', 'Under 2.5', ft(1, 0)), 'won');
  assert.equal(settleMarket('Over/Under 2.5', 'Over 2.5', ft(1, 1)), 'lost');
});

test('unknown markets stay pending for manual settlement', () => {
  assert.equal(settleMarket('Correct Score', '2-1', ft(2, 1)), 'pending');
  assert.equal(settleMarket('1st Half Over/Under 0.5', 'Over 0.5', ft(2, 1)), 'pending');
  assert.equal(settleMarket('Home Team Total', 'Over 1.5', ft(2, 1)), 'pending');
  assert.equal(settleMarket('Corners Over/Under 9.5', 'Over 9.5', ft(6, 5)), 'pending');
  assert.equal(settleMarket('Asian Handicap -0.5', 'Home', ft(2, 1)), 'pending');
  assert.equal(settleMarket('1X2', 'Home', { home: 0, away: 0, finished: false }), 'pending');
});

test('corners, cards and half-time markets never settle from full-time goals', () => {
  const never: Array<[string, string]> = [
    ['Corners', 'Over 9.5'], ['Total Corners', 'Over 9.5'], ['Over/Under', 'Over 9.5 corners'], ['Corner 1X2', 'Home'],
    ['Total Cards', 'Under 4.5'], ['Bookings Over/Under', 'Over 3.5'], ['Over/Under', 'Over 3.5 cards'], ['Red Card', 'Yes'],
    ['1st Half - 1X2', 'Home'], ['1H Over/Under', 'Over 0.5'], ['2H Over/Under total=0.5', 'Over'], ['HT 1X2', '1'],
    ['Halftime Double Chance', '1X'], ['1st Half GG/NG', 'Yes'], ['Over/Under', 'Over 0.5 1st half'], ['HT/FT', '1/1'],
    ['Home Over/Under', 'Over 1.5'], ['Home To Score', 'Yes'], ['Penalty Awarded', 'No'], ['Odd/Even', 'Odd'],
    ['1X2 & Over/Under 2.5', 'Home & Over 2.5'], ['Handicap hcp=0:1', 'Home'], ['Multigoals', '1-2'], ['To Qualify', 'Home'],
    ['Over/Under 2.5 (incl. extra time)', 'Over 2.5'], ['1X2', 'Home & Over 2.5'], ['Any', '1X'], ['Any', 'GG'], ['Any', 'Over 2.5'],
  ];
  for (const [m, s] of never) {
    for (const score of [ft(0, 0), ft(2, 1), ft(6, 5)]) assert.equal(settleMarket(m, s, score), 'pending', `${m} / ${s}`);
  }
});

test('the same bet has one key whatever the bookie calls it', () => {
  const same = (...pairs: Array<[string, string]>) => new Set(pairs.map(([m, s]) => outcomeKey(m, s))).size === 1;
  assert.ok(same(['1X2', 'Home'], ['Match Result', '1'], ['Full Time Result', 'home']));
  assert.ok(same(['Over/Under total=2.5', 'Over'], ['Over/Under', 'Over 2.5'], ['Total Goals 2.5', 'over']));
  assert.ok(same(['GG/NG', 'GG'], ['BTTS', 'Yes'], ['Both Teams To Score', 'yes']));
  assert.ok(!same(['1X2', '1'], ['Double Chance', '1X']) && !same(['1X2', 'Home'], ['1st Half 1X2', 'Home']));
  assert.ok(!same(['Corners', 'Over 9.5'], ['Over/Under', 'Over 9.5']));
});

test('a whole-number line that lands exactly is void', () => {
  assert.equal(settleMarket('Over/Under 3', 'Over 3', ft(2, 1)), 'void');
  assert.equal(settleMarket('Over/Under total=3', 'Under', ft(2, 1)), 'void');
  assert.equal(settleMarket('Over/Under 3.0', 'Over 3.0', ft(2, 2)), 'won');
  assert.equal(settleMarket('Over/Under 3', 'Under 3', ft(2, 2)), 'lost');
});

test('lines we cannot express or that disagree stay pending', () => {
  assert.equal(settleMarket('Over/Under', 'Over 2.25', ft(3, 0)), 'pending');
  assert.equal(settleMarket('Over/Under 2.5', 'Over 3.5', ft(3, 0)), 'pending');
  assert.equal(settleMarket('Over/Under', 'Over', ft(3, 0)), 'pending');
});
