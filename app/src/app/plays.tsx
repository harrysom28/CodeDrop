import { ChallengeCard } from '@/components/ChallengeCard';
import { PointsNote } from '@/components/Points';
import { LegRow } from '@/components/SlipLegs';
import { Body, Card, Empty, ErrorState, Loading, Mono, Screen, TextTabs } from '@/components/ui';
import { apiGet } from '@/lib/api';
import { usePoints, type Challenge, type PlayLeg } from '@/lib/matches';
import { amount, type Currency } from '@/lib/matchText';
import { theme } from '@/theme';
import { useQuery } from '@tanstack/react-query';
import { router } from 'expo-router';
import { useState } from 'react';
import { ScrollView, Text, View } from 'react-native';

type Wager = { id: string; legs: PlayLeg[]; currency: Currency; stake: number; odds: number; toReturn: number; result: 'pending' | 'won' | 'lost' | 'void'; payout: number };

const COLOR = { pending: theme.textMuted, won: theme.accent, lost: theme.loss, void: theme.textMuted };
const LABEL = { pending: 'Open', won: 'Won', lost: 'Lost', void: 'Stake back' };

/** Stays open during a break, like My bets: it only shows what you already played. */
export default function Plays() {
  const [tab, setTab] = useState<'bets' | 'challenges'>('bets');
  const balance = usePoints();
  const q = useQuery({ queryKey: ['plays'], queryFn: () => apiGet<{ wagers: Wager[]; challenges: Challenge[] }>('/me/wagers') });
  if (q.isLoading) return <Loading />;
  if (q.isError) return <ErrorState message={(q.error as Error).message} onRetry={() => void q.refetch()} />;
  const { wagers, challenges } = q.data!;
  return (
    <Screen style={{ paddingHorizontal: 0 }}>
      <View style={{ paddingHorizontal: 16, paddingBottom: 8 }}>
        <Mono style={{ fontSize: 28 }}>{balance.data ? amount(balance.data.balance, balance.data.currency) : '…'}</Mono>
      </View>
      <TextTabs tabs={[{ id: 'bets', label: 'Against CodeDrop' }, { id: 'challenges', label: 'Challenges' }]} value={tab} onChange={setTab} />
      <ScrollView contentContainerStyle={{ padding: 16 }}>
        {tab === 'bets' ? (
          wagers.length ? (
            wagers.map((w) => (
              <Card key={w.id} style={{ marginBottom: 10, gap: 12 }}>
                <View style={{ flexDirection: 'row', alignItems: 'center' }}>
                  <Body style={{ flex: 1 }}>
                    <Mono>{amount(w.stake, w.currency)}</Mono> at <Mono>{w.odds.toFixed(2)}</Mono>
                  </Body>
                  <Text style={{ color: COLOR[w.result], fontFamily: theme.font.uiSemi }}>
                    {LABEL[w.result]}
                    {w.result === 'won' ? ` ${amount(w.payout, w.currency)}` : w.result === 'pending' ? `, returns ${amount(w.toReturn, w.currency)}` : ''}
                  </Text>
                </View>
                {w.legs.map((l) => (
                  <LegRow key={l.fixtureId} leg={l} extra={l.result && l.result !== 'pending' ? LABEL[l.result as Wager['result']] : undefined} />
                ))}
              </Card>
            ))
          ) : (
            <Empty title="No plays yet" body="Pick a slip or a match in Play." />
          )
        ) : challenges.length ? (
          challenges.map((c) => (
            <ChallengeCard key={c.id} c={c} action={c.status === 'open' ? { label: 'View', outline: true, onPress: () => router.push(`/challenge/${c.id}`) } : undefined} />
          ))
        ) : (
          <Empty title="No challenges yet" body="Open a match and challenge someone to disagree." />
        )}
        <PointsNote />
      </ScrollView>
    </Screen>
  );
}
