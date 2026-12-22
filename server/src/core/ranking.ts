/**
 * Leaderboard scoring that a lucky weekend can't game.
 *
 * - Minimum sample before a tipster is ranked at all.
 * - ROI is shrunk towards break-even: we pretend every tipster also placed PRIOR_STAKE units at 0% ROI,
 *   so 12–0 over two weekends scores far below a steady +8% over 400 picks.
 * - Ties broken by average CLV.
 */

export const MIN_SETTLED_PICKS = 100;
export const PRIOR_STAKE_UNITS = 150;

export interface SettledPickStat {
  stakeUnits: number;
  profitUnits: number;
  clv?: number;
}

export interface TipsterScore {
  tipsterId: string;
  settled: number;
  profitUnits: number;
  roi: number;
  adjustedRoi: number;
  avgClv?: number;
  maxDrawdownUnits: number;
  ranked: boolean;
  picksToRank: number;
}

/** A settled record already added up, e.g. by the database. */
export interface RecordTotals {
  settled: number;
  staked: number;
  profit: number;
  avgClv?: number;
  maxDrawdown: number;
}

export function scoreTotals(tipsterId: string, t: RecordTotals): TipsterScore {
  return {
    tipsterId,
    settled: t.settled,
    profitUnits: r(t.profit),
    roi: t.staked ? r(t.profit / t.staked, 4) : 0,
    adjustedRoi: r(t.profit / (t.staked + PRIOR_STAKE_UNITS), 4),
    avgClv: t.avgClv === undefined ? undefined : r(t.avgClv, 4),
    maxDrawdownUnits: r(t.maxDrawdown),
    ranked: t.settled >= MIN_SETTLED_PICKS,
    picksToRank: Math.max(0, MIN_SETTLED_PICKS - t.settled),
  };
}

export function scoreTipster(tipsterId: string, picks: SettledPickStat[]): TipsterScore {
  const staked = sum(picks.map((p) => p.stakeUnits));
  const profit = sum(picks.map((p) => p.profitUnits));
  const clvs = picks.map((p) => p.clv).filter((c): c is number => typeof c === 'number');

  let peak = 0;
  let running = 0;
  let maxDd = 0;
  for (const p of picks) {
    running += p.profitUnits;
    peak = Math.max(peak, running);
    maxDd = Math.max(maxDd, peak - running);
  }

  return scoreTotals(tipsterId, {
    settled: picks.length,
    staked,
    profit,
    avgClv: clvs.length ? sum(clvs) / clvs.length : undefined,
    maxDrawdown: maxDd,
  });
}

export function rankTipsters<T extends TipsterScore>(scores: T[]): Array<T & { rank: number }> {
  return scores
    .filter((s) => s.ranked)
    .sort((a, b) => b.adjustedRoi - a.adjustedRoi || (b.avgClv ?? -1) - (a.avgClv ?? -1))
    .map((s, i) => ({ ...s, rank: i + 1 }));
}

const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
const r = (n: number, dp = 2) => Math.round(n * 10 ** dp) / 10 ** dp;
