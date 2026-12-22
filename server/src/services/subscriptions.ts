import { config } from '../config.js';
import { HttpError } from '../errors.js';
import { mapSpendLimit, mapSubscription } from '../mappers.js';
import { getSupabase, unwrap } from '../supabase.js';
import { escrowAccount, transfer, userAccount } from './ledger.js';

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
  await assertWithinSpendLimit(input.subscriberId, input.amountNaira, input.now);

  const now = input.now ?? new Date();
  const periodEnd = new Date(now);
  periodEnd.setUTCMonth(periodEnd.getUTCMonth() + 1);

  const sub = unwrap(
    await getSupabase()
      .from('subscriptions')
      .insert({
        subscriber_id: input.subscriberId,
        tipster_id: input.tipsterId,
        amount_naira: input.amountNaira,
        period_start: now.toISOString(),
        period_end: periodEnd.toISOString(),
        status: 'escrow',
      })
      .select('*')
      .single(),
    'subscriptions create',
  );

  try {
    await transfer({
      from: userAccount(input.subscriberId),
      to: escrowAccount(String(sub.id)),
      amount: input.amountNaira,
      ref: `subscribe:${sub.id}`,
      idempotencyKey: `subscribe:${sub.id}`,
    });
  } catch (err) {
    // Roll back the subscription row if the balance check failed.
    await getSupabase().from('subscriptions').delete().eq('id', sub.id);
    throw err;
  }

  return mapSubscription(sub as Record<string, unknown>);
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

export async function assertWithinSpendLimit(userId: string, amount: number, now = new Date()) {
  const sb = getSupabase();
  let limit = await getOrCreateLimit(userId);
  if (
    limit.pending_limit_naira != null &&
    limit.pending_limit_effective_at &&
    new Date(String(limit.pending_limit_effective_at)) <= now
  ) {
    limit = unwrap(
      await sb
        .from('spend_limits')
        .update({
          weekly_limit_naira: Number(limit.pending_limit_naira),
          pending_limit_naira: null,
          pending_limit_effective_at: null,
        })
        .eq('user_id', userId)
        .select('*')
        .single(),
      'spend_limits apply pending',
    ) as Record<string, unknown>;
  }

  const weekAgo = new Date(now.getTime() - 7 * 86_400_000).toISOString();
  const rows = unwrap(
    await sb
      .from('ledger_entries')
      .select('debit')
      .eq('account', userAccount(userId))
      .gt('debit', 0)
      .gte('created_at', weekAgo)
      .like('ref', 'subscribe:%'),
    'ledger_entries weekly spend',
  );
  const weekSpend = (rows ?? []).reduce((s, r) => s + Number(r.debit ?? 0), 0);
  if (weekSpend + amount > Number(limit.weekly_limit_naira)) {
    throw new HttpError(403, 'Weekly spend limit reached');
  }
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
