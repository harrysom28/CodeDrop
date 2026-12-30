import { getSupabase, unwrap, unwrapOne } from '../supabase.js';

export const NOTIFICATION_TYPES = [
  'channel_claimed',
  'tipster_pick',
  'bet_settled',
  'room_live',
  'mention',
  'escrow',
  'challenge',
] as const;
export type NotificationType = (typeof NOTIFICATION_TYPES)[number];

export interface PushPrefs {
  tipsterPick: boolean;
  betSettled: boolean;
  roomLive: boolean;
  mention: boolean;
  escrow: boolean;
  quietHoursStart: number; // 0–23 local hour
  quietHoursEnd: number;
}

export const DEFAULT_PUSH_PREFS: PushPrefs = {
  tipsterPick: true,
  betSettled: true,
  roomLive: true,
  mention: true,
  escrow: true,
  quietHoursStart: 1,
  quietHoursEnd: 7,
};

const TYPE_PREF: Partial<Record<NotificationType, keyof PushPrefs>> = {
  tipster_pick: 'tipsterPick',
  bet_settled: 'betSettled',
  room_live: 'roomLive',
  mention: 'mention',
  escrow: 'escrow',
};

/** In-memory rate limit: 1 push per tipster per 10 minutes per user. */
const tipsterPushAt = new Map<string, number>();

export function inQuietHours(prefs: PushPrefs, now = new Date(), timeZone = 'Africa/Lagos'): boolean {
  const hour = Number(
    new Intl.DateTimeFormat('en-GB', { hour: 'numeric', hour12: false, timeZone }).format(now),
  );
  const { quietHoursStart: start, quietHoursEnd: end } = prefs;
  if (start === end) return false;
  if (start < end) return hour >= start && hour < end;
  return hour >= start || hour < end;
}

export function allowTipsterPush(userId: string, tipsterId: string, now = Date.now()): boolean {
  const key = `${userId}:${tipsterId}`;
  const last = tipsterPushAt.get(key) ?? 0;
  if (now - last < 10 * 60_000) return false;
  tipsterPushAt.set(key, now);
  return true;
}

export function resetTipsterPushRateLimit() {
  tipsterPushAt.clear();
}

export async function enqueueNotification(input: {
  userId: string;
  type: NotificationType;
  title: string;
  body: string;
  data?: Record<string, unknown>;
  tipsterId?: string;
  /** It asks the person to bet, so it is dropped while they are taking a break. */
  invitesBetting?: boolean;
  now?: Date;
}): Promise<{ created: boolean; pushed: boolean; reason?: string }> {
  const sb = getSupabase();
  const user = unwrap(
    await sb.from('users').select('id, push_prefs, expo_push_tokens, break_until').eq('id', input.userId).maybeSingle(),
    'notifications user lookup',
  );
  if (!user) return { created: false, pushed: false, reason: 'user_missing' };

  const prefs: PushPrefs = {
    ...DEFAULT_PUSH_PREFS,
    ...((user.push_prefs as Partial<PushPrefs> | null) ?? {}),
  };
  const prefKey = TYPE_PREF[input.type];
  if (prefKey && prefs[prefKey] === false) {
    return { created: false, pushed: false, reason: 'toggled_off' };
  }

  if (input.type === 'tipster_pick' && input.tipsterId) {
    if (!allowTipsterPush(input.userId, input.tipsterId, (input.now ?? new Date()).getTime())) {
      return { created: false, pushed: false, reason: 'rate_limited' };
    }
  }

  const now = input.now ?? new Date();
  const onBreak = Boolean(user.break_until) && new Date(String(user.break_until)) > now;
  // During a break nothing that invites betting is sent; the rest waits quietly in the app.
  if (onBreak && (input.invitesBetting || ['tipster_pick', 'room_live', 'mention'].includes(input.type))) {
    return { created: false, pushed: false, reason: 'on_break' };
  }

  const quiet = onBreak || inQuietHours(prefs, input.now);
  const nowIso = new Date().toISOString();
  const doc = unwrapOne(
    await sb
      .from('notifications')
      .insert({
        user_id: input.userId,
        type: input.type,
        title: input.title,
        body: input.body,
        data: input.data ?? null,
        pushed_at: quiet ? null : nowIso,
      })
      .select('id, pushed_at')
      .single(),
    'notifications create',
  );

  const tokens = Array.isArray(user.expo_push_tokens) ? (user.expo_push_tokens as string[]) : [];
  if (!quiet && tokens.length) {
    const dead = await sendExpoPush(tokens, { title: input.title, body: input.body, data: input.data });
    if (dead.length) {
      const remaining = tokens.filter((t) => !dead.includes(t));
      await sb.from('users').update({ expo_push_tokens: remaining }).eq('id', input.userId);
    }
  }

  return { created: true, pushed: !quiet && Boolean(doc.pushed_at) };
}

/** Sends Expo pushes and returns any unregistered tokens to prune. */
async function sendExpoPush(
  tokens: string[],
  message: { title: string; body: string; data?: Record<string, unknown> },
): Promise<string[]> {
  const payload = tokens.map((to) => ({
    to,
    sound: 'default',
    title: message.title,
    body: message.body,
    data: message.data,
  }));
  try {
    const res = await fetch('https://exp.host/--/api/v2/push/send', {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify(payload),
    });
    if (!res.ok) return [];
    const json = (await res.json().catch(() => null)) as {
      data?: Array<{ status?: string; details?: { error?: string } }>;
    } | null;
    const dead: string[] = [];
    json?.data?.forEach((ticket, i) => {
      if (ticket?.status === 'error' && ticket.details?.error === 'DeviceNotRegistered') {
        const tok = tokens[i];
        if (tok) dead.push(tok);
      }
    });
    return dead;
  } catch {
    return [];
  }
}
