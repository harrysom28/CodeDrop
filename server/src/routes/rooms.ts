import { Router } from 'express';
import { z } from 'zod';
import { HttpError } from '../errors.js';
import { mapRoom, mapRoomMessage } from '../mappers.js';
import { requireAdmin, requireUser } from '../middleware/auth.js';
import { agreeMessage, listRooms, moderationQueue, postMessage, reportMessage } from '../services/rooms.js';
import { getSupabase, isUuid, unwrap } from '../supabase.js';

export function roomsRouter() {
  const r = Router();

  r.get('/rooms', async (_req, res) => {
    res.json({ items: await listRooms() });
  });

  r.get('/rooms/:id/messages', async (req, res) => {
    if (!isUuid(req.params.id)) throw new HttpError(404, 'Room not found');
    const rows = unwrap(
      await getSupabase()
        .from('room_messages')
        .select('id, room_id, author_label, kind, text, pick_id, poll, agree_count, hidden, created_at')
        .eq('room_id', req.params.id)
        .eq('hidden', false)
        .order('created_at', { ascending: false })
        .limit(100),
      'room messages list',
    );
    res.json({ items: (rows ?? []).reverse().map((m) => mapRoomMessage(m as Record<string, unknown>)) });
  });

  r.post('/rooms/:id/messages', requireUser, async (req, res) => {
    const roomId = String(req.params.id);
    const body = z
      .object({ text: z.string().max(500).optional(), pickId: z.string().optional() })
      .refine((v) => v.text || v.pickId, { message: 'Send text or pickId' })
      .parse(req.body);
    const msg = await postMessage({ roomId, userId: req.userId!, ...body });
    res.status(201).json(msg);
  });

  r.post('/rooms/messages/:id/report', requireUser, async (req, res) => {
    const out = await reportMessage(String(req.params.id), req.userId!);
    res.json(out);
  });

  r.post('/rooms/messages/:id/agree', requireUser, async (req, res) => {
    const out = await agreeMessage(String(req.params.id), req.userId!);
    res.json(out);
  });

  r.post('/rooms/:id/mute', requireUser, requireAdmin, async (req, res) => {
    if (!isUuid(req.params.id)) throw new HttpError(404, 'Room not found');
    const body = z
      .object({ userId: z.string(), minutes: z.number().int().min(1).max(7 * 24 * 60).default(60) })
      .parse(req.body);
    if (!isUuid(body.userId)) throw new HttpError(400, 'Invalid userId');
    unwrap(
      await getSupabase().from('room_bans').upsert(
        {
          room_id: req.params.id,
          user_id: body.userId,
          muted_until: new Date(Date.now() + body.minutes * 60_000).toISOString(),
        },
        { onConflict: 'room_id,user_id' },
      ),
      'room mute',
    );
    res.status(204).end();
  });

  r.post('/rooms/:id/ban', requireUser, requireAdmin, async (req, res) => {
    if (!isUuid(req.params.id)) throw new HttpError(404, 'Room not found');
    const body = z.object({ userId: z.string(), reason: z.string().max(200).optional() }).parse(req.body);
    if (!isUuid(body.userId)) throw new HttpError(400, 'Invalid userId');
    unwrap(
      await getSupabase().from('room_bans').upsert(
        {
          room_id: req.params.id,
          user_id: body.userId,
          banned: true,
          reason: body.reason ?? null,
        },
        { onConflict: 'room_id,user_id' },
      ),
      'room ban',
    );
    res.status(204).end();
  });

  r.get('/admin/moderation', requireUser, requireAdmin, async (_req, res) => {
    res.json({ items: await moderationQueue() });
  });

  r.post('/admin/rooms/fixture', requireUser, requireAdmin, async (req, res) => {
    const body = z
      .object({
        fixtureId: z.string().min(1),
        title: z.string().min(1).max(120),
        kickoff: z.coerce.date(),
      })
      .parse(req.body);
    const opensAt = new Date(body.kickoff.getTime() - 60 * 60_000).toISOString();
    const closesAt = new Date(body.kickoff.getTime() + 4 * 60 * 60_000).toISOString();
    const row = unwrap(
      await getSupabase()
        .from('rooms')
        .upsert(
          {
            kind: 'fixture',
            key: body.fixtureId,
            title: body.title,
            opens_at: opensAt,
            closes_at: closesAt,
            closed: false,
            slow_mode_ms: 5000,
          },
          { onConflict: 'kind,key' },
        )
        .select('*')
        .single(),
      'admin fixture room',
    );
    res.json(mapRoom(row as Record<string, unknown>));
  });

  return r;
}
