import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chunkedStorage } from '../src/lib/chunkedStorage.ts';
import { chanceInWords, kickoffDay, opponentStake } from '../src/lib/matchText.ts';
import { readEmailCode, resendWait, waitingFor } from '../src/lib/emailCode.ts';
import { pathOf } from '../src/lib/pendingLink.ts';
import { readPastedCode } from '../src/lib/pastedCode.ts';
import { ago, startsRun } from '../src/lib/rooms.ts';
import { betText, startsIn } from '../src/lib/slipText.ts';
import { readableOn, teamColor, teamInitials } from '../src/lib/teams.ts';
import { bookieLink } from '@codedrop/shared';

function fakeKeychain() {
  const map = new Map();
  const store = {
    map,
    failAfter: Infinity,
    getItem: async (k) => map.get(k) ?? null,
    setItem: async (k, v) => {
      if (store.failAfter-- <= 0) throw new Error('killed');
      assert.ok(Buffer.byteLength(v) <= 2048, 'fits in one keychain entry');
      assert.match(k, /^[\w.-]+$/, 'a key SecureStore accepts');
      map.set(k, v);
    },
    removeItem: async (k) => void map.delete(k),
  };
  return store;
}

test('long values round-trip, and nothing is left behind', async () => {
  const kc = fakeKeychain();
  const s = chunkedStorage(kc);
  assert.equal(await s.getItem('sb-x-auth-token'), null);
  for (const value of ['', 'short', 'x'.repeat(5000), '₦é😀'.repeat(900), 'y'.repeat(10)]) {
    await s.setItem('sb-x-auth-token', value);
    assert.equal(await s.getItem('sb-x-auth-token'), value);
  }
  assert.equal(kc.map.size, 2);
  await s.removeItem('sb-x-auth-token');
  assert.equal(kc.map.size, 0);
});

test('a write cut off half-way keeps the previous session', async () => {
  const kc = fakeKeychain();
  const s = chunkedStorage(kc);
  await s.setItem('k', 'old'.repeat(700));
  kc.failAfter = 2;
  await assert.rejects(s.setItem('k', 'new'.repeat(700)));
  assert.equal(await s.getItem('k'), 'old'.repeat(700));
});

test('SportyBet links load the slip; other bookies open their site', () => {
  assert.equal(bookieLink('sportybet', 'ABC123'), 'https://www.sportybet.com/ng/?shareCode=ABC123&c=ng');
  assert.equal(bookieLink('bet9ja', 'ABC123'), 'https://www.bet9ja.com/');
});

test('a booking code is found in whatever was copied', () => {
  assert.deepEqual(readPastedCode(' abc123 \n'), { code: 'ABC123' });
  assert.deepEqual(readPastedCode('Load it https://www.sportybet.com/ng/?shareCode=bc77xy&c=ng'), { code: 'BC77XY', bookie: 'sportybet' });
  assert.deepEqual(readPastedCode('🔥 2 ODDS BANKER 🔥\nBet9ja code: 66KF7XZ\nhttps://t.me/tips/12'), { code: '66KF7XZ', bookie: 'bet9ja' });
  assert.deepEqual(readPastedCode('SportyBet or Bet9ja: B4NK3R'), { code: 'B4NK3R', bookie: undefined });
  assert.equal(readPastedCode('Good morning everyone, big games today'), null);
  assert.equal(readPastedCode(''), null);
});

test('a code is never put in a link for the wrong bookie', () => {
  assert.equal(bookieLink('sportybet'), 'https://www.sportybet.com/ng/');
});

test('a bet reads in plain words, and unknown markets keep the bookie\'s wording', () => {
  const bet = (market, selection) => betText({ homeTeam: 'Enyimba', awayTeam: 'Remo Stars', market, selection, odds: 2 });
  assert.equal(bet('1X2', 'Home'), 'Enyimba to win');
  assert.equal(bet('Match Result', '2'), 'Remo Stars to win');
  assert.equal(bet('1X2', 'X'), 'Draw');
  assert.equal(bet('Double Chance', 'Home or Draw'), 'Enyimba or draw');
  assert.equal(bet('Over/Under', 'Over 2.5'), 'Over 2.5 goals');
  assert.equal(bet('Over/Under 2.5', 'Under'), 'Under 2.5 goals');
  assert.equal(bet('Both Teams To Score', 'No'), 'Not both teams to score');
  // Each of these is a different bet from the one it resembles.
  assert.equal(bet('1st Half - 1X2', 'Home'), '1st Half - 1X2: Home');
  assert.equal(bet('Corners Over/Under', 'Over 2.5'), 'Corners Over/Under: Over 2.5');
  assert.equal(bet('Over/Under 2.5', 'Over 3.5'), 'Over/Under 2.5: Over 3.5');
  assert.equal(bet('Over/Under', 'Over'), 'Over/Under: Over');
});

