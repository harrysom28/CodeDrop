import { apiPost } from '@/lib/api';
import { useSession } from '@/lib/session';
import { useQuery } from '@tanstack/react-query';

interface Pending {
  value: number | null;
  at: string;
}
export interface PlayStatus {
  breakUntil: string | null;
  weeklyStakeNaira: number | null;
  stakedThisWeekNaira: number;
  dailyMinutes: number | null;
  minutesToday: number;
  pending: { weeklyStakeNaira: Pending | null; dailyMinutes: Pending | null };
  blocked: { reason: 'on_break' | 'time_limit'; until: string } | null;
}

export const PLAY_STATUS = ['play-status'] as const;

/** Checks in with the server every minute while the app is open: counts today's time and returns any block. */
export function usePlayStatus() {
  const adult = useSession((s) => Boolean(s.userId && s.user?.over18Confirmed));
  return useQuery({
    queryKey: PLAY_STATUS,
    queryFn: () => apiPost<PlayStatus>('/me/activity'),
    enabled: adult,
    refetchInterval: 60_000,
    refetchOnMount: false,
  });
}
