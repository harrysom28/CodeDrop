import { Body, Button, Card, Chip, Empty, ErrorState, Loading, Mono, Screen, TextTabs } from '@/components/ui';
import { apiGet, apiPost } from '@/lib/api';
import { useSession } from '@/lib/session';
import { betText, type SlipLeg } from '@/lib/slipText';
import { theme } from '@/theme';
import { BOOKIES, BOOKIE_LABELS, type Bookie } from '@codedrop/shared';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { ScrollView, Text, TextInput, View } from 'react-native';

const RESULT: Record<string, string> = { won: 'Won', lost: 'Lost', void: 'Void' };
const naira = (n: number) => `${n < 0 ? '-' : ''}₦${Math.abs(n).toLocaleString('en-NG')}`;
const plColor = (n: number) => (n > 0 ? theme.accent : n < 0 ? theme.loss : theme.text);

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
    queryFn: () => apiGet<{ items: Array<{ _id: string; code?: string; bookie?: string; result: string; stakeNaira: number; legs?: SlipLeg[] }> }>(`/me/bets?status=${tab}`),
  });

  const settledSomething = [summary.data?.totalPlNaira, summary.data?.singlesPlNaira, summary.data?.longAccasPlNaira, summary.data?.copiedPlNaira].some(Boolean);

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

  if (list.isError) return <ErrorState message={(list.error as Error).message} onRetry={() => void list.refetch()} />;

  return (
    <Screen style={{ paddingHorizontal: 0 }}>
      <ScrollView contentContainerStyle={{ padding: 16 }}>
        <Body muted>Profit this month</Body>
        <Mono style={{ fontSize: 28, color: plColor(summary.data?.totalPlNaira ?? 0) }}>
          {naira(summary.data?.totalPlNaira ?? 0)}
        </Mono>
        {settledSomething ? (
          <>
            <Body muted>
              Singles {naira(summary.data!.singlesPlNaira)} · Accas 5+ {naira(summary.data!.longAccasPlNaira)} · Copied{' '}
              {naira(summary.data!.copiedPlNaira)}
            </Body>
            <Card style={{ marginTop: 12 }}>
              <Body>{summary.data!.insight}</Body>
            </Card>
          </>
        ) : (
          <Body muted>{summary.data?.insight ?? ''}</Body>
        )}
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6, marginTop: 12 }}>
          {BOOKIES.map((b) => (
            <Chip key={b} label={BOOKIE_LABELS[b]} on={bookie === b} onPress={() => setBookie(b)} />
          ))}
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
          <Button label={busy ? 'Adding' : 'Add bet'} disabled={busy || !code.trim()} onPress={() => void trackBet()} />
        </View>
        <View style={{ marginTop: 20, marginHorizontal: -16 }}>
          <TextTabs tabs={[{ id: 'open', label: 'Open' }, { id: 'settled', label: 'Settled' }]} value={tab} onChange={setTab} />
        </View>
        {list.isLoading ? (
          <Loading />
        ) : !list.data?.items.length ? (
          <Empty title="No bets" body="Track a code you placed on your own bookie. We never hold the stake." />
        ) : (
          list.data.items.map((b) => (
            <Card key={b._id} style={{ marginTop: 8 }}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
                <Text style={{ flex: 1, color: theme.text, fontFamily: theme.font.uiSemi, fontSize: 15 }}>
                  {b.legs?.length === 1 ? betText(b.legs[0]!) : b.legs?.length ? `${b.legs.length} games` : 'Slip'}
                </Text>
                <Mono>₦{Number(b.stakeNaira).toLocaleString('en-NG')}</Mono>
              </View>
              <Body muted style={{ marginTop: 4, fontSize: 13 }}>
                {[b.bookie && (BOOKIE_LABELS[b.bookie as Bookie] ?? b.bookie), b.code, tab === 'settled' && RESULT[b.result]].filter(Boolean).join(' · ')}
              </Body>
            </Card>
          ))
        )}
      </ScrollView>
    </Screen>
  );
}
