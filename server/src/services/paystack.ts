import { config } from '../config.js';
import { HttpError } from '../errors.js';

/** The few Paystack calls we use. Amounts are in naira here and in kobo on the wire. */

export interface PaystackCharge {
  reference: string;
  status: string;
  amount: number;
  currency: string;
  metadata?: { userId?: string } | string | null;
}
export interface PaystackTransfer {
  reference: string;
  status: string;
}

type FetchFn = (url: string, init?: RequestInit) => Promise<Pick<Response, 'status' | 'json'>>;
let fetchFn: FetchFn = (url, init) => fetch(url, init);
let testKey: string | undefined;
/** Test-only: answers in place of Paystack. */
export function setPaystackForTests(fn: FetchFn | undefined) {
  fetchFn = fn ?? ((url, init) => fetch(url, init));
  testKey = fn && 'sk_test_fake';
}
export const paystackKey = () => testKey ?? config.PAYSTACK_SECRET_KEY;

/** Paystack understood us and said no. Anything else (a timeout, a 500) leaves the outcome unknown. */
export class PaystackRefusal extends Error {
  constructor(
    public httpStatus: number,
    message: string,
  ) {
    super(message);
  }
}

async function request<T>(method: 'GET' | 'POST', path: string, body?: unknown): Promise<T> {
  const key = paystackKey();
  if (!key) throw new HttpError(501, 'Payments are not set up yet');
  const res = await fetchFn(`https://api.paystack.co${path}`, {
    method,
    headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
    ...(body ? { body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(20_000),
  });
  const json = (await res.json()) as { status?: boolean; message?: string; data?: T };
  if (res.status >= 400 && res.status < 500) throw new PaystackRefusal(res.status, json.message ?? 'Refused');
  if (res.status >= 500 || !json.status) throw new Error(`Paystack ${path}: HTTP ${res.status}`);
  return json.data as T;
}

const kobo = (naira: number) => naira * 100;

export const startCharge = (input: { email: string; amount: number; reference: string; userId: string }) =>
  request<{ authorization_url: string; reference: string }>('POST', '/transaction/initialize', {
    email: input.email,
    amount: kobo(input.amount),
    currency: 'NGN',
    reference: input.reference,
    metadata: { userId: input.userId },
  });

export const verifyCharge = (reference: string) => request<PaystackCharge>('GET', `/transaction/verify/${encodeURIComponent(reference)}`);

export const listBanks = () => request<Array<{ name: string; code: string }>>('GET', '/bank?country=nigeria&currency=NGN&perPage=100');

export const resolveAccount = (accountNumber: string, bankCode: string) =>
  request<{ account_name: string }>('GET', `/bank/resolve?account_number=${encodeURIComponent(accountNumber)}&bank_code=${encodeURIComponent(bankCode)}`);

export const createRecipient = (input: { name: string; accountNumber: string; bankCode: string }) =>
  request<{ recipient_code: string; details?: { bank_name?: string } }>('POST', '/transferrecipient', {
    type: 'nuban',
    name: input.name,
    account_number: input.accountNumber,
    bank_code: input.bankCode,
    currency: 'NGN',
  });

/** `reference` is the withdrawal's own id, so Paystack refuses to send the same one twice. */
export const sendTransfer = (input: { amount: number; recipient: string; reference: string }) =>
  request<PaystackTransfer>('POST', '/transfer', {
    source: 'balance',
    amount: kobo(input.amount),
    currency: 'NGN',
    recipient: input.recipient,
    reference: input.reference,
    reason: 'CodeDrop withdrawal',
  });

export const verifyTransfer = (reference: string) => request<PaystackTransfer>('GET', `/transfer/verify/${encodeURIComponent(reference)}`);
