import type { LegResult } from './types.js';

/**
 * Maps a 90-minute scoreline to a leg result, for an allow-list of full-time goal markets.
 *
 * The market AND the selection must both be recognised in full. Everything else (corners, cards,
 * half-times, team totals, handicaps, combos, "incl. extra time") returns 'pending' for an admin to
 * settle by hand, because we don't hold the data that decides it. Never loosen these to a partial match.
 */

export interface Scoreline {
  /** Goals after 90 minutes plus stoppage time. Never extra time or penalties. */
  home: number;
  away: number;
  /** True once the 90-minute score is final. */
  finished: boolean;
}

const MATCH_RESULT = /^(1x2|match result|full ?time result|ft result|result|match winner)$/;
const DOUBLE_CHANCE = /^(double chance|dc)$/;
const DRAW_NO_BET = /^(draw no bet|dnb)$/;
const BOTH_SCORE = /^(btts|both teams to score|gg ?\/ ?ng|goal ?goal|goal ?\/ ?no ?goal)$/;
const GOAL_TOTAL = /^(?:over ?\/ ?under|o ?\/ ?u|total goals|total)(?: goals)?(?: \(?(?:total=)?(\d+(?:\.\d+)?)\)?)?(?: goals)?$/;
const GOAL_SIDE = /^(over|under|ov|un|o|u) ?\(?(\d+(?:\.\d+)?)?\)?(?: goals)?$/;

const HOME = /^(1|home|home win|w1)$/;
const AWAY = /^(2|away|away win|w2)$/;
const DRAW = /^(x|draw)$/;
const HOME_OR_DRAW = /^(1x|1 ?\/ ?x|home (or|\/) draw|home\/draw)$/;
const HOME_OR_AWAY = /^(12|1 ?\/ ?2|home (or|\/) away|home\/away)$/;
const DRAW_OR_AWAY = /^(x2|x ?\/ ?2|draw (or|\/) away|draw\/away)$/;

const won = (yes: boolean): LegResult => (yes ? 'won' : 'lost');
const clean = (s: string) => s.toLowerCase().replace(/\s+/g, ' ').trim();

type Outcome =
  | { market: 'result' | 'double chance' | 'draw no bet'; pick: 'home' | 'draw' | 'away' }
  | { market: 'both score'; pick: 'yes' | 'no' }
  | { market: 'total'; pick: 'over' | 'under'; line: number };

/** What a leg bets on, whatever the bookie calls it. For double chance, `pick` is the side left out. */
function parseOutcome(market: string, selection: string): Outcome | undefined {
  const m = clean(market);
  const s = clean(selection);
  const side = HOME.test(s) ? 'home' : AWAY.test(s) ? 'away' : DRAW.test(s) ? 'draw' : undefined;

  if (MATCH_RESULT.test(m)) return side && { market: 'result', pick: side };
  if (DRAW_NO_BET.test(m)) return side && side !== 'draw' ? { market: 'draw no bet', pick: side } : undefined;
  if (DOUBLE_CHANCE.test(m)) {
    const out = HOME_OR_DRAW.test(s) ? 'away' : HOME_OR_AWAY.test(s) ? 'draw' : DRAW_OR_AWAY.test(s) ? 'home' : undefined;
    return out && { market: 'double chance', pick: out };
  }
  if (BOTH_SCORE.test(m)) {
    if (/^(yes|gg|goal)$/.test(s)) return { market: 'both score', pick: 'yes' };
    if (/^(no|ng|no ?goal)$/.test(s)) return { market: 'both score', pick: 'no' };
    return undefined;
  }

  const total = GOAL_TOTAL.exec(m);
  const goals = GOAL_SIDE.exec(s);
  const raw = goals?.[2] ?? total?.[1];
  if (!total || !goals || raw === undefined) return undefined;
  if (total[1] && goals[2] && Number(total[1]) !== Number(goals[2])) return undefined;
  const line = Number(raw);
  // Quarter lines (2.25, 2.75) settle as half a win or half a push, which a leg can't express.
  if (!Number.isInteger(line * 2)) return undefined;
  return { market: 'total', pick: goals[1]!.startsWith('o') ? 'over' : 'under', line };
}

/** The same text for the same bet at any bookie; unrecognised markets keep the bookie's own wording. */
export function outcomeKey(market: string, selection: string): string {
  const o = parseOutcome(market, selection);
  if (!o) return `${market}|${selection}`.toLowerCase();
  return [o.market, o.pick, ...('line' in o ? [o.line] : [])].join('|');
}

export function settleMarket(market: string, selection: string, score: Scoreline): LegResult {
  const o = score.finished ? parseOutcome(market, selection) : undefined;
  if (!o) return 'pending';
  const { home, away } = score;
  const result = home > away ? 'home' : home < away ? 'away' : 'draw';

  switch (o.market) {
    case 'result':
      return won(o.pick === result);
    case 'double chance':
      return won(o.pick !== result);
    case 'draw no bet':
      return result === 'draw' ? 'void' : won(o.pick === result);
    case 'both score':
      return won((home > 0 && away > 0) === (o.pick === 'yes'));
    case 'total': {
      const goals = home + away;
      if (goals === o.line) return 'void'; // Whole-number line landed exactly: stake back.
      return won(goals > o.line === (o.pick === 'over'));
    }
  }
}
