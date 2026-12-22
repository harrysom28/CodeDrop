import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { Router, type Request } from 'express';
import { z } from 'zod';
import { config } from '../config.js';
import { HttpError } from '../errors.js';
import { mapLedgerEntry, mapSubscription } from '../mappers.js';
import { requireUser } from '../middleware/auth.js';
import { balanceOf, transfer, userAccount } from '../services/ledger.js';
import { setSpendLimit, subscribeToTipster } from '../services/subscriptions.js';
import { verifyUserId } from '../services/idVerify.js';
import { getSupabase, isUuid, unwrap } from '../supabase.js';

export function walletRouter() {
  const r = Router();

  r.get('/me/wallet', requireUser, async (req, res) => {
    const balance = await balanceOf(userAccount(req.userId!));
    res.json({
      balanceNaira: balance,
      note: 'For subscriptions and tipster earnings. Never holds bet stakes.',
    });
  });

  r.get('/me/wallet/history', requireUser, async (req, res) => {
    const rows = unwrap(
      await getSupabase()
        .from('ledger_entries')
        .select('*')
        .eq('account', userAccount(req.userId!))
        .order('created_at', { ascending: false })
        .limit(100),
      'wallet history',
    );
    res.json({ items: (rows ?? []).map((x) => mapLedgerEntry(x as Record<string, unknown>)) });
  });

  /** Dev/test top-up using atomic ledger_transfer RPC. Production uses Paystack webhook. */
  r.post('/me/wallet/topup-dev', requireUser, async (req, res) => {
    if (config.NODE_ENV === 'production') throw new HttpError(404, 'Not found');
    const body = z.object({ amountNaira: z.number().int().min(100).max(1_000_000) }).parse(req.body);
    const ref = `topup-dev:${req.userId}:${randomUUID()}`;
    await transfer({
      from: 'platform:paystack',
      to: userAccount(req.userId!),
      amount: body.amountNaira,
      ref,
      idempotencyKey: ref,
      allowOverdraft: true,
    });
    res.json({ balanceNaira: await balanceOf(userAccount(req.userId!)) });
  });

  r.post('/webhooks/paystack', async (req: Request, res) => {
    if (!config.PAYSTACK_SECRET_KEY) throw new HttpError(501, 'Paystack not configured');
    const signature = req.header('x-paystack-signature') ?? '';
    const raw = req.rawBody ?? Buffer.from(JSON.stringify(req.body));
    const expected = createHmac('sha512', config.PAYSTACK_WEBHOOK_SECRET ?? config.PAYSTACK_SECRET_KEY)
      .update(raw)
      .digest('hex');
    const a = Buffer.from(signature);
    const b = Buffer.from(expected);
    if (a.length !== b.length || !timingSafeEqual(a, b)) throw new HttpError(401, 'Invalid signature');

    const event = req.body as {
      event?: string;
      data?: { reference?: string; amount?: number; metadata?: { userId?: string } };
    };
    if (event.event === 'charge.success' && event.data?.reference && isUuid(event.data.metadata?.userId)) {
      const amountNaira = Math.round((event.data.amount ?? 0) / 100);
      if (amountNaira <= 0) throw new HttpError(400, 'Invalid amount');
      const userId = event.data.metadata.userId;
      const key = `paystack:${event.data.reference}`;
      await transfer({
        from: 'platform:paystack',
        to: userAccount(userId),
        amount: amountNaira,
        ref: key,
        idempotencyKey: key,
        allowOverdraft: true,
      });
    }
    res.sendStatus(200);
  });

  r.post('/me/subscriptions', requireUser, async (req, res) => {
    const body = z
      .object({ tipsterId: z.string(), amountNaira: z.number().int().min(500).max(500_000) })
      .parse(req.body);
    if (!isUuid(body.tipsterId)) throw new HttpError(404, 'Tipster not found');
    const tipster = unwrap(
      await getSupabase().from('users').select('id, id_verified').eq('id', body.tipsterId).maybeSingle(),
      'subscription tipster lookup',
    );
    if (!tipster?.id_verified) throw new HttpError(400, 'Tipster must be ID verified to charge');
    const sub = await subscribeToTipster({
      subscriberId: req.userId!,
      tipsterId: String(tipster.id),
      amountNaira: body.amountNaira,
    });
    res.status(201).json(sub);
  });

  r.get('/me/subscriptions', requireUser, async (req, res) => {
    const rows = unwrap(
      await getSupabase()
        .from('subscriptions')
        .select('*')
        .eq('subscriber_id', req.userId!)
        .order('created_at', { ascending: false })
        .limit(50),
      'subscriptions list',
    );
    res.json({ items: (rows ?? []).map((s) => mapSubscription(s as Record<string, unknown>)) });
  });

  r.get('/me/limits', requireUser, async (req, res) => {
    const row = unwrap(
      await getSupabase().from('spend_limits').select('*').eq('user_id', req.userId!).maybeSingle(),
      'spend limits get',
    );
    res.json(
      row
        ? {
            weeklyLimitNaira: Number(row.weekly_limit_naira),
            pendingLimitNaira: row.pending_limit_naira != null ? Number(row.pending_limit_naira) : null,
            pendingLimitEffectiveAt: row.pending_limit_effective_at ?? null,
          }
        : { weeklyLimitNaira: 50_000, pendingLimitNaira: null, pendingLimitEffectiveAt: null },
    );
  });

  r.post('/me/limits', requireUser, async (req, res) => {
    const body = z.object({ weeklyLimitNaira: z.number().int().min(0).max(5_000_000) }).parse(req.body);
    const limit = await setSpendLimit(req.userId!, body.weeklyLimitNaira);
    res.json(limit);
  });

  r.post('/me/id-verify', requireUser, async (req, res) => {
    const body = z
      .object({
        idType: z.enum(['bvn', 'nin']),
        idNumber: z.string().min(8).max(20),
        selfieBase64: z.string().optional(),
      })
      .parse(req.body);
    const out = await verifyUserId({ userId: req.userId!, ...body });
    res.json(out);
  });

  r.post('/me/wallet/withdraw', requireUser, async (req, res) => {
    if (!config.PAYSTACK_SECRET_KEY) throw new HttpError(501, 'Paystack not configured');
    const user = unwrap(
      await getSupabase().from('users').select('id_verified').eq('id', req.userId!).maybeSingle(),
      'withdraw user lookup',
    );
    if (!user?.id_verified) throw new HttpError(403, 'ID verification required to withdraw');
    const body = z
      .object({
        amountNaira: z.number().int().min(100).max(5_000_000),
        accountNumber: z.string().min(10).max(10),
        bankCode: z.string().min(2).max(10),
      })
      .parse(req.body);
    throw new HttpError(
      501,
      `Withdrawal queued for review once Paystack transfer is wired (acct ${body.accountNumber}, bank ${body.bankCode}, ₦${body.amountNaira}). See TODO_HARRISON.md.`,
    );
  });

  return r;
}
