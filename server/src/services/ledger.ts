import { HttpError } from '../errors.js';
import { getSupabase, unwrap } from '../supabase.js';

/**
 * Double-entry ledger backed by atomic Postgres RPCs in Supabase.
 * Balances are always derived from sum(credit - debit).
 */

export type Account =
  | `user:${string}`
  | `tipster:${string}`
  | `escrow:${string}`
  | 'platform:fees'
  | 'platform:paystack'
  | 'platform:clearing';

export async function balanceOf(account: Account): Promise<number> {
  const data = unwrap(
    await getSupabase().rpc('ledger_balance', { p_account: account }),
    'ledger_balance',
  );
  return Number(data ?? 0);
}

export async function postEntry(input: {
  account: Account;
  debit?: number;
  credit?: number;
  ref: string;
  memo?: string;
  idempotencyKey?: string;
}) {
  const debit = input.debit ?? 0;
  const credit = input.credit ?? 0;
  if (debit < 0 || credit < 0) throw new HttpError(400, 'Amounts must be non-negative');
  if (debit === 0 && credit === 0) throw new HttpError(400, 'Empty entry');

  const sb = getSupabase();
  if (input.idempotencyKey) {
    const existing = unwrap(
      await sb.from('ledger_entries').select('*').eq('idempotency_key', input.idempotencyKey).maybeSingle(),
      'ledger_entries idempotency lookup',
    );
    if (existing) return existing;
  }

  return unwrap(
    await sb
      .from('ledger_entries')
      .insert({
        account: input.account,
        debit,
        credit,
        ref: input.ref,
        memo: input.memo ?? null,
        idempotency_key: input.idempotencyKey ?? null,
      })
      .select('*')
      .single(),
    'ledger_entries insert',
  );
}

/**
 * Move amount from one account to another as a single atomic Postgres transaction
 * protected by an advisory lock on the source account.
 */
export async function transfer(input: {
  from: Account;
  to: Account;
  amount: number;
  ref: string;
  memo?: string;
  idempotencyKey?: string;
  allowOverdraft?: boolean;
}) {
  if (input.amount <= 0) throw new HttpError(400, 'Amount must be positive');

  const { error } = await getSupabase().rpc('ledger_transfer', {
    p_from: input.from,
    p_to: input.to,
    p_amount: input.amount,
    p_ref: input.ref,
    p_memo: input.memo ?? null,
    p_idempotency_key: input.idempotencyKey ?? null,
    p_allow_overdraft: Boolean(input.allowOverdraft),
  });
  if (error) {
    // The same transfer was made at the same moment by someone else, such as a webhook. It is done, once.
    if (input.idempotencyKey && error.code === '23505') return;
    if (error.message.includes('Insufficient balance') || error.code === 'P0002') {
      throw new HttpError(402, 'Insufficient balance');
    }
    throw new Error(`ledger_transfer: ${error.message}`);
  }
}

export function userAccount(userId: string): Account {
  return `user:${userId}`;
}
export function tipsterAccount(userId: string): Account {
  return `tipster:${userId}`;
}
export function escrowAccount(subId: string): Account {
  return `escrow:${subId}`;
}
