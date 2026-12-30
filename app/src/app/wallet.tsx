import { NumberField } from '@/components/Field';
import { Outcome, PointsNote } from '@/components/Points';
import { Body, Button, Card, Chip, ErrorState, Loading, Mono, Screen } from '@/components/ui';
import { apiGet, apiPost } from '@/lib/api';
import { amount } from '@/lib/matchText';
import { useWallet, WITHDRAWAL_STATUS } from '@/lib/wallet';
import { theme } from '@/theme';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { router } from 'expo-router';
import * as WebBrowser from 'expo-web-browser';
import { useEffect, useState } from 'react';
import { ScrollView, Text, View } from 'react-native';

const QUICK = [500, 1000, 2000, 5000];
const MIN = 100;
const MAX = 500_000;
const naira = (n: number) => amount(n, 'naira');
const day = (iso: string) => new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });

const KINDS: Record<string, string> = {
  deposit: 'Added', stake: 'Stake', win: 'Won', refund: 'Stake back', withdrawal: 'Withdrawal', 'withdrawal returned': 'Withdrawal returned',
};
type Entry = { id: string; debit: number; credit: number; memo: string | null; createdAt: string };

export default function WalletScreen() {
  const qc = useQueryClient();
  const wallet = useWallet();
  const history = useQuery({ queryKey: ['wallet', 'history'], queryFn: () => apiGet<{ items: Entry[] }>('/me/wallet/history') });
  const [sum, setSum] = useState(1000);
  const [waiting, setWaiting] = useState<{ reference: string; url: string; sum: number } | null>(null);
  const start = useMutation({
    mutationFn: (amountNaira: number) => apiPost<{ url: string; reference: string }>('/me/wallet/deposit', { amountNaira }),
    onSuccess: (d, asked) => {
      setWaiting({ ...d, sum: asked });
      void WebBrowser.openBrowserAsync(d.url);
    },
  });
  // Paystack's page can't tell the app when it is done, so ask until the money is in.
  const paid = useQuery({
    queryKey: ['deposit', waiting?.reference],
    queryFn: () => apiPost<{ paid: boolean }>(`/me/wallet/deposit/${waiting!.reference}/confirm`),
    enabled: Boolean(waiting),
    refetchInterval: (q) => (q.state.data?.paid ? false : 8000),
  });
  const done = Boolean(paid.data?.paid);
  useEffect(() => {
    if (!done) return;
    void qc.invalidateQueries({ queryKey: ['wallet'] });
    void qc.invalidateQueries({ queryKey: ['points'] });
  }, [done, qc]);

  if (wallet.isLoading) return <Loading />;
  if (!wallet.data) return <ErrorState message={(wallet.error as Error).message} onRetry={() => void wallet.refetch()} />;
  const w = wallet.data;
  const problem = sum < MIN ? `The smallest amount is ${naira(MIN)}` : sum > MAX ? `The most you can add at once is ${naira(MAX)}` : null;

  return (
    <Screen style={{ paddingHorizontal: 0 }}>
      <ScrollView contentContainerStyle={{ padding: 16, paddingBottom: 40 }} keyboardShouldPersistTaps="handled" automaticallyAdjustKeyboardInsets>
        <Mono style={{ fontSize: 34 }}>{naira(w.balanceNaira)}</Mono>
        <Body muted>{w.note}</Body>

        {!w.moneyPlay ? null : waiting ? (
          <Card style={{ marginTop: 16, gap: 10 }}>
            <Body accessibilityLiveRegion="polite" style={done ? { color: theme.accent } : undefined}>
              {done ? `${naira(waiting.sum)} added.` : `Waiting for your ${naira(waiting.sum)} payment. It shows here within a few seconds of paying.`}
            </Body>
            {done ? (
              <Button label="Done" onPress={() => setWaiting(null)} />
            ) : (
              <>
                <Button label="Open the payment page" onPress={() => void WebBrowser.openBrowserAsync(waiting.url)} />
                <Button label="I didn't pay" variant="ghost" onPress={() => setWaiting(null)} />
              </>
            )}
          </Card>
        ) : (
          <Card style={{ marginTop: 16, gap: 12 }}>
            <NumberField label="Add money (₦)" value={sum ? String(sum) : ''} max={6} onChange={(t) => setSum(Number(t))} />
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
              {QUICK.map((n) => (
                <Chip key={n} label={naira(n)} on={sum === n} onPress={() => setSum(n)} />
              ))}
            </View>
            {problem ? <Body style={{ color: theme.warn }}>{problem}</Body> : null}
            <Button label={start.isPending ? 'Opening' : `Add ${naira(sum)}`} disabled={start.isPending || Boolean(problem)} onPress={() => start.mutate(sum)} />
            <Body muted style={{ fontSize: 13 }}>You pay on Paystack's page by card, transfer or USSD. We never see your card details.</Body>
          </Card>
        )}
        <Outcome error={start.error ?? (paid.error as Error | null)} />
        {w.moneyPlay ? (
          <View style={{ marginTop: 12 }}>
            <Button label="Withdraw to your bank" variant="outline" onPress={() => router.push('/withdraw')} />
          </View>
        ) : null}

        {w.withdrawals.length ? <Heading>Withdrawals</Heading> : null}
        {w.withdrawals.map((x) => (
          <Line key={x.id} title={`${x.bankName}, ending ${x.accountLast4}`} detail={`${day(x.createdAt)} · ${WITHDRAWAL_STATUS[x.status]}`} value={naira(x.amount)} />
        ))}
        {history.data?.items.length ? <Heading>History</Heading> : null}
        {history.data?.items.map((e) => (
          <Line key={e.id} title={KINDS[e.memo ?? ''] ?? 'Subscription'} detail={day(e.createdAt)} value={`${e.credit ? '+' : '-'}${naira(e.credit || e.debit)}`} good={e.credit > 0} />
        ))}
        <PointsNote />
      </ScrollView>
    </Screen>
  );
}

const Heading = ({ children }: { children: string }) => (
  <Text accessibilityRole="header" style={{ color: theme.text, fontFamily: theme.font.uiSemi, fontSize: 16, marginTop: 24 }}>{children}</Text>
);

function Line({ title, detail, value, good }: { title: string; detail: string; value: string; good?: boolean }) {
  return (
    <View accessible style={{ flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 10, borderBottomWidth: 1, borderBottomColor: theme.border }}>
      <View style={{ flex: 1 }}>
        <Text style={{ color: theme.text, fontFamily: theme.font.uiMed, fontSize: 15 }}>{title}</Text>
        <Body muted style={{ fontSize: 13 }}>{detail}</Body>
      </View>
      <Mono style={{ color: good ? theme.accent : theme.text }}>{value}</Mono>
    </View>
  );
}
