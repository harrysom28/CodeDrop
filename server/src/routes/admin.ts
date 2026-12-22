import { Router } from 'express';
import { z } from 'zod';
import { settleSlip, slipClv } from '../core/settlement.js';
import type { LegResult } from '../core/types.js';
import { parseLegs, serializeLegs } from '../db.js';
import { HttpError } from '../errors.js';
import { requireAdmin, requireUser } from '../middleware/auth.js';
import { getSupabase, isUuid, unwrap } from '../supabase.js';

const SettleLeg = z
  .object({
    pickId: z.string().optional(),
    spottedSlipId: z.string().optional(),
    legIndex: z.number().int().min(0),
    result: z.enum(['won', 'lost', 'void']),
  })
  .refine((v) => Boolean(v.pickId) !== Boolean(v.spottedSlipId), {
    message: 'Send exactly one of pickId or spottedSlipId',
  });

export function adminRouter() {
  const r = Router();

  r.post('/admin/legs/settle', requireUser, requireAdmin, async (req, res) => {
    const body = SettleLeg.parse(req.body);
    const sb = getSupabase();

    if (body.pickId) {
      if (!isUuid(body.pickId)) throw new HttpError(404, 'Pick not found');
      const pick = unwrap(
        await sb.from('picks').select('id, legs, stake_units, result').eq('id', body.pickId).maybeSingle(),
        'admin settle pick find',
      );
      if (!pick) throw new HttpError(404, 'Pick not found');
      const legs = parseLegs(pick.legs);
      if (body.legIndex >= legs.length) throw new HttpError(400, 'legIndex out of range');
      legs[body.legIndex] = { ...legs[body.legIndex]!, result: body.result as LegResult };
      const settled = settleSlip(legs, Number(pick.stake_units));
      const patch: Record<string, unknown> = { legs: serializeLegs(legs) };
      if (settled.result !== 'pending') {
        patch.result = settled.result;
        patch.profit_units = settled.profitUnits;
        patch.clv = slipClv(legs);
        patch.settled_at = new Date().toISOString();
        patch.revealed = true;
      }
      unwrap(await sb.from('picks').update(patch).eq('id', pick.id), 'admin settle pick update');
      return res.json({ ok: true, result: settled.result, legs });
    }

    if (!isUuid(body.spottedSlipId)) throw new HttpError(404, 'Spotted slip not found');
    const spotted = unwrap(
      await sb.from('spotted_slips').select('id, legs, result').eq('id', body.spottedSlipId).maybeSingle(),
      'admin settle spotted find',
    );
    if (!spotted) throw new HttpError(404, 'Spotted slip not found');
    const legs = parseLegs(spotted.legs);
    if (body.legIndex >= legs.length) throw new HttpError(400, 'legIndex out of range');
    legs[body.legIndex] = { ...legs[body.legIndex]!, result: body.result as LegResult };
    const settled = settleSlip(legs, 1);
    const patch: Record<string, unknown> = { legs: serializeLegs(legs) };
    if (settled.result !== 'pending') {
      patch.result = settled.result;
      patch.settled_at = new Date().toISOString();
    }
    unwrap(await sb.from('spotted_slips').update(patch).eq('id', spotted.id), 'admin settle spotted update');
    res.json({ ok: true, result: settled.result, legs });
  });

  return r;
}
