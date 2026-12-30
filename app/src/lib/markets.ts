import type { MatchOption } from './matches';

/** How bets are laid out: the columns of the match list, and the sections of a match's own page. */

type Cell = readonly [short: string, market: string, selection: string];
interface ListMarket {
  label: string;
  /** Goal lines to choose from, for bets that have several. */
  lines?: readonly string[];
  cells: (line: string) => readonly Cell[];
}
const sides = (market: string): Cell[] => [['1', market, 'Home'], ['X', market, 'Draw'], ['2', market, 'Away']];

export const LIST_MARKETS = {
  result: { label: 'Result', cells: () => sides('1X2') },
  picks: { label: 'Our picks', cells: () => [] },
  goals: {
    label: 'Goals',
    lines: ['0.5', '1.5', '2.5', '3.5', '4.5', '5.5'],
    cells: (l) => [[`Over ${l}`, 'Over/Under', `Over ${l}`], [`Under ${l}`, 'Over/Under', `Under ${l}`]],
  },
  both: { label: 'Both score', cells: () => [['Yes', 'Both Teams to Score', 'Yes'], ['No', 'Both Teams to Score', 'No']] },
  double: { label: 'Double chance', cells: () => [['1X', 'Double Chance', '1X'], ['12', 'Double Chance', '12'], ['X2', 'Double Chance', 'X2']] },
  noDraw: { label: 'Draw no bet', cells: () => [['1', 'Draw No Bet', 'Home'], ['2', 'Draw No Bet', 'Away']] },
  half: { label: '1st half', cells: () => sides('1st Half Result') },
} satisfies Record<string, ListMarket>;
export type MarketTab = keyof typeof LIST_MARKETS;
export const DEFAULT_LINE = '2.5';
export const listMarket = (tab: MarketTab): ListMarket => LIST_MARKETS[tab];

const TABS = ['Main', 'Goals', 'Halves', 'Scores', 'Combos'] as const;
export type BoardTab = (typeof TABS)[number];
interface Section {
  market: string;
  title: string;
  tab: BoardTab;
  columns: 2 | 3;
  /** One line that explains a bet people may not know. */
  hint?: string;
}
const SECTIONS: Section[] = [
  { market: '1X2', title: 'Result', tab: 'Main', columns: 3 },
  { market: 'Double Chance', title: 'Double chance', tab: 'Main', columns: 3 },
  { market: 'Draw No Bet', title: 'Draw no bet', tab: 'Main', columns: 2, hint: 'A draw gives your stake back.' },
  { market: 'Both Teams to Score', title: 'Both teams to score', tab: 'Main', columns: 2 },
  { market: 'Handicap', title: 'Handicap', tab: 'Main', columns: 3, hint: 'The home team starts with these goals added or taken away.' },
  { market: 'Over/Under', title: 'Total goals', tab: 'Goals', columns: 2 },
  { market: 'Home Goals', title: 'Home team goals', tab: 'Goals', columns: 2 },
  { market: 'Away Goals', title: 'Away team goals', tab: 'Goals', columns: 2 },
  { market: 'Odd/Even', title: 'Odd or even goals', tab: 'Goals', columns: 2, hint: 'No goals counts as even.' },
  { market: '1st Half Result', title: '1st half result', tab: 'Halves', columns: 3 },
  { market: '1st Half Double Chance', title: '1st half double chance', tab: 'Halves', columns: 3 },
  { market: '1st Half Goals', title: '1st half goals', tab: 'Halves', columns: 2 },
  { market: '1st Half Both Score', title: 'Both score in the 1st half', tab: 'Halves', columns: 2 },
  { market: '2nd Half Result', title: '2nd half result', tab: 'Halves', columns: 3, hint: 'Only goals after half-time count.' },
  { market: '2nd Half Goals', title: '2nd half goals', tab: 'Halves', columns: 2 },
  { market: 'Highest Scoring Half', title: 'Half with more goals', tab: 'Halves', columns: 3 },
  { market: 'Correct Score', title: 'Correct score', tab: 'Scores', columns: 3 },
  { market: 'Half-time/Full-time', title: 'Half-time / full-time', tab: 'Combos', columns: 3, hint: 'Who leads at half-time, then who wins.' },
  { market: 'Result & Both Score', title: 'Result and both teams score', tab: 'Combos', columns: 2 },
  { market: 'Result & Goals', title: 'Result and total goals', tab: 'Combos', columns: 2 },
  { market: 'Home Win to Nil', title: 'Home win without conceding', tab: 'Combos', columns: 2 },
  { market: 'Away Win to Nil', title: 'Away win without conceding', tab: 'Combos', columns: 2 },
];

const SIDE: Record<string, string> = { Home: '1', Draw: 'X', Away: '2' };
const ORDER = ['Home', '1X', 'Yes', 'Odd', '1st Half', 'Draw', '12', 'Away', 'X2', 'No', 'Even', '2nd Half'];
const place = (word: string) => (ORDER.includes(word) ? ORDER.indexOf(word) : ORDER.length);
const lineOf = (selection: string) => Number(selection.match(/ ([+-]?\d+(?:\.\d+)?)$/)?.[1] ?? 0);

/** The words on a button. The full wording shows once it is picked. */
export function shortLabel(o: { market: string; selection: string }, t: { homeTeam: string; awayTeam: string }): string {
  const { market, selection: s } = o;
  if (['1X2', 'Draw No Bet', '1st Half Result', '2nd Half Result'].includes(market)) return s === 'Home' ? t.homeTeam : s === 'Away' ? t.awayTeam : s;
  if (market === 'Handicap') return `${SIDE[s.split(' ')[0]!]} (${s.split(' ')[1]})`;
  if (market === 'Half-time/Full-time') return s.split('/').map((x) => SIDE[x]).join(' / ');
  if (market === 'Result & Both Score') return `${SIDE[s.split('/')[0]!]}, ${s.endsWith('Yes') ? 'both score' : 'not both'}`;
  if (market === 'Result & Goals') return `${SIDE[s.split('/')[0]!]}, ${s.split('/')[1]!.toLowerCase()}`;
  if (market === 'Highest Scoring Half') return s === 'Draw' ? 'Same' : s;
  return s;
}

const inOrder = (market: string) => (a: MatchOption, b: MatchOption) => {
  if (market === 'Correct Score') {
    const [ah, aa, bh, ba] = `${a.selection}-${b.selection}`.split('-').map(Number) as [number, number, number, number];
    return ah + aa - (bh + ba) || bh - ah;
  }
  const [a1 = '', a2 = ''] = a.selection.split(/[/ ]/);
  const [b1 = '', b2 = ''] = b.selection.split(/[/ ]/);
  const line = lineOf(a.selection) - lineOf(b.selection);
  const sameLine = line || place(a.selection) - place(b.selection) || place(a1) - place(b1) || place(a2) - place(b2);
  return sameLine || a.selection.localeCompare(b.selection);
};

export interface BoardSection extends Section {
  options: MatchOption[];
}
/** A game's bets, sorted into tabs and sections. Empty ones are left out. */
export function boardOf(options: MatchOption[]): Array<{ tab: BoardTab; sections: BoardSection[] }> {
  const sections = SECTIONS.map((s) => ({ ...s, options: options.filter((o) => o.market === s.market).sort(inOrder(s.market)) }));
  return TABS.map((tab) => ({ tab, sections: sections.filter((s) => s.tab === tab && s.options.length) })).filter((t) => t.sections.length);
}
