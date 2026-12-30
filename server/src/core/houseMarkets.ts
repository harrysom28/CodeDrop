import type { Option } from './forecast.js';
import { settleMarket } from './markets.js';
import type { LegResult } from './types.js';

/**
 * The extra bet types we offer when bookmakers price a game: how to read their odds, what to call each
 * bet, and what wins it. Every one is decided by the half-time and 90-minute scores alone.
 *
 * Kept apart from settleMarket, which reads tipsters' slips in any bookie's wording and must stay strict.
 */

export interface GameScore {
  home: number;
  away: number;
  /** Goals at half-time. Not always known. */
  halfTime?: { home: number; away: number };
}
interface Goals {
  home: number;
  away: number;
}
interface Teams {
  homeTeam: string;
  awayTeam: string;
}
interface BookmakerBets {
  bets: Array<{ id: number; values: Array<{ value: string | number; odd: string }> }>;
}
/** Average odds and margin-free chance, by `market|selection`. */
export type ExtraPrices = Record<string, { odds: number; chance: number }>;

type Period = 'full' | 'first' | 'second';
interface HouseMarket {
  market: string;
  /** The bet's number at API-Football. */
  bet: number;
  period: Period | 'both';
  /** Their wording for each choice, in groups where exactly `winners` of the choices come true. */
  groups: string[][];
  winners?: number;
  /** Every score they quote counts towards the margin, though only some are offered. */
  open?: RegExp;
  /** Priced to work out the margin, but not offered. */
  hide?: string[];
  selection?: (value: string) => string;
  label: (selection: string, t: Teams) => string;
  won: (selection: string, g: Goals, s: GameScore) => boolean;
}

const RESULT = ['Home', 'Draw', 'Away'];
const YES_NO = ['Yes', 'No'];
const DOUBLE: Record<string, string> = { 'Home/Draw': '1X', 'Home/Away': '12', 'Draw/Away': 'X2' };
const overUnder = (...lines: number[]) => lines.map((l) => [`Over ${l}`, `Under ${l}`]);

const resultOf = (g: Goals) => (g.home > g.away ? 'Home' : g.home < g.away ? 'Away' : 'Draw');
const beats = (selection: string, goals: number) => {
  const [side, line] = selection.split(' ');
  return side === 'Over' ? goals > Number(line) : goals < Number(line);
};
const total = (g: Goals) => g.home + g.away;
const yes = (selection: string, happened: boolean) => (selection === 'Yes') === happened;
const doubleWon = (sel: string, g: Goals) => sel !== { Home: 'X2', Draw: '12', Away: '1X' }[resultOf(g)];
const named = (side: string, t: Teams) => (side === 'Home' ? t.homeTeam : side === 'Away' ? t.awayTeam : 'Draw');
const toWin = (side: string, t: Teams) => (side === 'Draw' ? 'Draw' : `${named(side, t)} to win`);
const doubleLabel = (sel: string, t: Teams) =>
  sel === '1X' ? `${t.homeTeam} or draw` : sel === 'X2' ? `${t.awayTeam} or draw` : `${t.homeTeam} or ${t.awayTeam} to win`;
const signed = (n: number) => (n > 0 ? `+${n}` : String(n));

