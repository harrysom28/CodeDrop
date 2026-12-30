import { test } from 'node:test';
import assert from 'node:assert/strict';
import { freshen, slipOdds, slipReturn, stakeProblem, togglePick } from '../src/lib/betSlip.ts';
import { chunkedStorage } from '../src/lib/chunkedStorage.ts';
import { boardOf, listMarket, LIST_MARKETS, shortLabel } from '../src/lib/markets.ts';
import { amount, chanceInWords, kickoffDay, opponentStake } from '../src/lib/matchText.ts';
import { dayOf, filterMatches, leagueChoices, leagueOf, matchSections } from '../src/lib/matchList.ts';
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

const NOW = Date.parse('2026-12-28T12:00:00Z');
const pickOn = (n, extra = {}) => ({
  fixtureId: String(n), homeTeam: `H${n}`, awayTeam: `A${n}`, kickoff: new Date(NOW + n * 3_600_000).toISOString(),
  market: '1X2', selection: 'Home', label: `H${n} to win`, odds: 1.5, chance: 0.6, ...extra,
});

test('tapping odds adds a game, swaps the bet on it, then takes it out', () => {
  const draw = pickOn(1, { selection: 'Draw', odds: 3.1 });
  let s = togglePick([], pickOn(1)).picks;
  s = togglePick(s, pickOn(2)).picks;
  s = togglePick(s, draw).picks;
  assert.deepEqual(s.map((p) => [p.fixtureId, p.selection]), [['1', 'Draw'], ['2', 'Home']]);
  assert.deepEqual(togglePick(s, draw).picks.map((p) => p.fixtureId), ['2']);
});

test('a full slip refuses another game but still lets you change one', () => {
  const ten = Array.from({ length: 10 }, (_, i) => pickOn(i + 1));
  assert.deepEqual(togglePick(ten, pickOn(11)), { picks: ten, full: true });
  const swapped = togglePick(ten, pickOn(3, { selection: 'Away' }));
  assert.deepEqual([swapped.full, swapped.picks.length, swapped.picks[2].selection], [false, 10, 'Away']);
});

test('a slip follows the odds and marks games that can no longer be played', () => {
  const match = (n, odds, selection = 'Home') => ({ id: String(n), kickoff: pickOn(n).kickoff, options: [{ market: '1X2', selection, odds, chance: 0.5 }] });
  const picks = [pickOn(4), pickOn(3), pickOn(2), pickOn(1), pickOn(-1)];
  const live = freshen(picks, [match(1, 1.5), match(2, 1.7), match(3, 1.5, 'Away')], NOW);
  assert.deepEqual(live.map((p) => [p.fixtureId, p.odds, p.was, p.gone]), [
    ['-1', 1.5, undefined, true],
    ['1', 1.5, undefined, undefined],
    ['2', 1.7, 1.5, undefined],
    ['3', 1.5, undefined, true],
    ['4', 1.5, undefined, true],
  ]);
  assert.deepEqual(freshen(picks, undefined, NOW).filter((p) => p.gone).map((p) => p.fixtureId), ['-1'], 'nothing is ruled out while the list loads');
});

test('a slip shows the return the server will pay, and why a stake is refused', () => {
  const legs = [pickOn(1, { odds: 1.33 }), pickOn(2, { odds: 1.47 }), pickOn(3, { odds: 2.09 })];
  assert.equal(slipOdds(legs), 4.09);
  assert.equal(slipReturn(legs, 5000), 20430, 'from the full odds, not the rounded ones');
  assert.equal(slipReturn([pickOn(1, { odds: 90 })], 5000), 250_000);
  assert.equal(slipReturn([pickOn(1, { odds: 2.3 })], 100), 230, 'not 229, whatever the computer makes of 2.3');
  assert.equal(stakeProblem(100, 500), null);
  assert.equal(stakeProblem(501, 500, 'naira'), 'You have ₦500');
  assert.deepEqual([stakeProblem(0, 500), stakeProblem(501, 500), stakeProblem(5001, 9000)], [
    'The smallest stake is 10 pts', 'You have 500 pts', 'The biggest stake is 5,000 pts',
  ]);
});

