import type { Match, PlayLeg } from './matches';
import type { Currency } from './matchText';

export type SlipPick = Omit<PlayLeg, 'result'>;
/** A pick as it stands now: `was` is the price it was added at if that has moved, `gone` means it can't be played. */
export type LivePick = SlipPick & { was?: number; gone?: boolean };

/** The server enforces these. They are here so the slip can say so before you press Play. */
export const MAX_PICKS = 10;
export const MIN_STAKE = 10;
export const MAX_STAKE = 5_000;
export const MAX_PAYOUT = 250_000;

const same = (a: { market: string; selection: string }, b: { market: string; selection: string }) =>
  a.market === b.market && a.selection === b.selection;

export const inSlip = (picks: SlipPick[], pick: Pick<SlipPick, 'fixtureId' | 'market' | 'selection'>) =>
  picks.some((p) => p.fixtureId === pick.fixtureId && same(p, pick));

/** Adds a pick, swaps it for another on the same game, or takes it out if it is already there. */
export function togglePick(picks: SlipPick[], pick: SlipPick): { picks: SlipPick[]; full: boolean } {
  if (inSlip(picks, pick)) return { picks: picks.filter((p) => p.fixtureId !== pick.fixtureId), full: false };
  if (picks.some((p) => p.fixtureId === pick.fixtureId)) {
    return { picks: picks.map((p) => (p.fixtureId === pick.fixtureId ? pick : p)), full: false };
  }
  return picks.length >= MAX_PICKS ? { picks, full: true } : { picks: [...picks, pick], full: false };
}

/** The slip at today's prices. Without a match list yet, only kickoff times can rule a pick out. */
export function freshen(picks: SlipPick[], matches: Match[] | undefined, now = Date.now()): LivePick[] {
  return picks
    .map((p): LivePick => {
      const match = matches?.find((m) => m.id === p.fixtureId);
      const option = match?.options.find((o) => same(o, p));
      const kickoff = match?.kickoff ?? p.kickoff;
      if (Date.parse(kickoff) <= now || (matches && !option)) return { ...p, kickoff, gone: true };
      if (!option) return p;
      return { ...p, kickoff, odds: option.odds, chance: option.chance, ...(option.odds === p.odds ? {} : { was: p.odds }) };
    })
    .sort((a, b) => a.kickoff.localeCompare(b.kickoff));
}

const product = (picks: Array<{ odds: number }>) => picks.reduce((a, p) => a * p.odds, 1);
export const slipOdds = (picks: SlipPick[]) => Math.round(product(picks) * 100) / 100;
/** Chance that every pick lands, if the games don't affect each other. */
export const slipChance = (picks: SlipPick[]) => picks.reduce((a, p) => a * p.chance, 1);
/** What the server would pay, worked out the same way. The small allowance is for 100 × 2.30, which computers hold as 229.99… */
export const slipReturn = (picks: Array<{ odds: number }>, stake: number) => Math.min(MAX_PAYOUT, Math.floor(stake * product(picks) + 1e-6));

/** Why this stake can't be played, or null when it can. */
export function stakeProblem(stake: number, balance?: number, currency: Currency = 'points'): string | null {
  const say = (n: number) => (currency === 'naira' ? `₦${n.toLocaleString('en-NG')}` : `${n.toLocaleString('en-NG')} pts`);
  if (stake < MIN_STAKE) return `The smallest stake is ${say(MIN_STAKE)}`;
  if (balance !== undefined && stake > balance) return `You have ${say(balance)}`;
  if (stake > MAX_STAKE) return `The biggest stake is ${say(MAX_STAKE)}`;
  return null;
}
