import { config } from '../config.js';
import { HttpError } from '../errors.js';
import { mapSpendLimit, mapSubscription } from '../mappers.js';
import { getSupabase, unwrap } from '../supabase.js';

/** Check whether a viewer currently has an active subscription to a tipster. */
export async function hasActiveSubscription(
  subscriberId: string | undefined,
  tipsterId: string,
  now = new Date(),
): Promise<boolean> {
  if (!subscriberId) return false;
  const data = unwrap(
    await getSupabase()
      .from('subscriptions')
      .select('id')
      .eq('subscriber_id', subscriberId)
      .eq('tipster_id', tipsterId)
      .in('status', ['escrow', 'released'])
      .gt('period_end', now.toISOString())
      .limit(1),
    'active subscription lookup',
  );
  return Boolean(data?.length);
}

/**
 * Month-end escrow release:
 * - tipster verified month positive → release to tipster minus PLATFORM_FEE_BPS
 * - otherwise → refund 50% to subscriber, release the rest to tipster (fee still applies to tipster share)
 * Runs as one Postgres transaction, so an interrupted run leaves nothing half-paid.
 */
export async function settleEscrowMonth(subId: string, now = new Date()) {
  const { data, error } = await getSupabase().rpc('settle_escrow', {
    p_sub_id: subId,
    p_now: now.toISOString(),
    p_fee_bps: config.PLATFORM_FEE_BPS,
  });
  if (error) {
    if (error.code === 'P0001') throw new HttpError(404, 'Escrow subscription not found');
    if (error.code === 'P0003') throw new HttpError(400, 'Period not finished');
    throw new Error(`settle_escrow: ${error.message}`);
  }
  const row = (data as Array<{ status: string; profit: number; amount: number }>)[0]!;
  return { status: row.status, profit: Number(row.profit), amount: Number(row.amount) };
}

export async function subscribeToTipster(input: {
  subscriberId: string;
  tipsterId: string;
  amountNaira: number;
  now?: Date;
}) {
  if (!config.SUBSCRIPTIONS_ENABLED) throw new HttpError(403, 'Subscriptions are disabled');
  if (input.subscriberId === input.tipsterId) throw new HttpError(400, "Can't subscribe to yourself");

  // One transaction: spend limit, subscription row and payment all succeed or none do.
  const { data, error } = await getSupabase().rpc('subscribe_to_tipster', {
    p_subscriber_id: input.subscriberId,
    p_tipster_id: input.tipsterId,
    p_amount: input.amountNaira,
    p_now: (input.now ?? new Date()).toISOString(),
  });
  if (error) {
    if (error.code === 'P0001') throw new HttpError(400, 'Tipster must be ID verified to charge');
    if (error.code === 'P0002') throw new HttpError(402, 'Insufficient balance');
    if (error.code === 'P0004') throw new HttpError(409, 'You already subscribe to this tipster');
    if (error.code === 'P0005') throw new HttpError(403, 'Weekly spend limit reached');
    throw new Error(`subscribe_to_tipster: ${error.message}`);
  }
  return mapSubscription((data as Array<Record<string, unknown>>)[0]!);
}

async function getOrCreateLimit(userId: string) {
  const sb = getSupabase();
  let row = unwrap(
    await sb.from('spend_limits').select('*').eq('user_id', userId).maybeSingle(),
    'spend_limits get',
  );
  if (!row) {
    row = unwrap(
      await sb.from('spend_limits').insert({ user_id: userId, weekly_limit_naira: 50_000 }).select('*').single(),
      'spend_limits create',
    );
  }
  return row as Record<string, unknown>;
}

export async function setSpendLimit(userId: string, weeklyLimitNaira: number, now = new Date()) {
  const limit = await getOrCreateLimit(userId);
  const current = Number(limit.weekly_limit_naira);
  const patch: Record<string, unknown> = {};
  if (weeklyLimitNaira < current) {
    patch.weekly_limit_naira = weeklyLimitNaira;
    patch.pending_limit_naira = null;
    patch.pending_limit_effective_at = null;
  } else if (weeklyLimitNaira > current) {
    patch.pending_limit_naira = weeklyLimitNaira;
    patch.pending_limit_effective_at = new Date(now.getTime() + 24 * 3600_000).toISOString();
  } else {
    return mapSpendLimit(limit);
  }
  const updated = unwrap(
    await getSupabase().from('spend_limits').update(patch).eq('user_id', userId).select('*').single(),
    'spend_limits update',
  );
  return mapSpendLimit(updated as Record<string, unknown>);
}
