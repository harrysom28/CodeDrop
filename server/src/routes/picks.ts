import { Router } from 'express';
import { z } from 'zod';
import { BOOKIES, type Leg } from '../core/types.js';
import { serializeLegs } from '../db.js';
import { HttpError } from '../errors.js';
import { mapPick } from '../mappers.js';
import { requireUser } from '../middleware/auth.js';
import { enqueueNotification } from '../services/notifications.js';
import { buildLockedPick, PickRejected, presentPick } from '../services/picks.js';
import { rethrowStakeLimit } from '../services/playLimits.js';
import { hasActiveSubscription } from '../services/subscriptions.js';
import { fetchAll, getSupabase, isUuid, unwrap } from '../supabase.js';
import type { ResolverRegistry } from '../core/bookies/registry.js';

const LegInput = z.object({
  eventId: z.string().min(1),
  homeTeam: z.string().min(1),
  awayTeam: z.string().min(1),
  league: z.string().optional(),
  market: z.string().min(1),
  selection: z.string().min(1),
  odds: z.number().gt(1).lt(1000),
  kickoff: z.coerce.date(),
});

const CreatePick = z
  .object({
    code: z.string().trim().toUpperCase().optional(),
    bookie: z.enum(BOOKIES).optional(),
    legs: z.array(LegInput).optional(),
    stakeUnits: z.number().min(0.1).max(10),
    note: z.string().max(500).optional(),
    visibility: z.enum(['public', 'vip']).default('public'),
  })
  .refine((v) => v.code || v.legs?.length, { message: 'Send a booking code or legs' });

