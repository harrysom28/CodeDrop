import { test } from 'node:test';
import assert from 'node:assert/strict';
import { extractCodes } from '../src/core/extractCodes.js';

test('finds a SportyBet code with emojis and odds noise', () => {
  const r = extractCodes('🔥🔥 SPORTY CODE: 3F8KQ2 🔥 28 odds\nKick off 18:30. Play responsibly');
  assert.deepEqual(r, [{ code: '3F8KQ2', bookie: 'sportybet' }]);
});

test('assigns bookie per line when a post has several', () => {
  const r = extractCodes('Sportybet ➡️ B7K2QX\nBet9ja ➡️ 9J4X7TQ\nBetking: BK2291A');
  assert.deepEqual(r, [
    { code: 'B7K2QX', bookie: 'sportybet' },
    { code: '9J4X7TQ', bookie: 'bet9ja' },
    { code: 'BK2291A', bookie: 'betking' },
  ]);
});

test('uses the post-level bookie when the code line has none', () => {
  const r = extractCodes('TODAY SPORTYBET SURE 5 ODDS\n\n👉 7QW1MZ 👈');
  assert.deepEqual(r, [{ code: '7QW1MZ', bookie: 'sportybet' }]);
});

test('unknown bookie when nothing says which', () => {
  assert.deepEqual(extractCodes('code: 4HZ8PL'), [{ code: '4HZ8PL', bookie: 'unknown' }]);
});

test('ignores ordinary words, market jargon, odds, times and phone numbers', () => {
  const text = 'Over 2.5 and BTTS at 18:30, 1X2 H2H U21 5ODDS today. Call 08031234567. Arsenal Brighton';
  assert.deepEqual(extractCodes(text), []);
});

test('pure digit codes only count next to the word code', () => {
  assert.deepEqual(extractCodes('booking code 2245871'), [{ code: '2245871', bookie: 'unknown' }]);
  assert.deepEqual(extractCodes('we won 2245871 naira'), []);
});

test('deduplicates repeated codes', () => {
  assert.equal(extractCodes('Sporty 3F8KQ2\nagain 3F8KQ2').length, 1);
});

// The cases below follow the wording of real channel posts.
const codes = (text: string, channel?: string) => extractCodes(text, channel).map((c) => c.code);

test('headline words next to "code" are not codes', () => {
  assert.deepEqual(codes('🚨 DOUBLE CHANCE BOOKING CODE 🚨\n🤩 30+ ODDS 🤩\nBooking Code:  M40MW3'), ['M40MW3']);
  assert.deepEqual(codes('🚨 TOP 4 LEAGUES MEGA BOOKING CODE ALERT! 🚨\nCODE: W8VPW9'), ['W8VPW9']);
  assert.deepEqual(codes('.MEGA SUNSET CODE is for dinner\n🚨 MEGA SATURDAY BOOKING CODE 🚨'), []);
  assert.deepEqual(codes('CODE: BIGGEST ODDS EVER\nHUGEWIN CODE'), []);
  assert.deepEqual(codes('Code: today BIGWIN'), []);
});

test('all-letter codes count when a label introduces them', () => {
  assert.deepEqual(codes('Booking Code: YJKPZY'), ['YJKPZY']);
  assert.deepEqual(codes('Booking Code ⬇️ HZHZAW'), ['HZHZAW']);
  assert.deepEqual(codes('Booking code 👇\n\nNLSHDK'), ['NLSHDK']);
  assert.deepEqual(codes('CODE: SJTLQM for today'), ['SJTLQM']);
  assert.deepEqual(codes('Sportybet ➡️ PWVABD'), ['PWVABD']);
});

test('reads every code in a hashtag list', () => {
  const r = extractCodes('100, 30 & 3 odds on Bet9ja\n\n#Bet9jaCode: 66KF7XZ, 66KDVVM, 66KDRSZ');
  assert.deepEqual(r.map((c) => c.code), ['66KF7XZ', '66KDVVM', '66KDRSZ']);
  assert.ok(r.every((c) => c.bookie === 'bet9ja'));
});

test('a mixed code alone on its line or after a colon needs no keyword; a username does not count', () => {
  assert.deepEqual(codes('Early Bird\n\n8 odds\n\nTB4HJ8\n\n18+ Please Bet Responsibly'), ['TB4HJ8']);
  assert.deepEqual(codes('Get in on the action: 65JSXBD\n65JWR73'), ['65JSXBD', '65JWR73']);
  assert.deepEqual(codes('🏆 Top 10\n🥇 SEDEX18 {servant •8508 — 245'), []);
});

test('ignores promo codes, links and handles', () => {
  assert.deepEqual(codes('Gift Code: A9WXGY\nWELCOME CODE: SK365\nUse Promo code 💜 BIGFUSE to get free bonus'), []);
  assert.deepEqual(codes('Code link: https://example.com/?c=SK3655&id=7A61FE0D @TIPS2026'), []);
  assert.deepEqual(codes('https://www.sportybet.com/ng/?shareCode=3F8KQ2&c=ng'), ['3F8KQ2']);
});

test('skips codes for platforms we cannot decode, but keeps a supported one in the same post', () => {
  assert.deepEqual(codes('Bet on STAKE 🎯\n30 odds. Code 👉 715050766'), []);
  assert.deepEqual(codes('BOOKING ID 💜 26786456\n(DIGITAIN CODE)'), []);
  assert.deepEqual(codes('Bet on STAKE\nCode 👉 715050766\nBet9ja code: 66KF7XZ'), ['66KF7XZ']);
  assert.deepEqual(codes('Stake: 2 units\nCode: 3F8KQ2'), ['3F8KQ2']);
});

test("a bookie's own channel settles the bookie unless the post names another", () => {
  assert.deepEqual(extractCodes('Code: X16AKF', '@sportybetofficialchannel'), [{ code: 'X16AKF', bookie: 'sportybet' }]);
  assert.deepEqual(extractCodes('Bet9ja code: 66KF7XZ', '@sportybet_code'), [{ code: '66KF7XZ', bookie: 'bet9ja' }]);
  assert.deepEqual(extractCodes('Code: X16AKF', '@not_sportybet'), [{ code: 'X16AKF', bookie: 'unknown' }]);
});
