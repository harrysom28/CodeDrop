import { randomUUID } from 'node:crypto';
import { moneyPlay } from '../config.js';
import { HttpError } from '../errors.js';
import { getSupabase, isUuid, unwrap } from '../supabase.js';
import { balanceOf, transfer, userAccount } from './ledger.js';
import {
  createRecipient,
  listBanks,
  PaystackRefusal,
  resolveAccount,
  sendTransfer,
  startCharge,
  verifyCharge,
  verifyTransfer,
  type PaystackCharge,
  type PaystackTransfer,
} from './paystack.js';

/** Money in and out of the wallet. Every step can be repeated without paying anyone twice. */

export const MIN_DEPOSIT = 100;
export const MAX_DEPOSIT = 500_000;
export const MIN_WITHDRAWAL = 500;
export const MAX_WITHDRAWAL = 1_000_000;

/** Refuses anything to do with staking or cashing out real money while it is switched off. */
export function assertMoneyPlay() {
  if (!moneyPlay()) throw new HttpError(403, 'Naira betting is switched off', 'money_off');
}

// ── Adding money ─────────────────────────────────────────────────────────────

export async function startDeposit(userId: string, amount: number) {
  assertMoneyPlay();
  const user = unwrap(await getSupabase().from('users').select('email').eq('id', userId).maybeSingle(), 'deposit user');
  if (!user?.email) throw new HttpError(409, 'Add an email address to your account first', 'email_required');
  const reference = `dep-${randomUUID()}`;
  const started = await startCharge({ email: String(user.email), amount, reference, userId });
  return { url: started.authorization_url, reference };
}

/** Whose payment this is, or undefined when it isn't one of ours. Paystack may send metadata as text. */
function payerOf(charge: PaystackCharge): string | undefined {
  let meta = charge.metadata;
  if (typeof meta === 'string') {
    try {
      meta = JSON.parse(meta) as { userId?: string };
    } catch {
      return undefined;
    }
  }
  const id = meta && typeof meta === 'object' ? meta.userId : undefined;
  return isUuid(id) ? id : undefined;
}

/**
 * Adds a confirmed payment to its owner's wallet, once however often it is reported. Works even while
 * naira betting is off: someone who has paid must always get it.
 */
export async function creditCharge(charge: PaystackCharge): Promise<boolean> {
  const userId = payerOf(charge);
  if (charge.status !== 'success' || charge.currency !== 'NGN' || !userId || !charge.reference) return false;
  const amount = Math.floor(charge.amount / 100);
  if (amount <= 0) throw new HttpError(400, 'Invalid amount');
  const key = `paystack:${charge.reference}`;
  await transfer({ from: 'platform:paystack', to: userAccount(userId), amount, ref: key, memo: 'deposit', idempotencyKey: key, allowOverdraft: true });
  return true;
}

/** Asks Paystack directly when someone comes back from paying, rather than waiting for its webhook. */
export async function confirmDeposit(userId: string, reference: string) {
  let paid = false;
  try {
    const charge = await verifyCharge(reference);
    if (payerOf(charge) !== userId) throw new HttpError(404, 'Payment not found');
    paid = await creditCharge(charge);
  } catch (err) {
    if (!(err instanceof PaystackRefusal)) throw err;
  }
  return { paid, balance: await balanceOf(userAccount(userId)) };
}

// ── Taking money out ─────────────────────────────────────────────────────────

let bankCache: { at: number; banks: Array<{ name: string; code: string }> } | undefined;
export async function banks() {
  assertMoneyPlay();
  if (!bankCache || Date.now() - bankCache.at > 24 * 3600_000) {
    const all = await listBanks();
    bankCache = { at: Date.now(), banks: all.map(({ name, code }) => ({ name, code })).sort((a, b) => a.name.localeCompare(b.name)) };
  }
  return bankCache.banks;
}

export async function accountNameOf(accountNumber: string, bankCode: string) {
  assertMoneyPlay();
  try {
    return (await resolveAccount(accountNumber, bankCode)).account_name;
  } catch (err) {
    if (err instanceof PaystackRefusal) throw new HttpError(400, "We couldn't find that account. Check the number and bank.", 'account_not_found');
    throw err;
  }
}

/** Holds the money and waits for an admin. Nothing is sent to a bank here. */
export async function requestWithdrawal(userId: string, input: { amount: number; accountNumber: string; bankCode: string }) {
  assertMoneyPlay();
  const user = unwrap(await getSupabase().from('users').select('id_verified').eq('id', userId).maybeSingle(), 'withdraw user');
  if (!user?.id_verified) throw new HttpError(403, 'Verify your ID before you withdraw', 'id_required');
  if ((await balanceOf(userAccount(userId))) < input.amount) throw new HttpError(402, "You don't have that much in your wallet", 'not_enough_money');
  const bank = (await banks()).find((b) => b.code === input.bankCode);
  if (!bank) throw new HttpError(400, 'Choose your bank from the list');
  const name = await accountNameOf(input.accountNumber, input.bankCode);
  const recipient = await createRecipient({ name, accountNumber: input.accountNumber, bankCode: input.bankCode });
  const { data, error } = await getSupabase().rpc('request_withdrawal', {
    p_user_id: userId,
    p_amount: input.amount,
    p_recipient_code: recipient.recipient_code,
    p_account_name: name,
    p_bank_name: bank.name,
    p_account_last4: input.accountNumber.slice(-4),
  });
  if (error?.code === 'P0002') throw new HttpError(402, "You don't have that much in your wallet", 'not_enough_money');
  if (error?.code === 'P0020') throw new HttpError(403, 'Verify your ID before you withdraw', 'id_required');
  if (error) throw new Error(`request_withdrawal: ${error.message}`);
  return { id: String(data), status: 'pending' as const, accountName: name };
}