export function picksRouter(registry: ResolverRegistry) {
  const r = Router();

  r.get('/preview/:bookie/:code', async (req, res) => {
    const bookie = z.enum(BOOKIES).parse(req.params.bookie);
    const slip = await registry.resolve(req.params.code.toUpperCase(), bookie);
    if (!slip) throw new HttpError(404, 'Code not found or expired');
    res.json(slip);
  });

  /** Lock a pick: content is hashed and timestamped; it can never be edited or deleted. */
  r.post('/', requireUser, async (req, res) => {
    const body = CreatePick.parse(req.body);
    const sb = getSupabase();
    const tipster = unwrap(
      await sb.from('users').select('id, role, handle, display_name').eq('id', req.userId!).maybeSingle(),
      'picks create user lookup',
    );
    if (!tipster) throw new HttpError(404, 'User not found');

    let legs: Leg[] = body.legs ?? [];
    let resolvedBookie: string | null = body.bookie ?? null;
    let sourceVerified = false;
    if (body.code) {
      const slip = await registry.resolve(body.code, body.bookie ?? 'unknown');
      if (!slip) throw new HttpError(404, 'Code not found or expired');
      legs = slip.legs;
      resolvedBookie = slip.bookie;
      sourceVerified = true;
    }

    try {
      const locked = buildLockedPick({ tipsterId: String(tipster.id), legs, stakeUnits: body.stakeUnits });
      const row = unwrap(
        await sb
          .from('picks')
          .insert({
            tipster_id: tipster.id,
            bookie: resolvedBookie,
            code: body.code ?? null,
            legs: serializeLegs(legs),
            total_odds: locked.totalOdds,
            stake_units: body.stakeUnits,
            note: body.note ?? null,
            visibility: body.visibility,
            source_verified: sourceVerified,
            locked_at: locked.lockedAt.toISOString(),
            first_kickoff: locked.firstKickoff.toISOString(),
            commit_hash: locked.commitHash,
            salt: locked.salt,
          })
          .select('*')
          .single(),
        'picks create',
      );
      if (tipster.role === 'user') {
        await sb.from('users').update({ role: 'tipster' }).eq('id', tipster.id);
      }

      const followers = await fetchAll(
        (from, to) =>
          sb
            .from('follows')
            .select('follower_id')
            .eq('tipster_id', tipster.id)
            .eq('alerts', true)
            .order('follower_id')
            .range(from, to),
        'picks followers lookup',
      );
      const name = (tipster.handle as string | null) ?? (tipster.display_name as string | null) ?? 'A tipster you follow';
      await Promise.all(
        followers.map((f) =>
          enqueueNotification({
            userId: String(f.follower_id),
            type: 'tipster_pick',
            tipsterId: String(tipster.id),
            title: 'New locked pick',
            body: `${name} locked a pick · ${locked.totalOdds.toFixed(2)} odds`,
            data: { pickId: String(row.id) },
          }),
        ),
      );

      const pick = mapPick(row as Record<string, unknown>, true);
      res.status(201).json(
        presentPick(pick as unknown as Parameters<typeof presentPick>[0], { isOwner: true, isSubscriber: false }),
      );
    } catch (err) {
      if (err instanceof PickRejected) throw new HttpError(422, err.message);
      throw err;
    }
  });

  r.get('/:id', async (req, res) => {
    if (!isUuid(req.params.id)) throw new HttpError(404, 'Pick not found');
    const row = unwrap(
      await getSupabase().from('picks').select('*, users!picks_tipster_id_fkey(handle, display_name)').eq('id', req.params.id).maybeSingle(),
      'picks get',
    );
    if (!row) throw new HttpError(404, 'Pick not found');
    const pick = mapPick(row as Record<string, unknown>, true);
    const author = row.users as unknown as { handle: string | null; display_name: string | null } | null;
    pick.tipsterHandle = author?.handle ?? author?.display_name ?? null;
    const isOwner = req.userId === pick.tipsterId;
    const isSubscriber =
      pick.visibility === 'vip' && !isOwner
        ? await hasActiveSubscription(req.userId, pick.tipsterId)
        : false;
    res.json(presentPick(pick as unknown as Parameters<typeof presentPick>[0], { isOwner, isSubscriber }));
  });

  r.get('/:id/proof', async (req, res) => {
    if (!isUuid(req.params.id)) throw new HttpError(404, 'Pick not found');
    const row = unwrap(
      await getSupabase()
        .from('picks')
        .select('commit_hash, merkle_root, merkle_proof, anchor_tx')
        .eq('id', req.params.id)
        .maybeSingle(),
      'picks proof',
    );
    if (!row) throw new HttpError(404, 'Pick not found');
    res.json({
      commitHash: row.commit_hash,
      merkleRoot: row.merkle_root ?? null,
      merkleProof: Array.isArray(row.merkle_proof) ? row.merkle_proof : [],
      // Older rows may hold a placeholder. Only a real transaction hash is proof.
      anchorTx: /^0x[0-9a-f]{64}$/i.test(String(row.anchor_tx)) ? row.anchor_tx : null,
    });
  });

  /** Record a copy: gates locked VIP picks so non-subscribers cannot extract legs/code via UserBet. */
  r.post('/:id/copy', requireUser, async (req, res) => {
    if (!isUuid(req.params.id)) throw new HttpError(404, 'Pick not found');
    const body = z
      .object({
        bookie: z.enum(BOOKIES),
        oddsAtCopy: z.number().optional(),
        stakeNaira: z.number().min(1).max(10_000_000).optional(),
      })
      .parse(req.body);
    const sb = getSupabase();
    const row = unwrap(
      await sb.from('picks').select('*').eq('id', req.params.id).maybeSingle(),
      'picks copy lookup',
    );
    if (!row || row.result !== 'pending' || new Date(String(row.first_kickoff)).getTime() <= Date.now()) {
      throw new HttpError(409, 'Copy closed: games have started or pick not found');
    }

    if (row.code && row.bookie && body.bookie !== row.bookie) {
      throw new HttpError(400, 'This code only works on the bookie it came from');
    }

    const isOwner = req.userId === String(row.tipster_id);
    if (row.visibility === 'vip' && !isOwner) {
      const ok = await hasActiveSubscription(req.userId, String(row.tipster_id));
      if (!ok) throw new HttpError(403, 'Subscribe to copy this VIP pick');
    }

    const { data, error } = await sb.rpc('record_pick_copy', {
      p_pick_id: row.id,
      p_user_id: req.userId!,
      p_bookie: body.bookie,
      p_odds_at_copy: body.oddsAtCopy ?? null,
      p_stake_naira: body.stakeNaira ?? null,
    });
    if (error) {
      rethrowStakeLimit(error);
      if (error.code === 'P0001') throw new HttpError(409, 'Copy closed: games have started or pick not found');
      throw new Error(`record_pick_copy: ${error.message}`);
    }
    const copy = (data as Array<{ copy_count: number; bet_id: string | null }>)[0]!;
    res.json({ copyCount: copy.copy_count, betId: copy.bet_id ?? undefined, code: row.code ?? null, bookie: row.bookie ?? null });
  });

  return r;
}
