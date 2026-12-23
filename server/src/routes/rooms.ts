import { Router } from 'express';
import { z } from 'zod';
import { HttpError } from '../errors.js';
import { mapRoom } from '../mappers.js';
import { requireAdmin, requireUser } from '../middleware/auth.js';
import {
  blockAuthor,
  deleteMessage,
  listRooms,
  matchesToDiscuss,
  moderationQueue,
  openMatchRoom,
  postMessage,
  reportMessage,
  roomDetail,
  roomFeed,
  setAgree,
  shareableSlips,
  unblockEveryone,
} from '../services/rooms.js';
import { getSupabase, isUuid, unwrap } from '../supabase.js';

export function roomsRouter() {
  const r = Router();

  r.get('/rooms', async (req, res) => {
    const items = await listRooms(req.userId);
    res.json({ items, suggested: await matchesToDiscuss(new Set(items.map((r) => r.key))) });
  });

  r.get('/rooms/shareable-slips', requireUser, async (req, res) => {
    res.json({ items: await shareableSlips(req.userId!) });
  });

  r.get('/rooms/:id', async (req, res) => {
    res.json(await roomDetail(String(req.params.id), req.userId));
  });

  r.get('/rooms/:id/messages', async (req, res) => {
    res.json({ items: await roomFeed(String(req.params.id), req.userId) });
  });

  /** Opens the chat for a match, making it if this is the first visit. */
  r.post('/matches/:id/room', requireUser, async (req, res) => {
    res.json(await openMatchRoom(String(req.params.id)));
  });

  r.post('/rooms/:id/messages', requireUser, async (req, res) => {
    const roomId = String(req.params.id);
    const body = z
      .object({ text: z.string().max(500).optional(), pickId: z.string().optional(), challengeId: z.string().optional(), replyToId: z.string().optional() })
      .refine((v) => v.text || v.pickId || v.challengeId, { message: 'Send text, pickId or challengeId' })
      .parse(req.body);
    const msg = await postMessage({ roomId, userId: req.userId!, ...body });
    res.status(201).json(msg);
  });

  r.post('/rooms/messages/:id/report', requireUser, async (req, res) => {
    const out = await reportMessage(String(req.params.id), req.userId!);
    res.json(out);
  });

  r.post('/rooms/messages/:id/agree', requireUser, async (req, res) => {
    const { on } = z.object({ on: z.boolean().default(true) }).parse(req.body ?? {});
    res.json(await setAgree(String(req.params.id), req.userId!, on));
  });

  r.delete('/rooms/messages/:id', requireUser, async (req, res) => {
    await deleteMessage(String(req.params.id), req.userId!);
    res.status(204).end();
  });

  r.post('/rooms/messages/:id/block', requireUser, async (req, res) => {
    await blockAuthor(String(req.params.id), req.userId!);
    res.json({ ok: true });
  });

  r.delete('/me/blocks', requireUser, async (req, res) => {
    await unblockEveryone(req.userId!);
    res.status(204).end();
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
