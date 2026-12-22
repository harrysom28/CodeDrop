import { Router } from 'express';
import { z } from 'zod';
import { HttpError } from '../errors.js';
import { requireUser } from '../middleware/auth.js';
import { BREAK_DAYS, playStatus, recordActivity, setPlayLimits, takeBreak } from '../services/playLimits.js';
import { getSupabase, isUuid } from '../supabase.js';

const PlayLimits = z
  .object({
    weeklyStakeNaira: z.number().int().min(0).max(100_000_000).nullable().optional(),
    dailyMinutes: z.number().int().min(5).max(1440).nullable().optional(),
  })
  .refine((v) => v.weeklyStakeNaira !== undefined || v.dailyMinutes !== undefined, { message: 'Send a limit' });

const Break = z.object({ days: z.union(BREAK_DAYS.map((d) => z.literal(d)) as [z.ZodLiteral<1>, z.ZodLiteral<7>, z.ZodLiteral<30>]) });

async function status(userId: string) {
  const s = await playStatus(userId);
  if (!s) throw new HttpError(404, 'User not found');
  return s;
}

export function playRouter() {
  const r = Router();

  r.get('/me/play', requireUser, async (req, res) => {
    res.json(await status(req.userId!));
  });

  /** Called about once a minute while the app is open. Counts today's time and says whether to stop. */
  r.post('/me/activity', requireUser, async (req, res) => {
    await recordActivity(req.userId!);
    res.json(await status(req.userId!));
  });

  r.post('/me/play-limits', requireUser, async (req, res) => {
    await setPlayLimits(req.userId!, PlayLimits.parse(req.body));
    res.json(await status(req.userId!));
  });

  r.post('/me/break', requireUser, async (req, res) => {
    await takeBreak(req.userId!, Break.parse(req.body).days);
    res.json(await status(req.userId!));
  });

  /** Counts a copy of a spotted code and returns the code. */
  r.post('/spotted/:id/copy', requireUser, async (req, res) => {
    if (!isUuid(req.params.id)) throw new HttpError(404, 'Slip not found');
    const { data, error } = await getSupabase().rpc('record_spotted_copy', { p_slip_id: req.params.id, p_user_id: req.userId! });
    if (error?.code === 'P0001') throw new HttpError(409, 'Copy closed: games have started or slip not found');
    if (error) throw new Error(`record_spotted_copy: ${error.message}`);
    res.json((data as Array<{ code: string; bookie: string }>)[0]);
  });

  return r;
}