test('matches are grouped by day then league, and same-named leagues stay apart', () => {
  // Local times, so the days are the same wherever this runs.
  const at = (day, hour) => new Date(2027, 0, day, hour).toISOString();
  const game = (id, country, league, kickoff) => ({ id, country, league, kickoff });
  const list = [
    game('a', 'England', 'Premier League', at(1, 15)),
    game('b', 'Ghana', 'Premier League', at(1, 13)),
    game('c', 'England', 'Premier League', at(1, 12)),
    game('d', 'England', 'Premier League', at(2, 1)),
    game('e', null, 'Club Friendlies', at(1, 23)),
  ];
  assert.deepEqual(matchSections(list).map((s) => [dayOf(s.kickoff).slice(-2), s.country, s.data.map((m) => m.id).join('')]), [
    ['01', 'England', 'ca'], ['01', 'Ghana', 'b'], ['01', null, 'e'], ['02', 'England', 'd'],
  ]);
  assert.deepEqual(leagueChoices(list).map((c) => [c.country, c.count]), [[null, 1], ['England', 3], ['Ghana', 1]]);
  const ids = (f) => filterMatches(list, f).map((m) => m.id).join('');
  assert.equal(ids({ day: null, leagues: [] }), 'abcde');
  assert.equal(ids({ day: '2027-01-01', leagues: [leagueOf(list[0])] }), 'ac');
  assert.equal(ids({ day: null, leagues: [leagueOf(list[1]), leagueOf(list[4])] }), 'be');
});

test('points and naira are never written the same way', () => {
  assert.deepEqual([amount(1500, 'points'), amount(1500, 'naira')], ['1,500 pts', '₦1,500']);
});

test('the bets on a game fall into tabs and sections, in an order people expect', () => {
  const o = (market, selection) => ({ market, selection, label: selection, odds: 2, chance: 0.5 });
  const board = boardOf([
    o('Over/Under', 'Over 2.5'), o('Over/Under', 'Under 2.5'), o('Over/Under', 'Under 0.5'), o('Over/Under', 'Over 0.5'),
    o('1X2', 'Away'), o('1X2', 'Home'), o('1X2', 'Draw'), o('Double Chance', 'X2'), o('Double Chance', '12'), o('Double Chance', '1X'), o('Handicap', 'Away +1'), o('Handicap', 'Home +1'), o('Handicap', 'Home -1'),
    o('Correct Score', '0-1'), o('Correct Score', '2-0'), o('Correct Score', '1-0'), o('Correct Score', '0-0'),
    o('Half-time/Full-time', 'Draw/Home'), o('Half-time/Full-time', 'Home/Away'), o('Half-time/Full-time', 'Home/Home'),
    o('Something new', 'Yes'),
  ]);
  assert.deepEqual(board.map((t) => [t.tab, t.sections.map((s) => s.options.map((x) => x.selection))]), [
    ['Main', [['Home', 'Draw', 'Away'], ['1X', '12', 'X2'], ['Home -1', 'Home +1', 'Away +1']]],
    ['Goals', [['Over 0.5', 'Under 0.5', 'Over 2.5', 'Under 2.5']]],
    ['Scores', [['0-0', '1-0', '0-1', '2-0']]],
    ['Combos', [['Home/Home', 'Home/Away', 'Draw/Home']]],
  ]);
  const teams = { homeTeam: 'Arsenal', awayTeam: 'Chelsea' };
  assert.deepEqual([o('1X2', 'Home'), o('Handicap', 'Away -1'), o('Half-time/Full-time', 'Draw/Home'), o('Result & Goals', 'Away/Over 2.5')].map((x) => shortLabel(x, teams)),
    ['Arsenal', '2 (-1)', 'X / 1', '2, over 2.5']);
  assert.deepEqual(listMarket('goals').cells('1.5').map((c) => c[2]), ['Over 1.5', 'Under 1.5']);
  for (const id of Object.keys(LIST_MARKETS)) assert.ok(listMarket(id).cells('2.5').length <= 3, `${id} fits the row`);
});
