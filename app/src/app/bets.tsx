import { Body, Button, Card, Empty, ErrorState, Loading, Mono, Screen } from '@/components/ui';
import { apiGet, apiPost } from '@/lib/api';
import { useSession } from '@/lib/session';
import { theme } from '@/theme';
import { BOOKIES, BOOKIE_LABELS, type Bookie } from '@codedrop/shared';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Pressable, ScrollView, Text, TextInput, View } from 'react-native';

export default function MyBets() {
  const month = new Date().toISOString().slice(0, 7);
  const defaultBookie = (useSession((s) => s.user?.mainBookie) as Bookie | undefined) ?? 'sportybet';
  const defaultStake = useSession((s) => s.user?.unitNaira ?? 1000);
  const [tab, setTab] = useState<'open' | 'settled'>('open');
  const [code, setCode] = useState('');
  const [bookie, setBookie] = useState<Bookie>(defaultBookie);
  const [stake, setStake] = useState(String(defaultStake));
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const summary = useQuery({
    queryKey: ['bets-summary', month],
    queryFn: () =>
      apiGet<{ totalPlNaira: number; singlesPlNaira: number; longAccasPlNaira: number; copiedPlNaira: number; insight: string }>(
        `/me/bets/summary?month=${month}`,
      ),
  });
  const list = useQuery({
    queryKey: ['bets', tab],
    queryFn: () => apiGet<{ items: Array<{ _id: string; code?: string; bookie?: string; result: string; stakeNaira: number }> }>(`/me/bets?status=${tab}`),
  });

  async function trackBet() {
    const stakeNaira = Number(stake);
    if (!code.trim() || !Number.isFinite(stakeNaira) || stakeNaira < 1) {
      setError('Enter a valid code and stake amount.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await apiPost('/me/bets', { code: code.trim().toUpperCase(), bookie, stakeNaira, source: 'imported' });
      setCode('');
      void list.refetch();
      void summary.refetch();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  if (list.isLoading) return <Loading />;
  if (list.isError) return <ErrorState message={(list.error as Error).message} onRetry={() => void list.refetch()} />;

  return (
    <Screen style={{ paddingHorizontal: 0 }}>
      <ScrollView contentContainerStyle={{ padding: 16 }}>
        <Mono style={{ fontSize: 28, color: (summary.data?.totalPlNaira ?? 0) >= 0 ? theme.accent : theme.loss }}>
          ₦{(summary.data?.totalPlNaira ?? 0).toLocaleString('en-NG')}
        </Mono>
        <Body muted>
          Singles ₦{summary.data?.singlesPlNaira ?? 0} · Accas 5+ ₦{summary.data?.longAccasPlNaira ?? 0} · Copied ₦
          {summary.data?.copiedPlNaira ?? 0}
        </Body>
        {summary.data?.insight ? (
          <Card style={{ marginTop: 12, backgroundColor: theme.warnSurface, borderColor: theme.unverifiedBorder }}>
            <Body style={{ color: theme.warn }}>{summary.data.insight}</Body>
          </Card>
        ) : null}
        <View style={{ flexDirection: 'row', gap: 8, marginTop: 16 }}>
          <Button label="Open" variant={tab === 'open' ? 'primary' : 'outline'} onPress={() => setTab('open')} />
          <Button label="Settled" variant={tab === 'settled' ? 'primary' : 'outline'} onPress={() => setTab('settled')} />
        </View>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6, marginTop: 12 }}>
          {BOOKIES.map((b) => {
            const active = bookie === b;
            return (
              <Pressable
                key={b}
                onPress={() => setBookie(b)}
                style={{
                  minHeight: 36,
                  paddingHorizontal: 12,
                  borderRadius: 999,
                  borderWidth: 1,
                  borderColor: active ? theme.accentBorder : theme.border,
                  backgroundColor: active ? theme.accentSurface : theme.surface,
                  justifyContent: 'center',
                }}
              >
                <Text style={{ color: active ? theme.accent : theme.text, fontFamily: theme.font.uiMed, fontSize: 13 }}>
                  {BOOKIE_LABELS[b]}
                </Text>
              </Pressable>
            );
          })}
        </ScrollView>
        <View style={{ flexDirection: 'row', gap: 8, marginTop: 10 }}>
          <TextInput
            value={code}
            onChangeText={setCode}
            placeholder="Booking code"
            placeholderTextColor={theme.textMuted}
            autoCapitalize="characters"
            style={{
              flex: 1,
              minHeight: 44,
              borderRadius: 12,
              borderWidth: 1,
              borderColor: theme.borderStrong,
              color: theme.text,
              paddingHorizontal: 12,
              fontFamily: theme.font.mono,
              backgroundColor: theme.surfaceSunken,
            }}
          />
          <TextInput
            value={stake}
            onChangeText={setStake}
            placeholder="₦ Stake"
            placeholderTextColor={theme.textMuted}
            keyboardType="number-pad"
            style={{
              width: 110,
              minHeight: 44,
              borderRadius: 12,
              borderWidth: 1,
              borderColor: theme.borderStrong,
              color: theme.text,
              paddingHorizontal: 12,
              fontFamily: theme.font.mono,
              backgroundColor: theme.surfaceSunken,
            }}
          />
        </View>
        {error ? <Body style={{ color: theme.loss, marginTop: 8 }}>{error}</Body> : null}
        <View style={{ marginTop: 8 }}>
          <Button label={busy ? 'Tracking…' : 'Track'} disabled={busy || !code.trim()} onPress={() => void trackBet()} />
        </View>
        {!list.data?.items.length ? (
          <Empty title="No bets" body="Track a code you placed on your own bookie. We never hold the stake." />
        ) : (
          list.data.items.map((b) => (
            <Card key={b._id} style={{ marginTop: 8 }}>
              <Mono>{b.code ?? 'Slip'}</Mono>
              <Body>
                {b.bookie ? `${BOOKIE_LABELS[b.bookie as Bookie] ?? b.bookie} · ` : ''}
                {b.result} · ₦{Number(b.stakeNaira).toLocaleString('en-NG')}
              </Body>
            </Card>
          ))
        )}
      </ScrollView>
    </Screen>
  );
}
