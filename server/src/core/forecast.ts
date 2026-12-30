import { extraOptions, roundOdds, type ExtraPrices } from './houseMarkets.js';

/**
 * Match forecasts from real results and bookmaker odds.
 *
 * Two opinions are blended. The market's comes from average bookmaker odds with their margin taken out.
 * Ours comes from how many goals (and, where known, expected goals) each side has scored and let in,
 * recent games counting more. The market is usually the better judge, so it carries most of the weight:
 * see MODEL_WEIGHT.
 */

export interface PlayedMatch {
  homeTeam: string;
  awayTeam: string;
  kickoff: Date;
  homeGoals: number;
  awayGoals: number;
  homeXg?: number;
  awayXg?: number;
}

/** Average decimal odds across bookmakers. */
export interface MarketOdds {
  home: number;
  draw: number;
  away: number;
  over25?: number;
  under25?: number;
  /** Every other bet bookmakers price on the game. */
  extra?: ExtraPrices;
}

export interface Chances {
  home: number;
  draw: number;
  away: number;
  over25: number;
  under25: number;
}

/** How much our own goals model counts against the market. */
export const MODEL_WEIGHT = 0.1;
/** Below this many games for either side our model says nothing and the market stands alone. */
export const MIN_GAMES = 5;
/** A game this long ago counts half as much as one today. */
const HALF_LIFE_DAYS = 120;
/** Every team starts as an average one, worth this many games. Stops a hot fortnight running wild. */
const PRIOR_GAMES = 6;
const MAX_GOALS = 10;
const DAY = 86_400_000;

export interface FormGame {
  opponent: string;
  venue: 'home' | 'away';
  scored: number;
  conceded: number;
  result: 'W' | 'D' | 'L';
  date: string;
}

/** A team's latest league games, newest first. */
export function recentForm(team: string, matches: PlayedMatch[], before: Date, count = 5): FormGame[] {
  return matches
    .filter((m) => m.kickoff < before && (m.homeTeam === team || m.awayTeam === team))
    .sort((a, b) => b.kickoff.getTime() - a.kickoff.getTime())
    .slice(0, count)
    .map((m) => {
      const home = m.homeTeam === team;
      const scored = home ? m.homeGoals : m.awayGoals;
      const conceded = home ? m.awayGoals : m.homeGoals;
      return {
        opponent: home ? m.awayTeam : m.homeTeam,
        venue: home ? 'home' : 'away',
        scored,
        conceded,
        result: scored > conceded ? 'W' : scored < conceded ? 'L' : 'D',
        date: m.kickoff.toISOString(),
      };
    });
}

/** What the odds say, with the bookmakers' margin removed. */
export function marketChances(odds: MarketOdds): Partial<Chances> {
  const sum = 1 / odds.home + 1 / odds.draw + 1 / odds.away;
  const out: Partial<Chances> = { home: 1 / odds.home / sum, draw: 1 / odds.draw / sum, away: 1 / odds.away / sum };
  if (odds.over25 && odds.under25) {
    const goals = 1 / odds.over25 + 1 / odds.under25;
    out.over25 = 1 / odds.over25 / goals;
    out.under25 = 1 / odds.under25 / goals;
  }
  return out;
}

/** Goals each side should score, from league games before `at`. Undefined when either side is too new. */
export function expectedGoals(homeTeam: string, awayTeam: string, matches: PlayedMatch[], at: Date) {
  const past = matches.filter((m) => m.kickoff < at);
  const weight = (m: PlayedMatch) => 0.5 ** ((at.getTime() - m.kickoff.getTime()) / DAY / HALF_LIFE_DAYS);
  // Expected goals describe a performance better than the score alone; use both when we have them.
  const goals = (scored: number, xg?: number) => (xg === undefined ? scored : (scored + 2 * xg) / 3);

  let total = 0;
  let homeSum = 0;
  let awaySum = 0;
  for (const m of past) {
    const w = weight(m);
    total += w;
    homeSum += w * goals(m.homeGoals, m.homeXg);
    awaySum += w * goals(m.awayGoals, m.awayXg);
  }
  if (!total || !homeSum || !awaySum) return undefined;
  const homeAvg = homeSum / total;
  const awayAvg = awaySum / total;

  const rate = (team: string) => {
    let games = 0;
    let w = PRIOR_GAMES;
    let attack = PRIOR_GAMES;
    let defence = PRIOR_GAMES;
    for (const m of past) {
      const home = m.homeTeam === team;
      if (!home && m.awayTeam !== team) continue;
      const k = weight(m);
      const hg = goals(m.homeGoals, m.homeXg) / homeAvg;
      const ag = goals(m.awayGoals, m.awayXg) / awayAvg;
      games++;
      w += k;
      attack += k * (home ? hg : ag);
      defence += k * (home ? ag : hg);
    }
    return { games, attack: attack / w, defence: defence / w };
  };
  const h = rate(homeTeam);
  const a = rate(awayTeam);
  if (h.games < MIN_GAMES || a.games < MIN_GAMES) return undefined;
  return { home: homeAvg * h.attack * a.defence, away: awayAvg * a.attack * h.defence };
}