test('time to kickoff', () => {
  const at = (mins) => startsIn(new Date(mins * 60_000), 0);
  assert.deepEqual([at(-1), at(0), at(45), at(60), at(299), at(26 * 60), at(48 * 60)],
    ['Started', 'Started', 'Starts in 45m', 'Starts in 1h', 'Starts in 4h 59m', 'Starts in 1d 2h', 'Starts in 2d']);
});

test('team colours are stable and initials stay readable on them', () => {
  assert.equal(teamColor('Chelsea FC'), teamColor('Chelsea'));
  assert.match(teamColor('Some Unknown Club'), /^#[0-9A-F]{6}$/i);
  assert.equal(teamColor('Some Unknown Club'), teamColor('Some Unknown Club'));
  assert.deepEqual([teamInitials('Arsenal'), teamInitials('Manchester United'), teamInitials('')], ['ARS', 'MU', '?']);
  assert.deepEqual([readableOn('#F1F1F1'), readableOn('#1B4DB1')], ['#0C0F0E', '#FFFFFF']);
});

test('chances are put in words without rounding a long shot up', () => {
  assert.equal(chanceInWords(0.63), 'about 6 times in 10');
  assert.equal(chanceInWords(0.23), 'about 1 time in 4');
  assert.equal(chanceInWords(0.04), 'about 1 time in 25');
  assert.equal(chanceInWords(0.99), 'more than 9 times in 10');
});

test('kickoff days go by the calendar, not by 24 hours', () => {
  const late = new Date(2026, 11, 22, 23, 30);
  assert.equal(kickoffDay(new Date(2026, 11, 22, 23, 45).toISOString(), late), 'Today');
  assert.equal(kickoffDay(new Date(2026, 11, 23, 0, 30).toISOString(), late), 'Tomorrow');
  assert.equal(kickoffDay(new Date(2026, 11, 26, 13, 0).toISOString(), late), 'Sat 26 Dec');
});

test('chat names show once per run, and again after a gap or another person', () => {
  const at = (author, mins) => ({ author, createdAt: new Date(mins * 60_000).toISOString() });
  assert.deepEqual(
    [startsRun(at('a', 0)), startsRun(at('a', 5), at('a', 0)), startsRun(at('a', 6), at('a', 0)), startsRun(at('b', 1), at('a', 0))],
    [true, false, true, true],
  );
  const since = (mins) => ago(new Date(0).toISOString(), mins * 60_000);
  assert.deepEqual([since(-1), since(0), since(59), since(60), since(1439), since(1440)], ['now', 'now', '59m', '1h', '23h', '1d']);
});

test('the stake preview matches what the server charges', () => {
  assert.deepEqual([[100, 0.5], [100, 0.8], [100, 0.2], [50, 0.995]].map(([s, c]) => opponentStake(s, c)), [100, 25, 400, 1]);
});

test('a held link keeps only its in-app path', () => {
  const links = ['codedrop://challenge/1', 'exp://127.0.0.1:8081/--/play?x=1', 'exp://127.0.0.1:8081/--', '/match/2', 'play', 'codedrop://'];
  assert.deepEqual(links.map(pathOf), ['/challenge/1', '/play?x=1', '/', '/match/2', '/play', '/']);
});

test('a sign-in code is found in a copied email, and only there', () => {
  assert.equal(readEmailCode('Your CodeDrop code is 482913. It lasts an hour.'), '482913');
  assert.equal(readEmailCode(' 12345678 '), '12345678');
  for (const text of ['', '12345', '12345678901', 'SPORTY9']) assert.equal(readEmailCode(text), null);
});

test('reopening the app returns to the code screen while the code still works', () => {
  const sent = { email: 'a@b.com', at: 1_000_000 };
  assert.equal(waitingFor(sent, sent.at + 5 * 60_000), 'a@b.com');
  assert.equal(waitingFor(sent, sent.at + 61 * 60_000), null);
  assert.equal(waitingFor(null), null);
  assert.deepEqual([0, 20_000, 90_000].map((ms) => resendWait(sent, sent.at + ms)), [60, 40, 0]);
});
