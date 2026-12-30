import { useQuery } from '@tanstack/react-query';
import { apiGet } from './api';

export interface Withdrawal {
  id: string;
  amount: number;
  bankName: string;
  accountLast4: string;
  status: 'pending' | 'sending' | 'paid' | 'refunded';
  createdAt: string;
}
export const WITHDRAWAL_STATUS: Record<Withdrawal['status'], string> = {
  pending: 'Being checked',
  sending: 'On its way',
  paid: 'Paid',
  refunded: 'Back in your wallet',
};

export const useWallet = () =>
  useQuery({
    queryKey: ['wallet'],
    queryFn: () => apiGet<{ balanceNaira: number; moneyPlay: boolean; note: string; withdrawals: Withdrawal[] }>('/me/wallet'),
  });
