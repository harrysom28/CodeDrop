import { HttpError } from '../errors.js';
import { getSupabase, unwrap } from '../supabase.js';

/** Breaks, daily time and tracked-stake limits. The rules live in the database; see `play_status`. */

export const BREAK_DAYS = [1, 7, 30] as const;

interface StatusRow {
  over18: boolean;
  break_until: string | null;
  weekly_stake: number | null;
  staked_this_week: number;
  daily_minutes: number | null;
  seconds_today: number;
  day_ends: string;
  pending: Partial<Record<'weekly_stake' | 'daily_minutes', { value: number | null; at: string }>>;
}

export async function playStatus(userId: string) {
  const rows = unwrap(await getSupabase().rpc('play_status', { p_user_id: userId }), 'play_status') as StatusRow[];
  const s = rows[0];
  if (!s) return undefined;
  const timeUp = s.daily_minutes !== null && s.seconds_today >= s.daily_minutes * 60;
  return {
    over18: s.over18,
    breakUntil: s.break_until,
    weeklyStakeNaira: s.weekly_stake,
    stakedThisWeekNaira: Number(s.staked_this_week),
    dailyMinutes: s.daily_minutes,
    minutesToday: Math.floor(s.seconds_today / 60),
    pending: { weeklyStakeNaira: s.pending.weekly_stake ?? null, dailyMinutes: s.pending.daily_minutes ?? null },
    blocked: s.break_until
      ? { reason: 'on_break' as const, until: s.break_until }
      : timeUp
        ? { reason: 'time_limit' as const, until: s.day_ends }
        : null,
  };
}

/** Refuses anyone who hasn't confirmed their age, is on a break, or has used up today's time. */
export async function assertCanPlay(userId: string) {
  const s = await playStatus(userId);
  if (!s?.over18) throw new HttpError(403, 'Confirm you are 18 or over first', 'age_unconfirmed');
  if (s.blocked?.reason === 'on_break') throw new HttpError(403, "You're taking a break", 'on_break');
  if (s.blocked) throw new HttpError(403, "You've reached your time limit for today", 'time_limit');
}

export async function recordActivity(userId: string) {
  unwrap(await getSupabase().rpc('record_play_time', { p_user_id: userId }), 'record_play_time');
}

export async function setPlayLimits(
  userId: string,
  limits: { weeklyStakeNaira?: number | null; dailyMinutes?: number | null },
) {
  const set = async (kind: string, value: number | null | undefined) => {
    if (value === undefined) return;
    unwrap(await getSupabase().rpc('set_play_limit', { p_user_id: userId, p_kind: kind, p_value: value }), 'set_play_limit');
  };
  await set('weekly_stake', limits.weeklyStakeNaira);
  await set('daily_minutes', limits.dailyMinutes);
}

export async function takeBreak(userId: string, days: number) {
  unwrap(await getSupabase().rpc('take_break', { p_user_id: userId, p_days: days }), 'take_break');
}

/** Turns the database's refusal of a tracked bet into something the app can show. */
export function rethrowStakeLimit(error: { code?: string } | null) {
  if (error?.code === 'P0008') {
    throw new HttpError(403, "This would take you over the weekly stake limit you set", 'stake_limit');
  }
}
