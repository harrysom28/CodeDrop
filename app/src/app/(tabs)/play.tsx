import { ChallengeCard } from '@/components/ChallengeCard';
import { Outcome, PointsBar, PointsNote, StakePicker } from '@/components/Points';
import { LegRow, Teams } from '@/components/SlipLegs';
import { Body, Button, Card, Chip, Empty, ErrorState, Loading, Mono, TextTabs } from '@/components/ui';
import { track } from '@/lib/analytics';
import { apiGet, apiPost } from '@/lib/api';
import { type BuiltSlip, type Challenge, type Match } from '@/lib/matches';
import { chanceInWords, kickoffDay, kickoffText, kickoffTime, points } from '@/lib/matchText';
import { theme } from '@/theme';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { router } from 'expo-router';
import { useState } from 'react';
import { Pressable, RefreshControl, ScrollView, Share, Text, View } from 'react-native';

const TABS = [
  { id: 'slips', label: 'Slips' },
  { id: 'matches', label: 'Matches' },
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
  const [tab, setTab] = useState<Tab>('slips');
  return (
    <View style={{ flex: 1, backgroundColor: theme.bg }}>
      <PointsBar />
      <TextTabs tabs={[...TABS]} value={tab} onChange={setTab} />
      {tab === 'slips' ? <Slips /> : tab === 'matches' ? <Matches /> : <Challenges />}
    </View>
  );
}

function Slips() {
  const qc = useQueryClient();
  const [kind, setKind] = useState('games=5');
  const [stake, setStake] = useState(100);
  const q = useQuery({ queryKey: ['slip', kind], queryFn: () => apiGet<{ slip: BuiltSlip | null }>(`/matches/slip?${kind}`) });
  const slip = q.data?.slip;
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
                  label={play.isPending ? 'Placing' : play.isSuccess ? 'Placed' : `Play ${stake}, returns ${points(Math.floor(stake * slip.odds))}`}
                  disabled={play.isPending || play.isSuccess}
                  onPress={() => play.mutate(slip)}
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

function Matches() {
  const [league, setLeague] = useState<string | null>(null);
  const q = useQuery({
    queryKey: ['matches'],
    queryFn: () => apiGet<{ items: Match[]; record: { settled: number; won: number; expectedRate: number | null } }>('/matches'),
  });
  if (q.isLoading) return <Loading />;
  if (q.isError) return <ErrorState message={(q.error as Error).message} onRetry={() => void q.refetch()} />;
  const all = q.data?.items ?? [];
  if (!all.length) return <Empty title="No matches yet" body="Upcoming games appear here as soon as they are loaded." />;
  const leagues = [...new Set(all.map((m) => m.league))];
  const items = all.filter((m) => !league || m.league === league);
  const record = q.data!.record;

  return (
    <ScrollView
      contentContainerStyle={{ paddingVertical: 16 }}
      refreshControl={<RefreshControl refreshing={q.isRefetching} onRefresh={() => void q.refetch()} tintColor={theme.accent} />}
    >
      {leagues.length > 1 ? (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6, paddingHorizontal: 16, marginBottom: 8 }}>
          <Chip label="All" on={!league} onPress={() => setLeague(null)} />
          {leagues.map((l) => (
            <Chip key={l} label={l} on={league === l} onPress={() => setLeague(l)} />
          ))}
        </ScrollView>
      ) : null}
      <View style={{ paddingHorizontal: 16 }}>
        <Body muted style={{ fontSize: 13 }}>
          {record.settled
            ? `Our picks so far: ${record.won} of ${record.settled} right. We expected ${Math.round(record.expectedRate! * record.settled)}.`
            : 'Our picks have no results yet. Every one is counted here, right or wrong.'}
        </Body>
        {items.map((m, i) => (
          <View key={m.id}>
            {i === 0 || kickoffDay(items[i - 1]!.kickoff) !== kickoffDay(m.kickoff) ? (
              <Text style={{ color: theme.text, fontFamily: theme.font.uiSemi, fontSize: 15, marginTop: 18 }}>{kickoffDay(m.kickoff)}</Text>
            ) : null}
            <Pressable accessibilityRole="button" onPress={() => router.push(`/match/${m.id}`)}>
              <Card style={{ marginTop: 8, flexDirection: 'row', alignItems: 'center', gap: 12 }}>
                <Teams home={m.homeTeam} away={m.awayTeam} size={24} />
                <View style={{ flex: 1 }}>
                  <Text style={{ color: theme.text, fontFamily: theme.font.uiSemi, fontSize: 15 }}>
                    {m.homeTeam} vs {m.awayTeam}
                  </Text>
                  <Body muted style={{ fontSize: 13 }}>
                    {kickoffTime(m.kickoff)} · {m.league}
                  </Body>
                  {m.pick ? <Body style={{ fontSize: 13 }}>{m.pick.label}</Body> : null}
                </View>
                {m.pick ? <Mono style={{ fontSize: 18 }}>{Math.round(m.pick.chance * 100)}%</Mono> : null}
              </Card>
            </Pressable>
          </View>
        ))}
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
