import { Router } from 'express';
import { z } from 'zod';
import { BOOKIES } from '../core/types.js';
import type { ResolverRegistry } from '../core/bookies/registry.js';
import { parseLegs, serializeLegs } from '../db.js';
import { HttpError } from '../errors.js';
import { mapUserBet } from '../mappers.js';
import { requireUser } from '../middleware/auth.js';
import { summariseMonth, type BetSummaryInput } from '../services/bets.js';
import { rethrowStakeLimit } from '../services/playLimits.js';
import { getSupabase, isUuid, unwrap } from '../supabase.js';

const CreateBet = z.object({
  code: z.string().trim().toUpperCase().min(4).max(16),
  bookie: z.enum(BOOKIES),
  stakeNaira: z.number().min(1).max(10_000_000),
  source: z.enum(['copied', 'own', 'imported']).default('imported'),
  pickId: z.string().optional(),
});

export function betsRouter(registry: ResolverRegistry) {
  const r = Router();

  r.post('/me/bets', requireUser, async (req, res) => {
    const body = CreateBet.parse(req.body);
    const slip = await registry.resolve(body.code, body.bookie);
    if (!slip) throw new HttpError(404, 'Code not found or expired');
    const firstKickoff = new Date(Math.min(...slip.legs.map((l) => l.kickoff.getTime())));
    const inserted = await getSupabase()
        .from('user_bets')
        .insert({
          user_id: req.userId!,
          bookie: slip.bookie,
          code: slip.code,
          legs: serializeLegs(slip.legs),
          stake_naira: body.stakeNaira,
          source: body.source,
          pick_id: body.pickId && isUuid(body.pickId) ? body.pickId : null,
          first_kickoff: firstKickoff.toISOString(),
        })
        .select('*')
        .single();
    rethrowStakeLimit(inserted.error);
    const row = unwrap(inserted, 'user_bets create');
    res.status(201).json(mapUserBet(row as Record<string, unknown>));
  });

  r.get('/me/bets', requireUser, async (req, res) => {
    const status = z.enum(['open', 'settled']).default('open').parse(req.query.status);
    let query = getSupabase()
      .from('user_bets')
      .select('*')
      .eq('user_id', req.userId!)
      .order('created_at', { ascending: false })
      .limit(100);
    query = status === 'open' ? query.eq('result', 'pending') : query.in('result', ['won', 'lost', 'void']);
    const rows = unwrap(await query, 'user_bets list') ?? [];
    res.json({ status, items: rows.map((row) => mapUserBet(row as Record<string, unknown>)) });
  });

  r.get('/me/bets/summary', requireUser, async (req, res) => {
    const month = z
      .string()
      .regex(/^\d{4}-\d{2}$/)
      .parse(req.query.month ?? new Date().toISOString().slice(0, 7));
    const [y, m] = month.split('-').map(Number) as [number, number];
    const from = new Date(Date.UTC(y, m - 1, 1)).toISOString();
    const to = new Date(Date.UTC(y, m, 1)).toISOString();
    const bets = unwrap(
      await getSupabase()
        .from('user_bets')
        .select('legs, stake_naira, return_naira, result, source')
        .eq('user_id', req.userId!)
        .in('result', ['won', 'lost', 'void'])
        .gte('settled_at', from)
        .lt('settled_at', to),
      'user_bets summary',
    );

    const inputs: BetSummaryInput[] = (bets ?? []).map((b) => ({
      legs: parseLegs(b.legs),
      stakeNaira: Number(b.stake_naira),
      returnNaira: Number(b.return_naira ?? 0),
      result: b.result as BetSummaryInput['result'],
      source: b.source as BetSummaryInput['source'],
    }));
    res.json(summariseMonth(month, inputs));
  });

  return r;
}