/** Chances of each result when goals arrive at these average rates. */
export function goalChances(rates: { home: number; away: number }): Chances {
  const spread = (rate: number) => {
    const p = [Math.exp(-rate)];
    for (let k = 1; k <= MAX_GOALS; k++) p.push((p[k - 1]! * rate) / k);
    return p;
  };
  const h = spread(rates.home);
  const a = spread(rates.away);
  const c = { home: 0, draw: 0, away: 0, over25: 0, under25: 0 };
  let total = 0;
  for (let i = 0; i <= MAX_GOALS; i++) {
    for (let j = 0; j <= MAX_GOALS; j++) {
      const p = h[i]! * a[j]!;
      total += p;
      c[i > j ? 'home' : i < j ? 'away' : 'draw'] += p;
      c[i + j > 2 ? 'over25' : 'under25'] += p;
    }
  }
  for (const k of Object.keys(c) as Array<keyof Chances>) c[k] /= total;
  return c;
}

/** The market's view and ours together. Without a market price for goals, no goals forecast is given. */
export function blend(market: Partial<Chances>, model: Chances | undefined, weight = MODEL_WEIGHT): Partial<Chances> {
  if (!model) return market;
  const out: Partial<Chances> = {};
  for (const k of Object.keys(market) as Array<keyof Chances>) out[k] = (1 - weight) * market[k]! + weight * model[k];
  return out;
}

export interface Option {
  market: string;
  selection: string;
  label: string;
  odds: number;
  chance: number;
}

/** What the house keeps on average when no bookmaker prices the game and we set the odds ourselves. */
const HOUSE_MARGIN = 0.05;

/** Everything we'd let someone play on a game, with our chance of it landing. */
export function matchOptions(
  game: { homeTeam: string; awayTeam: string },
  odds: MarketOdds | undefined,
  c: Partial<Chances>,
): Option[] {
  const out: Option[] = [];
  const add = (market: Option['market'], selection: string, label: string, chance: number | undefined, bookies?: number) => {
    if (!chance) return;
    const price = roundOdds(bookies ?? (1 - HOUSE_MARGIN) / chance);
    if (price >= 1.02) out.push({ market, selection, label, odds: price, chance });
  };
  /** The price of covering both results: what splitting one stake between them would pay. */
  const either = (a?: number, b?: number) => (a && b ? 1 / (1 / a + 1 / b) : undefined);
  const both = (a?: number, b?: number) => (a && b ? a + b : undefined);
  add('1X2', 'Home', `${game.homeTeam} to win`, c.home, odds?.home);
  add('1X2', 'Draw', 'Draw', c.draw, odds?.draw);
  add('1X2', 'Away', `${game.awayTeam} to win`, c.away, odds?.away);
  add('Double Chance', '1X', `${game.homeTeam} or draw`, both(c.home, c.draw), either(odds?.home, odds?.draw));
  add('Double Chance', 'X2', `${game.awayTeam} or draw`, both(c.away, c.draw), either(odds?.away, odds?.draw));
  add('Double Chance', '12', `${game.homeTeam} or ${game.awayTeam} to win`, both(c.home, c.away), either(odds?.home, odds?.away));
  // A draw gives the stake back, so the chance is out of the games that don't end level.
  const decided = both(c.home, c.away);
  const noDraw = (price?: number) => price && price * (1 - 1 / odds!.draw);
  add('Draw No Bet', 'Home', `${game.homeTeam}, draw no bet`, decided && c.home! / decided, noDraw(odds?.home));
  add('Draw No Bet', 'Away', `${game.awayTeam}, draw no bet`, decided && c.away! / decided, noDraw(odds?.away));
  add('Over/Under', 'Over 2.5', 'Over 2.5 goals', c.over25, odds?.over25);
  add('Over/Under', 'Under 2.5', 'Under 2.5 goals', c.under25, odds?.under25);
  return [...out, ...extraOptions(game, odds?.extra ?? {})];
}

