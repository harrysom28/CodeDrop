import { useQuery } from '@tanstack/react-query';
import { apiGet } from './api';
import type { SlipPick } from './betSlip';
import { amount, type Currency } from './matchText';

export interface MatchOption {
  market: string;
  selection: string;
  label: string;
  odds: number;
  chance: number;
}
export interface Match {
  id: string;
  league: string;
  country: string | null;
  homeTeam: string;
  awayTeam: string;
  kickoff: string;
  status: 'scheduled' | 'finished' | 'void';
  homeGoals: number | null;
  awayGoals: number | null;
  /** In the match list, only the main bets. `bets` says how many the game has. */
  options: MatchOption[];
  bets?: number;
  pick: MatchOption | null;
}
export interface FormGame {
  opponent: string;
  venue: 'home' | 'away';
  scored: number;
  conceded: number;
  result: 'W' | 'D' | 'L';
}
export interface Challenge {
  id: string;
  fixtureId: string;
  homeTeam: string;
  awayTeam: string;
  kickoff: string;
  label: string;
  creator: string;
  opponent: string | null;
  /** The only person who can take it, or null when anyone can. */
  invited: string | null;
  forMe: boolean;
  currency: Currency;
  creatorStake: number;
  opponentStake: number;
  mine: boolean;
  taken: boolean;
  status: 'open' | 'accepted' | 'won' | 'lost' | 'void' | 'cancelled';
  result: 'won' | 'lost' | null;
}
export interface PlayLeg extends MatchOption {
  fixtureId: string;
  homeTeam: string;
  awayTeam: string;
  kickoff: string;
  result?: string;
}
export interface BuiltSlip {
  legs: PlayLeg[];
  odds: number;
  chance: number;
}

export const useMatches = () =>
  useQuery({
    queryKey: ['matches'],
    queryFn: () => apiGet<{ items: Match[]; record: { settled: number; won: number; expectedRate: number | null } }>('/matches'),
  });
export const usePoints = () =>
  useQuery({ queryKey: ['points'], queryFn: () => apiGet<{ balance: number; dailyReady: boolean; currency: Currency }>('/me/points') });

/** What people play with now, and how to write an amount of it. Past bets carry their own currency. */
export function useCurrency() {
  const currency = usePoints().data?.currency ?? 'points';
  return { currency, money: (n: number) => amount(n, currency) };
}

/** Today's prices for the games in the slip, whichever bet type each pick is. */
export function useSlipPrices(picks: SlipPick[]) {
  const ids = picks.map((p) => p.fixtureId).sort().join();
  return useQuery({ queryKey: ['matches', 'prices', ids], queryFn: () => apiGet<{ items: Match[] }>(`/matches/prices?ids=${ids}`), enabled: Boolean(ids) });
}
