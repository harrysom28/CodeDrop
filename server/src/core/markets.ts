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

export function settleMarket(market: string, selection: string, score: Scoreline): LegResult {
  if (!score.finished) return 'pending';

  const m = clean(market);
  const s = clean(selection);
  const { home, away } = score;
  const diff = home - away;

  if (MATCH_RESULT.test(m)) {
    if (HOME.test(s)) return won(diff > 0);
    if (AWAY.test(s)) return won(diff < 0);
    if (DRAW.test(s)) return won(diff === 0);
    return 'pending';
  }

  if (DOUBLE_CHANCE.test(m)) {
    if (HOME_OR_DRAW.test(s)) return won(diff >= 0);
    if (HOME_OR_AWAY.test(s)) return won(diff !== 0);
    if (DRAW_OR_AWAY.test(s)) return won(diff <= 0);
    return 'pending';
  }

  if (DRAW_NO_BET.test(m)) {
    if (!HOME.test(s) && !AWAY.test(s)) return 'pending';
    if (diff === 0) return 'void';
    return won(HOME.test(s) ? diff > 0 : diff < 0);
  }

  if (BOTH_SCORE.test(m)) {
    const both = home > 0 && away > 0;
    if (/^(yes|gg|goal)$/.test(s)) return won(both);
    if (/^(no|ng|no ?goal)$/.test(s)) return won(!both);
    return 'pending';
  }

  const total = GOAL_TOTAL.exec(m);
  const side = GOAL_SIDE.exec(s);
  if (total && side) return settleTotal(home + away, side[1]!.startsWith('o'), total[1], side[2]);

  return 'pending';
}

function settleTotal(goals: number, over: boolean, marketLine?: string, selectionLine?: string): LegResult {
  if (marketLine && selectionLine && Number(marketLine) !== Number(selectionLine)) return 'pending';
  const raw = selectionLine ?? marketLine;
  if (raw === undefined) return 'pending';
  const line = Number(raw);
  // Quarter lines (2.25, 2.75) settle as half a win or half a push, which a leg can't express.
  if (!Number.isInteger(line * 2)) return 'pending';
  if (goals === line) return 'void'; // Whole-number line landed exactly: stake back.
  return won(over ? goals > line : goals < line);
}
