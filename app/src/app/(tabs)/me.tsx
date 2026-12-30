import { Body, Button, Card, ListRow, Mono, Screen, Title } from '@/components/ui';
import { apiGet } from '@/lib/api';
import { signOut } from '@/lib/auth';
import { usePoints } from '@/lib/matches';
import { amount } from '@/lib/matchText';
import { useWallet } from '@/lib/wallet';
import { useSession } from '@/lib/session';
import { theme } from '@/theme';
import type { ApiUser } from '@codedrop/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { router } from 'expo-router';
import { ScrollView, View } from 'react-native';

export default function Me() {
  const month = new Date().toISOString().slice(0, 7);
  const sessionUser = useSession((s) => s.user);
  const qc = useQueryClient();
  const me = useQuery({ queryKey: ['me'], queryFn: () => apiGet<ApiUser>('/me'), initialData: sessionUser ?? undefined });
  const wallet = useWallet();
  const bets = useQuery({
    queryKey: ['bets', 'open'],
    queryFn: () => apiGet<{ items: unknown[] }>('/me/bets?status=open'),
  });

  const summary = useQuery({
    queryKey: ['bets-summary', month],
    queryFn: () => apiGet<{ totalPlNaira: number }>(`/me/bets/summary?month=${month}`),
  });
  const profit = summary.data?.totalPlNaira ?? 0;

  const plays = usePoints();

  const u = me.data;

  return (
    <Screen style={{ paddingHorizontal: 0 }}>
      <ScrollView contentContainerStyle={{ padding: 16, paddingBottom: 40 }}>
        <Title>{u?.displayName ?? u?.handle ?? 'You'}</Title>
        {u?.handle ? <Body muted>@{u.handle}</Body> : null}
        {u?.email ? <Body muted>{u.email}</Body> : null}
        <Card style={{ marginTop: 16, padding: 0 }}>
          <View style={{ padding: 16 }}>
            <Body muted>Profit this month</Body>
            <Mono style={{ fontSize: 30, marginTop: 4, color: profit > 0 ? theme.accent : profit < 0 ? theme.loss : theme.text }}>
              {profit < 0 ? '-' : ''}₦{Math.abs(profit).toLocaleString('en-NG')}
            </Mono>
            <Body muted style={{ marginTop: 4, fontSize: 13 }}>From settled bets you tracked here.</Body>
          </View>
          <ListRow label="My bets" detail={bets.data ? `${bets.data.items.length} open` : undefined} onPress={() => router.push('/bets')} />
        </Card>
        {wallet.data?.balanceNaira && !wallet.data.moneyPlay ? (
          <Card style={{ marginTop: 12 }}>
            <Body muted>Wallet</Body>
            <Mono style={{ fontSize: 22, marginTop: 4 }}>₦{wallet.data.balanceNaira.toLocaleString('en-NG')}</Mono>
            <Body style={{ marginTop: 8 }}>{wallet.data.note}</Body>
          </Card>
        ) : null}
        <Card style={{ marginTop: 12, padding: 0 }}>
          {wallet.data?.moneyPlay ? <ListRow first label="Wallet" detail={amount(wallet.data.balanceNaira, 'naira')} onPress={() => router.push('/wallet')} /> : null}
          <ListRow first={!wallet.data?.moneyPlay} label="My plays" detail={plays.data?.currency === 'points' ? amount(plays.data.balance, 'points') : undefined} onPress={() => router.push('/plays')} />
          <ListRow label="Leaders" onPress={() => router.push('/leaders')} />
          <ListRow label="Limits & take a break" onPress={() => router.push('/limits')} />
          <ListRow label="Claim your channel" onPress={() => router.push('/claim')} />
          <ListRow label="Settings" onPress={() => router.push('/settings')} />
        </Card>
        <View style={{ marginTop: 16 }}>
          <Button
            label="Sign out"
            variant="ghost"
            onPress={() => {
              void signOut().then(() => {
                qc.clear();
                router.replace('/(onboarding)/email');
              });
            }}
          />
        </View>
      </ScrollView>
    </Screen>
  );
}