const HOUSE_MARKETS: HouseMarket[] = [
  { market: 'Over/Under', bet: 5, period: 'full', groups: overUnder(0.5, 1.5, 3.5, 4.5, 5.5), label: (s) => `${s} goals`, won: (s, g) => beats(s, total(g)) },
  {
    market: 'Both Teams to Score', bet: 8, period: 'full', groups: [YES_NO],
    label: (s) => (s === 'Yes' ? 'Both teams to score' : 'Not both teams to score'),
    won: (s, g) => yes(s, g.home > 0 && g.away > 0),
  },
  { market: 'Odd/Even', bet: 21, period: 'full', groups: [['Odd', 'Even']], label: (s) => `${s} number of goals`, won: (s, g) => (s === 'Odd') === (total(g) % 2 === 1) },
  {
    market: 'Correct Score', bet: 10, period: 'full', groups: [], open: /^[0-4]:[0-4]$/,
    selection: (v) => v.replace(':', '-'), label: (s) => `Final score ${s}`, won: (s, g) => s === `${g.home}-${g.away}`,
  },
  // Their line is always the home side's head start: "Away -1" is the away side winning once home loses a goal.
  {
    market: 'Handicap', bet: 9, period: 'full', groups: [-2, -1, 1, 2].map((n) => RESULT.map((r) => `${r} ${signed(n)}`)),
    label: (s, t) => {
      const [side, line] = s.split(' ') as [string, string];
      return side === 'Home' ? `${t.homeTeam} (${line})` : side === 'Away' ? `${t.awayTeam} (${signed(-Number(line))})` : `Draw (${t.homeTeam} ${line})`;
    },
    won: (s, g) => {
      const [side, line] = s.split(' ');
      return side === resultOf({ home: g.home + Number(line), away: g.away });
    },
  },
  {
    market: 'Result & Both Score', bet: 24, period: 'full', groups: [RESULT.flatMap((r) => YES_NO.map((y) => `${r}/${y}`))],
    label: (s, t) => {
      const [side, both] = s.split('/') as [string, string];
      return `${toWin(side, t)}, ${both === 'Yes' ? 'both score' : 'not both score'}`;
    },
    won: (s, g) => {
      const [side, both] = s.split('/');
      return side === resultOf(g) && yes(both!, g.home > 0 && g.away > 0);
    },
  },
  {
    market: 'Result & Goals', bet: 25, period: 'full', groups: [1.5, 2.5, 3.5].map((l) => RESULT.flatMap((r) => [`${r}/Over ${l}`, `${r}/Under ${l}`])),
    label: (s, t) => {
      const [side, goals] = s.split('/') as [string, string];
      return `${toWin(side, t)}, ${goals.toLowerCase()} goals`;
    },
    won: (s, g) => {
      const [side, goals] = s.split('/');
      return side === resultOf(g) && beats(goals!, total(g));
    },
  },
  { market: 'Home Goals', bet: 16, period: 'full', groups: overUnder(0.5, 1.5, 2.5), label: (s, t) => `${t.homeTeam} ${s.toLowerCase()} goals`, won: (s, g) => beats(s, g.home) },
  { market: 'Away Goals', bet: 17, period: 'full', groups: overUnder(0.5, 1.5, 2.5), label: (s, t) => `${t.awayTeam} ${s.toLowerCase()} goals`, won: (s, g) => beats(s, g.away) },
  { market: 'Home Win to Nil', bet: 29, period: 'full', groups: [YES_NO], hide: ['No'], label: (_s, t) => `${t.homeTeam} to win without conceding`, won: (s, g) => yes(s, g.home > 0 && g.away === 0) },
  { market: 'Away Win to Nil', bet: 30, period: 'full', groups: [YES_NO], hide: ['No'], label: (_s, t) => `${t.awayTeam} to win without conceding`, won: (s, g) => yes(s, g.away > 0 && g.home === 0) },

  { market: '1st Half Result', bet: 13, period: 'first', groups: [RESULT], label: (s, t) => (s === 'Draw' ? 'Level at half-time' : `${named(s, t)} ahead at half-time`), won: (s, g) => s === resultOf(g) },
  { market: '1st Half Double Chance', bet: 20, period: 'first', groups: [Object.keys(DOUBLE)], winners: 2, selection: (v) => DOUBLE[v]!, label: (s, t) => `1st half: ${doubleLabel(s, t)}`, won: doubleWon },
  { market: '1st Half Goals', bet: 6, period: 'first', groups: overUnder(0.5, 1.5, 2.5), label: (s) => `1st half: ${s.toLowerCase()} goals`, won: (s, g) => beats(s, total(g)) },
  { market: '1st Half Both Score', bet: 34, period: 'first', groups: [YES_NO], label: (s) => `1st half: ${s === 'Yes' ? 'both teams score' : 'not both teams score'}`, won: (s, g) => yes(s, g.home > 0 && g.away > 0) },
  { market: '2nd Half Result', bet: 3, period: 'second', groups: [RESULT], label: (s, t) => `2nd half: ${toWin(s, t)}`, won: (s, g) => s === resultOf(g) },
  { market: '2nd Half Goals', bet: 26, period: 'second', groups: overUnder(0.5, 1.5, 2.5), label: (s) => `2nd half: ${s.toLowerCase()} goals`, won: (s, g) => beats(s, total(g)) },
  {
    market: 'Half-time/Full-time', bet: 7, period: 'both', groups: [RESULT.flatMap((a) => RESULT.map((b) => `${a}/${b}`))],
    label: (s, t) => {
      const [half, full] = s.split('/') as [string, string];
      return `Half-time ${named(half, t)}, full-time ${named(full, t)}`;
    },
    won: (s, g, all) => s === `${resultOf(all.halfTime!)}/${resultOf(g)}`,
  },
  {
    market: 'Highest Scoring Half', bet: 11, period: 'both', groups: [['1st Half', 'Draw', '2nd Half']],
    label: (s) => (s === 'Draw' ? 'Same goals in each half' : `More goals in the ${s.toLowerCase()}`),
    won: (s, g, all) => {
      const first = total(all.halfTime!);
      const second = total(g) - first;
      return s === (first > second ? '1st Half' : first < second ? '2nd Half' : 'Draw');
    },
  },
];