const mapWithdrawal = (r: Record<string, unknown>) => ({
  id: String(r.id),
  amount: Number(r.amount),
  accountName: String(r.account_name),
  bankName: String(r.bank_name),
  accountLast4: String(r.account_last4),
  status: String(r.status),
  createdAt: String(r.created_at),
});

export async function withdrawalsOf(userId: string) {
  const rows = unwrap(
    await getSupabase().from('withdrawals').select('*').eq('user_id', userId).order('created_at', { ascending: false }).limit(20),
    'my withdrawals',
  );
  return (rows ?? []).map(mapWithdrawal);
}

/** Those waiting for an admin or for the bank, oldest first. */
export async function openWithdrawals() {
  const rows = unwrap(
    await getSupabase().from('withdrawals').select('*').in('status', ['pending', 'sending']).order('created_at').limit(200),
    'open withdrawals',
  );
  return (rows ?? []).map((r) => ({ ...mapWithdrawal(r), userId: String(r.user_id) }));
}

async function finish(id: string, status: 'paid' | 'refunded', from: string[]): Promise<boolean> {
  const { data, error } = await getSupabase().rpc('finish_withdrawal', { p_id: id, p_status: status, p_from: from });
  if (error) throw new Error(`finish_withdrawal: ${error.message}`);
  return Boolean(data);
}

/** Applies what Paystack says about a transfer, from its webhook or because we asked. */
export async function recordTransfer(t: PaystackTransfer) {
  if (!isUuid(t.reference)) return;
  if (t.status === 'success') await finish(t.reference, 'paid', ['sending']);
  else if (['failed', 'reversed', 'abandoned', 'rejected', 'blocked'].includes(t.status)) await finish(t.reference, 'refunded', ['sending', 'paid']);
}

async function withdrawalById(id: string) {
  const row = isUuid(id) ? unwrap(await getSupabase().from('withdrawals').select('*').eq('id', id).maybeSingle(), 'withdrawal') : null;
  if (!row) throw new HttpError(404, 'Withdrawal not found');
  return row;
}

/** The transfer Paystack has under this id, or undefined when it has none. Throws when it can't say. */
async function transferSent(id: string): Promise<PaystackTransfer | undefined> {
  try {
    return await verifyTransfer(id);
  } catch (err) {
    if (err instanceof PaystackRefusal && (err.httpStatus === 404 || /not found/i.test(err.message))) return undefined;
    throw err;
  }
}

/**
 * Sends an approved withdrawal. If Paystack's answer is lost, the withdrawal stays "sending" and is never
 * refunded on a guess; approving it again asks Paystack what happened and only resends if it has no record.
 */
export async function approveWithdrawal(id: string) {
  assertMoneyPlay();
  const row = await withdrawalById(id);
  if (row.status === 'pending') {
    unwrap(
      await getSupabase().from('withdrawals').update({ status: 'sending', updated_at: new Date().toISOString() }).eq('id', id).eq('status', 'pending'),
      'withdrawal sending',
    );
  } else if (row.status !== 'sending') {
    throw new HttpError(409, `This withdrawal is already ${row.status}`);
  }
  let known = row.status === 'sending' ? await transferSent(id) : undefined;
  try {
    known ??= await sendTransfer({ amount: Number(row.amount), recipient: String(row.recipient_code), reference: id });
  } catch (err) {
    if (!(err instanceof PaystackRefusal)) throw err;
    known = await transferSent(id);
    if (!known) {
      // Paystack has no trace of it, so it is safe to put back in the queue, where it can be refused too.
      unwrap(await getSupabase().from('withdrawals').update({ status: 'pending' }).eq('id', id).eq('status', 'sending'), 'withdrawal back');
      throw new HttpError(502, `Paystack said: ${err.message}. Nothing was sent.`, 'transfer_refused');
    }
  }
  await recordTransfer({ ...known, reference: id });
  return mapWithdrawal(await withdrawalById(id));
}

/** Gives the money back. Only before it has been sent. */
export async function rejectWithdrawal(id: string) {
  await withdrawalById(id);
  if (!(await finish(id, 'refunded', ['pending']))) throw new HttpError(409, 'Only a withdrawal that is still waiting can be refused');
  return mapWithdrawal(await withdrawalById(id));
}
