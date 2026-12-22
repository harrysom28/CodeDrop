import { Router } from 'express';
import { z } from 'zod';
import { HttpError } from '../errors.js';
import { mapNotification } from '../mappers.js';
import { requireUser } from '../middleware/auth.js';
import { DEFAULT_PUSH_PREFS } from '../services/notifications.js';
import { getSupabase, unwrap, unwrapOne } from '../supabase.js';

export function notificationsRouter() {
  const r = Router();

  r.get('/me/notifications', requireUser, async (req, res) => {
    const rows = unwrap(
      await getSupabase()
        .from('notifications')
        .select('*')
        .eq('user_id', req.userId!)
        .order('created_at', { ascending: false })
        .limit(50),
      'notifications list',
    );
    res.json({ items: (rows ?? []).map((n) => mapNotification(n as Record<string, unknown>)) });
  });

  r.post('/me/devices', requireUser, async (req, res) => {
    const body = z.object({ expoPushToken: z.string().min(8).max(200) }).parse(req.body);
    const sb = getSupabase();
    const user = unwrapOne(
      await sb.from('users').select('expo_push_tokens').eq('id', req.userId!).single(),
      'devices load',
    );
    const tokens = new Set<string>(Array.isArray(user.expo_push_tokens) ? (user.expo_push_tokens as string[]) : []);
    tokens.add(body.expoPushToken);
    unwrap(
      await sb.from('users').update({ expo_push_tokens: [...tokens] }).eq('id', req.userId!),
      'devices add',
    );
    res.status(204).end();
  });

  r.delete('/me/devices', requireUser, async (req, res) => {
    const body = z.object({ expoPushToken: z.string().min(8).max(200) }).parse(req.body);
    const sb = getSupabase();
    const user = unwrapOne(
      await sb.from('users').select('expo_push_tokens').eq('id', req.userId!).single(),
      'devices load',
    );
    const tokens = (Array.isArray(user.expo_push_tokens) ? (user.expo_push_tokens as string[]) : []).filter(
      (t) => t !== body.expoPushToken,
    );
    unwrap(await sb.from('users').update({ expo_push_tokens: tokens }).eq('id', req.userId!), 'devices remove');
    res.status(204).end();
  });

  r.get('/me/notification-prefs', requireUser, async (req, res) => {
    const user = unwrap(
      await getSupabase().from('users').select('push_prefs').eq('id', req.userId!).maybeSingle(),
      'notif prefs get',
    );
    if (!user) throw new HttpError(404, 'User not found');
    res.json({ ...DEFAULT_PUSH_PREFS, ...((user.push_prefs as Record<string, unknown>) ?? {}) });
  });

  r.patch('/me/notification-prefs', requireUser, async (req, res) => {
    const body = z
      .object({
        tipsterPick: z.boolean().optional(),
        betSettled: z.boolean().optional(),
        roomLive: z.boolean().optional(),
        mention: z.boolean().optional(),
        escrow: z.boolean().optional(),
        quietHoursStart: z.number().int().min(0).max(23).optional(),
        quietHoursEnd: z.number().int().min(0).max(23).optional(),
      })
      .parse(req.body);
    const sb = getSupabase();
    const user = unwrap(
      await sb.from('users').select('push_prefs').eq('id', req.userId!).maybeSingle(),
      'notif prefs load',
    );
    if (!user) throw new HttpError(404, 'User not found');
    const next = { ...DEFAULT_PUSH_PREFS, ...((user.push_prefs as Record<string, unknown>) ?? {}) };
    for (const [k, v] of Object.entries(body)) {
      if (v !== undefined) (next as Record<string, unknown>)[k] = v;
    }
    unwrap(await sb.from('users').update({ push_prefs: next }).eq('id', req.userId!), 'notif prefs save');
    res.json(next);
  });

  return r;
}