/** Down to two decimals. Computers hold 2.30 × 100 as 229.99…, so a plain floor would shave a cent off fair prices. */
export const roundOdds = (odds: number) => Math.floor(odds * 100 + 1e-6) / 100;

const BY_NAME = new Map(HOUSE_MARKETS.map((m) => [m.market, m]));
const average = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;

/** Averages bookmakers' odds for each bet, and takes their margin out to get its chance. */
export function extraPrices(bookmakers: BookmakerBets[]): ExtraPrices {
  const out: ExtraPrices = {};
  for (const m of HOUSE_MARKETS) {
    const quotes = bookmakers.flatMap((b) => {
      const bet = b.bets.find((x) => x.id === m.bet);
      if (!bet) return [];
      return [new Map(bet.values.map((v) => [String(v.value), Number(v.odd)] as const).filter(([, o]) => Number.isFinite(o) && o > 1))];
    });
    // An open group is whatever scores are quoted; a fixed one only counts bookmakers who price all of it.
    const groups = m.open ? [[...new Set(quotes.flatMap((q) => [...q.keys()]))]] : m.groups;
    for (const group of groups) {
      const full = m.open ? quotes.filter((q) => q.size >= 10) : quotes.filter((q) => group.every((v) => q.has(v)));
      if (!full.length) continue;
      const priced = group.flatMap((value) => {
        const odds = full.flatMap((q) => q.get(value) ?? []);
        return odds.length ? [{ value, odds: average(odds) }] : [];
      });
      const sum = priced.reduce((a, p) => a + 1 / p.odds, 0);
      for (const p of priced) {
        if (m.hide?.includes(p.value) || (m.open && !m.open.test(p.value))) continue;
        const chance = ((m.winners ?? 1) / p.odds) / sum;
        out[`${m.market}|${m.selection?.(p.value) ?? p.value}`] = { odds: p.odds, chance };
      }
    }
  }
  return out;
}

/** The extra bets on a game, worded for people. */
export function extraOptions(game: Teams, prices: ExtraPrices): Option[] {
  return Object.entries(prices).flatMap(([key, { odds, chance }]) => {
    const [market, selection] = key.split('|') as [string, string];
    const price = roundOdds(odds);
    return price >= 1.02 && chance < 1 ? [{ market, selection, label: BY_NAME.get(market)!.label(selection, game), odds: price, chance }] : [];
  });
}

/** What happened to a bet we offered. Pending when it depends on a half-time score we don't have. */
export function settleOption(market: string, selection: string, score: GameScore): LegResult {
  const m = BY_NAME.get(market);
  if (!m) return settleMarket(market, selection, { ...score, finished: true });
  const { halfTime } = score;
  if (m.period !== 'full' && !halfTime) return 'pending';
  const goals =
    m.period === 'first' ? halfTime! : m.period === 'second' ? { home: score.home - halfTime!.home, away: score.away - halfTime!.away } : score;
  return m.won(selection, goals, score) ? 'won' : 'lost';
}