/** Shorter than this pays almost nothing for a real risk of losing the whole slip. */
const MIN_PICK_ODDS = 1.2;

/** What our own picks choose from. Fixed, so adding bet types never changes what our record measures. */
const PICKED = new Set(['1X2|Home', '1X2|Draw', '1X2|Away', 'Double Chance|1X', 'Double Chance|X2', 'Over/Under|Over 2.5', 'Over/Under|Under 2.5']);
const forPicks = (options: Option[]) => options.filter((o) => o.odds >= MIN_PICK_ODDS && PICKED.has(`${o.market}|${o.selection}`));

/** The one pick we'd stand behind: the likeliest outcome that still pays something. */
export function bestPick(options: Option[]): Option | undefined {
  return forPicks(options).sort((a, b) => b.chance - a.chance)[0];
}

// ── Slips ────────────────────────────────────────────────────────────────────

export interface SlipGame {
  id: string;
  options: Option[];
}
export interface SlipLeg extends Option {
  gameId: string;
}
export interface Slip {
  legs: SlipLeg[];
  odds: number;
  /** Chance that every leg lands, if the games don't affect each other. */
  chance: number;
}

/** More games than this and a slip is a lottery ticket. */
export const MAX_SLIP_LEGS = 10;

function toSlip(legs: SlipLeg[]): Slip {
  return {
    legs,
    odds: Math.round(legs.reduce((a, l) => a * l.odds, 1) * 100) / 100,
    chance: legs.reduce((a, l) => a * l.chance, 1),
  };
}

/** The likeliest `count` picks, one per game. */
export function slipOfGames(games: SlipGame[], count: number): Slip | undefined {
  const legs = games
    .flatMap((g) => {
      const pick = bestPick(g.options);
      return pick ? [{ ...pick, gameId: g.id }] : [];
    })
    .sort((a, b) => b.chance - a.chance)
    .slice(0, count);
  return legs.length === count ? toSlip(legs) : undefined;
}

/** Reaches `target` odds with the picks that give up the least chance for the odds they add. */
export function slipForOdds(games: SlipGame[], target: number): Slip | undefined {
  const cost = (o: Option) => Math.log(1 / o.chance) / Math.log(o.odds);
  const best = games
    .flatMap((g) => {
      const o = forPicks(g.options).filter((x) => x.chance >= 0.4).sort((a, b) => cost(a) - cost(b))[0];
      return o ? [{ ...o, gameId: g.id }] : [];
    })
    .sort((a, b) => cost(a) - cost(b));
  const legs: SlipLeg[] = [];
  let odds = 1;
  for (const leg of best) {
    if (odds >= target || legs.length === MAX_SLIP_LEGS) break;
    legs.push(leg);
    odds *= leg.odds;
  }
  return odds >= target ? toSlip(legs) : undefined;
}

// ── Reasons ──────────────────────────────────────────────────────────────────

/** Plain facts from the two teams' recent games. Never a claim the numbers don't show. */
export function formFacts(team: string, form: FormGame[]): string[] {
  const n = form.length;
  if (n < 3) return [];
  const count = (r: FormGame['result']) => form.filter((g) => g.result === r).length;
  const goals = form.reduce((a, g) => a + g.scored + g.conceded, 0) / n;
  const facts = [`${team} won ${count('W')}, drew ${count('D')} and lost ${count('L')} of their last ${n}.`];
  facts.push(`Their last ${n} averaged ${goals.toFixed(1)} goals a game.`);
  return facts;
}
