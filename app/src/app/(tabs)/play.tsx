import { ChallengeCard } from '@/components/ChallengeCard';
import { OddsList } from '@/components/OddsList';
import { Outcome, PointsBar, PointsNote, StakePicker } from '@/components/Points';
import { SlipBar } from '@/components/SlipBar';
import { LegRow } from '@/components/SlipLegs';
import { Body, Button, Card, Chip, Empty, ErrorState, Loading, Mono, TextTabs } from '@/components/ui';
import { track } from '@/lib/analytics';
import { apiGet, apiPost } from '@/lib/api';
import { type BuiltSlip, type Challenge, useCurrency } from '@/lib/matches';
import { slipReturn } from '@/lib/betSlip';
import { chanceInWords, kickoffText } from '@/lib/matchText';
import { useSlip } from '@/lib/slipStore';
import { theme } from '@/theme';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { router } from 'expo-router';
import { useState } from 'react';
import { Pressable, RefreshControl, ScrollView, Share, View } from 'react-native';

const TABS = [
  { id: 'matches', label: 'Matches' },
  { id: 'slips', label: 'Ready-made' },
  { id: 'challenges', label: 'Challenges' },
] as const;
type Tab = (typeof TABS)[number]['id'];

const KINDS = [
  { id: 'games=3', label: '3 games' },
  { id: 'games=5', label: '5 games' },
  { id: 'games=8', label: '8 games' },
  { id: 'odds=2', label: '2 odds' },
  { id: 'odds=5', label: '5 odds' },
  { id: 'odds=10', label: '10 odds' },
];

export default function PlayScreen() {
  const [tab, setTab] = useState<Tab>('matches');
  return (
    <View style={{ flex: 1, backgroundColor: theme.bg }}>
      <PointsBar />
      <TextTabs tabs={[...TABS]} value={tab} onChange={setTab} />
      {tab === 'slips' ? <Slips /> : tab === 'matches' ? <OddsList /> : <Challenges />}
      <SlipBar />
    </View>
  );
}

function Slips() {
  const qc = useQueryClient();
  const [kind, setKind] = useState('games=5');
  const [stake, setStake] = useState(100);
  const q = useQuery({ queryKey: ['slip', kind], queryFn: () => apiGet<{ slip: BuiltSlip | null }>(`/matches/slip?${kind}`) });
  const slip = q.data?.slip;
  const { money } = useCurrency();
  const hasSlip = useSlip((s) => s.picks.length > 0);
  const setPicks = useSlip((s) => s.setPicks);
  const play = useMutation({
    mutationFn: (s: BuiltSlip) =>
      apiPost<{ toReturn: number }>('/me/wagers', {
        legs: s.legs.map(({ fixtureId, market, selection }) => ({ fixtureId, market, selection })),
        stake,
        odds: s.odds,
      }),
    onSuccess: () => {
      track('points_bet_placed', { games: slip?.legs.length });
      void qc.invalidateQueries({ queryKey: ['points'] });
      void qc.invalidateQueries({ queryKey: ['plays'] });
      void qc.invalidateQueries({ queryKey: ['wallet'] });
    },
    // The odds may have moved or a game may have started, so show the slip as it is now.
    onError: () => void q.refetch(),
  });

  return (
    <ScrollView
      contentContainerStyle={{ paddingVertical: 16 }}
      refreshControl={<RefreshControl refreshing={q.isRefetching} onRefresh={() => void q.refetch()} tintColor={theme.accent} />}
    >
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6, paddingHorizontal: 16 }}>
        {KINDS.map((k) => (
          <Chip
            key={k.id}
            label={k.label}
            on={kind === k.id}
            onPress={() => {
              setKind(k.id);
              play.reset();
            }}
          />
        ))}
      </ScrollView>
      <View style={{ paddingHorizontal: 16 }}>
        {q.isLoading ? (
          <Loading />
        ) : q.isError ? (
          <ErrorState message={(q.error as Error).message} onRetry={() => void q.refetch()} />
        ) : !slip ? (
          <Empty title="Not enough games" body="There aren't enough upcoming matches for this slip. Try a shorter one." />
        ) : (
          <>
            <Card style={{ marginTop: 12, padding: 0 }}>
              <View style={{ padding: 16 }}>
                <Mono style={{ fontSize: 34 }}>{slip.odds.toFixed(2)}</Mono>
                <Body>Lands {chanceInWords(slip.chance)}</Body>
              </View>
              {slip.legs.map((l) => (
                <Pressable
                  key={l.fixtureId}
                  accessibilityRole="button"
                  onPress={() => router.push(`/match/${l.fixtureId}`)}
                  style={{ paddingHorizontal: 16, paddingVertical: 12, borderTopWidth: 1, borderTopColor: theme.border }}
                >
                  <LegRow leg={l} extra={`${kickoffText(l.kickoff)} · ${Math.round(l.chance * 100)}% chance`} />
                </Pressable>
              ))}
              <View style={{ padding: 16, gap: 12, borderTopWidth: 1, borderTopColor: theme.border }}>
                <StakePicker
                  value={stake}
                  onChange={(n) => {
                    setStake(n);
                    play.reset();
                  }}
                />
                <Button
                  label={play.isPending ? 'Placing' : play.isSuccess ? 'Placed' : `Play ${money(stake)}, returns ${money(slipReturn(slip.legs, stake))}`}
                  disabled={play.isPending || play.isSuccess}
                  onPress={() => play.mutate(slip)}
                />
                <Button
                  label={hasSlip ? 'Replace my slip with this' : 'Edit this slip'}
                  variant="outline"
                  onPress={() => {
                    setPicks(slip.legs);
                    router.push('/slip');
                  }}
                />
                <Button
                  label="Share these picks"
                  variant="ghost"
                  onPress={() =>
                    void Share.share({
                      message: [...slip.legs.map((l) => `${l.homeTeam} vs ${l.awayTeam}: ${l.label} (${l.odds.toFixed(2)})`), `Total odds ${slip.odds.toFixed(2)}. Lands ${chanceInWords(slip.chance)}. 18+`].join('\n'),
                    })
                  }
                />
              </View>
            </Card>
            <Outcome done={play.isSuccess ? "You're on. It settles after the last game." : null} error={play.error} />
          </>
        )}
        <PointsNote />
      </View>
    </ScrollView>
  );
}

function Challenges() {
  const q = useQuery({ queryKey: ['challenges'], queryFn: () => apiGet<{ items: Challenge[] }>('/challenges') });
  if (q.isLoading) return <Loading />;
  if (q.isError) return <ErrorState message={(q.error as Error).message} onRetry={() => void q.refetch()} />;
  return (
    <ScrollView
      contentContainerStyle={{ padding: 16 }}
      refreshControl={<RefreshControl refreshing={q.isRefetching} onRefresh={() => void q.refetch()} tintColor={theme.accent} />}
    >
      <Button label="Create a challenge" onPress={() => router.push('/challenge/new')} />
      {q.data!.items.length ? (
        q.data!.items.map((c) => (
          <ChallengeCard key={c.id} c={c} action={{ label: c.mine ? 'View' : 'Take it on', outline: c.mine, onPress: () => router.push(`/challenge/${c.id}`) }} />
        ))
      ) : (
        <Empty title="No open challenges" body="Say what will happen in a match and see who disagrees." />
      )}
      <PointsNote />
    </ScrollView>
  );
}
