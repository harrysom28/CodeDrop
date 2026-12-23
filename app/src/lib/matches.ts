import { useQuery } from '@tanstack/react-query';
import { apiGet } from './api';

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
  homeTeam: string;
  awayTeam: string;
  kickoff: string;
  status: 'scheduled' | 'finished' | 'void';
  homeGoals: number | null;
  awayGoals: number | null;
  options: MatchOption[];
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

export const usePoints = () =>
  useQuery({ queryKey: ['points'], queryFn: () => apiGet<{ balance: number; dailyReady: boolean }>('/me/points') });
