import { MarketBoard, optionKey } from '@/components/MarketBoard';
import { Outcome, PointsNote, StakePicker } from '@/components/Points';
import { Teams } from '@/components/SlipLegs';
import { Body, Button, Card, Empty, ErrorState, Loading, Mono, Screen } from '@/components/ui';
import { track } from '@/lib/analytics';
import { apiGet, apiPost } from '@/lib/api';
import { type Match, useCurrency, usePoints } from '@/lib/matches';
import { kickoffText, opponentStake } from '@/lib/matchText';
import { theme } from '@/theme';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { router, Stack, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { Pressable, ScrollView, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

const Heading = ({ children }: { children: string }) => (
  <Text accessibilityRole="header" style={{ color: theme.text, fontFamily: theme.font.uiSemi, fontSize: 16, marginTop: 20 }}>{children}</Text>
);

/**
 * Match, result, stake. `messageId` and `to` aim it at whoever wrote that chat message;
 * `roomId` posts it in that chat once it is made.
 */
export default function NewChallenge() {
  const params = useLocalSearchParams<{ fixtureId?: string; pick?: string; messageId?: string; to?: string; roomId?: string }>();
  const qc = useQueryClient();
  const insets = useSafeAreaInsets();
  const [matchId, setMatchId] = useState(params.fixtureId ?? null);
  const [chosen, setChosen] = useState<string | null>(params.pick ?? null);
  const [stake, setStake] = useState(100);
  const balance = usePoints();
  const q = useQuery({ queryKey: ['matches'], queryFn: () => apiGet<{ items: Match[] }>('/matches') });
  const matches = (q.data?.items ?? []).filter((m) => m.options.length && Date.parse(m.kickoff) > Date.now());
  const listed = matches.find((x) => x.id === matchId);
  // The list carries only the main bets, so the chosen game is loaded with all of them.
  const full = useQuery({ queryKey: ['match', matchId], queryFn: () => apiGet<Match>(`/matches/${matchId}`), enabled: Boolean(matchId) });
  const m = listed && { ...listed, options: full.data?.options ?? listed.options };
  const { currency, money } = useCurrency();
  const option = m?.options.find((o) => optionKey(o) === chosen);
  const theirs = option ? opponentStake(stake, option.chance) : 0;

  const make = useMutation({
    mutationFn: () =>
      apiPost<{ id: string }>('/challenges', {
        fixtureId: m!.id,
        market: option!.market,
        selection: option!.selection,
        stake,
        toMessageId: params.messageId,
      }),
    onSuccess: async ({ id }) => {
      track('challenge_created');
      if (params.roomId && !params.messageId) {
        try {
          await apiPost(`/rooms/${params.roomId}/messages`, { challengeId: id });
          void qc.invalidateQueries({ queryKey: ['room-messages', params.roomId] });
          router.back();
          return;
        } catch {
          // It exists either way. Its own page offers posting it again.
        }
      }
      router.replace(`/challenge/${id}`);
    },
    onSettled: () => {
      for (const key of ['points', 'wallet', 'plays', 'challenges', 'match', 'matches']) void qc.invalidateQueries({ queryKey: [key] });
    },
  });
  const change = (fn: () => void) => {
    fn();
    make.reset();
  };

  if (q.isLoading) return <Loading />;
  if (!q.data) return <ErrorState message={(q.error as Error).message} onRetry={() => void q.refetch()} />;
  if (!matches.length) return <Empty title="No matches to challenge on" body="Upcoming games appear here as soon as they are loaded." />;
  const short = balance.data ? balance.data.balance < stake : false;

  return (
    <Screen style={{ paddingHorizontal: 0 }}>
      <Stack.Screen options={{ title: params.to ? `Challenge ${params.to}` : 'New challenge' }} />
      <ScrollView contentContainerStyle={{ padding: 16, paddingBottom: 40 }}>
        {!m ? (
          <>
            <Heading>Choose a match</Heading>
            <Card style={{ marginTop: 8, padding: 0 }}>
              {matches.map((x, i) => (
                <Pressable
                  key={x.id}
                  accessibilityRole="button"
                  onPress={() => change(() => setMatchId(x.id))}
                  style={{ flexDirection: 'row', alignItems: 'center', gap: 12, padding: 14, borderTopWidth: i ? 1 : 0, borderTopColor: theme.border }}
                >
                  <Teams home={x.homeTeam} away={x.awayTeam} size={22} />
                  <View style={{ flex: 1 }}>
                    <Text style={{ color: theme.text, fontFamily: theme.font.uiSemi, fontSize: 15 }}>{x.homeTeam} vs {x.awayTeam}</Text>
                    <Body muted style={{ fontSize: 13 }}>{x.league} · {kickoffText(x.kickoff)}</Body>
                  </View>
                </Pressable>
              ))}
            </Card>
          </>
        ) : (
          <>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
              <Teams home={m.homeTeam} away={m.awayTeam} size={24} />
              <View style={{ flex: 1 }}>
                <Text style={{ color: theme.text, fontFamily: theme.font.uiSemi, fontSize: 16 }}>{m.homeTeam} vs {m.awayTeam}</Text>
                <Body muted style={{ fontSize: 13 }}>{kickoffText(m.kickoff)}</Body>
              </View>
              <Button
                label="Change"
                variant="outline"
                accessibilityLabel="Change match"
                onPress={() =>
                  change(() => {
                    setMatchId(null);
                    setChosen(null);
                  })
                }
              />
            </View>
            <Heading>What will happen?</Heading>
            <MarketBoard key={full.data ? 'all' : 'main'} options={m.options} match={m} value={chosen ?? undefined} show="chance" onSelect={(o) => change(() => setChosen(optionKey(o)))} />
            <Heading>Your stake</Heading>
            <View style={{ marginTop: 8 }}>
              <StakePicker value={stake} onChange={(n) => change(() => setStake(n))} />
            </View>
            {option ? (
              <Card style={{ marginTop: 16, gap: 6 }}>
                <Text style={{ color: theme.text, fontFamily: theme.font.uiSemi, fontSize: 16 }}>You say: {option.label}</Text>
                <Body>
                  You put in <Mono>{money(stake)}</Mono>. {params.to ?? 'Whoever takes it'} puts in <Mono>{money(theirs)}</Mono> to say it won't happen.
                </Body>
                <Body>
                  Winner takes <Mono>{money(stake + theirs)}</Mono>.
                </Body>
              </Card>
            ) : null}
            <Body muted style={{ fontSize: 13, marginTop: 10 }}>
              {params.to ? `Only ${params.to} can take it. ` : 'Anyone can take it. '}If nobody does before kickoff, your stake comes back.
            </Body>
          </>
        )}
        <PointsNote />
      </ScrollView>
      {/* Pinned, so choosing a result never pushes it out of sight. */}
      {m ? (
        <View style={{ borderTopWidth: 1, borderTopColor: theme.border, paddingHorizontal: 16, paddingTop: 10, paddingBottom: Math.max(12, insets.bottom), gap: 10 }}>
          <Outcome error={make.error} />
          <Button
            label={make.isPending ? 'Creating' : !option ? 'Choose what will happen' : short ? currency === 'naira' ? 'Not enough in your wallet' : 'Not enough points' : params.to ? `Challenge ${params.to}` : params.roomId ? 'Create and post in chat' : 'Create challenge'}
            disabled={!option || short || make.isPending || make.isSuccess}
            onPress={() => make.mutate()}
          />
        </View>
      ) : null}
    </Screen>
  );
}
