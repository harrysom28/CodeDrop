import { ChallengeCard } from '@/components/ChallengeCard';
import { OptionList, optionKey } from '@/components/OptionList';
import { Outcome, PointsNote, StakePicker } from '@/components/Points';
import { Teams } from '@/components/SlipLegs';
import { Body, Button, Card, ErrorState, Loading, Mono, Screen } from '@/components/ui';
import { track } from '@/lib/analytics';
import { apiGet, apiPost } from '@/lib/api';
import { type Challenge, type FormGame, type Match } from '@/lib/matches';
import { kickoffText, points } from '@/lib/matchText';
import { useOpenMatchRoom } from '@/lib/openRoom';
import { theme } from '@/theme';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { router, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { ScrollView, Text, View } from 'react-native';

type Detail = Match & {
  form: { home?: FormGame[]; away?: FormGame[] };
  facts: string[];
  tipsters: { slips: number; top: Array<{ label: string; count: number }> };
  challenges: Challenge[];
};

const RESULT = {
  W: { text: theme.accent, bg: theme.accentSurface },
  D: { text: theme.textSecondary, bg: theme.border },
  L: { text: theme.loss, bg: theme.surfaceSunken },
};

function FormLine({ team, games }: { team: string; games: FormGame[] }) {
  return (
    <View style={{ marginTop: 12 }}>
      <Text style={{ color: theme.text, fontFamily: theme.font.uiSemi, fontSize: 14 }}>{team}</Text>
      {games.length ? (
        <View style={{ flexDirection: 'row', gap: 6, marginTop: 6 }}>
          {games.map((g, i) => (
            <View
              key={i}
              accessible
              accessibilityLabel={`${{ W: 'Won', D: 'Drew', L: 'Lost' }[g.result]} ${g.scored} ${g.conceded} ${g.venue} to ${g.opponent}`}
              style={{ flex: 1, alignItems: 'center', borderRadius: 8, paddingVertical: 6, backgroundColor: RESULT[g.result].bg }}
            >
              <Text style={{ color: RESULT[g.result].text, fontFamily: theme.font.uiSemi }}>{g.result}</Text>
              <Mono style={{ fontSize: 12, color: theme.textSecondary }}>
                {g.scored}-{g.conceded}
              </Mono>
            </View>
          ))}
        </View>
      ) : (
        <Body muted style={{ fontSize: 13 }}>No league games on record yet.</Body>
      )}
    </View>
  );
}

const Heading = ({ children }: { children: string }) => (
  <Text style={{ color: theme.text, fontFamily: theme.font.uiSemi, fontSize: 16, marginTop: 24 }}>{children}</Text>
);

export default function MatchScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const qc = useQueryClient();
  const [chosen, setChosen] = useState<string | null>(null);
  const [stake, setStake] = useState(100);
  const q = useQuery({ queryKey: ['match', id], queryFn: () => apiGet<Detail>(`/matches/${id}`) });
  const m = q.data;
  const chat = useOpenMatchRoom();
  const option = m?.options.find((o) => optionKey(o) === (chosen ?? (m.pick ? optionKey(m.pick) : '')));

  const refresh = () => {
    for (const key of ['points', 'plays', 'challenges', 'match']) void qc.invalidateQueries({ queryKey: [key] });
  };
  const bet = useMutation({
    mutationFn: () =>
      apiPost('/me/wagers', { legs: [{ fixtureId: id, market: option!.market, selection: option!.selection }], stake, odds: option!.odds }),
    onSuccess: () => track('points_bet_placed', { games: 1 }),
    onSettled: refresh,
  });
  const change = (fn: () => void) => {
    fn();
    bet.reset();
  };

  if (q.isLoading) return <Loading />;
  if (!m) return <ErrorState message={(q.error as Error)?.message ?? 'Match not found'} onRetry={() => void q.refetch()} />;
  const open = m.status === 'scheduled' && Date.parse(m.kickoff) > Date.now();

  return (
    <Screen style={{ paddingHorizontal: 0 }}>
      <ScrollView contentContainerStyle={{ padding: 16, paddingBottom: 40 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 14 }}>
          <Teams home={m.homeTeam} away={m.awayTeam} size={34} />
          <View style={{ flex: 1 }}>
            <Text style={{ color: theme.text, fontFamily: theme.font.title, fontSize: 20 }}>{m.homeTeam}</Text>
            <Text style={{ color: theme.text, fontFamily: theme.font.title, fontSize: 20 }}>{m.awayTeam}</Text>
          </View>
          {m.status === 'finished' ? (
            <View>
              <Mono style={{ fontSize: 22 }}>{m.homeGoals}</Mono>
              <Mono style={{ fontSize: 22 }}>{m.awayGoals}</Mono>
            </View>
          ) : null}
        </View>
        <Body muted style={{ marginTop: 6 }}>
          {m.league} · {m.status === 'void' ? 'Called off' : m.status === 'finished' ? 'Full time' : open ? kickoffText(m.kickoff) : 'Started'}
        </Body>

        {m.status !== 'void' && Date.parse(m.kickoff) + 4 * 3600_000 > Date.now() ? (
          <View style={{ marginTop: 14 }}>
            <Button label={chat.isPending ? 'Opening' : 'Chat about this match'} variant="outline" disabled={chat.isPending} onPress={() => chat.mutate(id)} />
            {chat.isError ? <Body style={{ color: theme.loss, marginTop: 6 }}>{(chat.error as Error).message}</Body> : null}
          </View>
        ) : null}

        {open && m.options.length ? (
          <>
            <Heading>What do you think?</Heading>
            <OptionList options={m.options} pick={m.pick} value={option && optionKey(option)} onChange={(k) => change(() => setChosen(k))} />
            {option ? (
              <View style={{ marginTop: 12, gap: 10 }}>
                <StakePicker value={stake} onChange={(n) => change(() => setStake(n))} />
                <Button
                  label={bet.isPending ? 'Placing' : bet.isSuccess ? 'Placed' : `Play ${stake}, returns ${points(Math.floor(stake * option.odds))}`}
                  disabled={bet.isPending || bet.isSuccess}
                  onPress={() => bet.mutate()}
                />
                <Button
                  label="Challenge someone"
                  variant="outline"
                  onPress={() => router.push({ pathname: '/challenge/new', params: { fixtureId: id, pick: optionKey(option) } })}
                />
              </View>
            ) : null}
            <Outcome done={bet.isSuccess ? "You're on. It settles after the game." : null} error={bet.error} />
          </>
        ) : open ? (
          <Card style={{ marginTop: 16 }}>
            <Body>Not enough games or odds yet to price this one.</Body>
          </Card>
        ) : null}

        {m.challenges.length ? <Heading>Open challenges</Heading> : null}
        {m.challenges.map((c) => (
          <ChallengeCard key={c.id} c={c} action={{ label: c.mine ? 'View' : 'Take it on', outline: true, onPress: () => router.push(`/challenge/${c.id}`) }} />
        ))}

        <Heading>Last five league games</Heading>
        <FormLine team={m.homeTeam} games={m.form.home ?? []} />
        <FormLine team={m.awayTeam} games={m.form.away ?? []} />
        {m.facts.length ? (
          <View style={{ marginTop: 12, gap: 4 }}>
            {m.facts.map((f) => (
              <Body key={f}>{f}</Body>
            ))}
          </View>
        ) : null}

        {m.tipsters.slips ? (
          <>
            <Heading>What tipsters picked</Heading>
            <Body muted style={{ fontSize: 13 }}>From {m.tipsters.slips} public {m.tipsters.slips === 1 ? 'slip' : 'slips'}. Popular doesn't mean likely.</Body>
            {m.tipsters.top.map((t) => (
              <View key={t.label} style={{ flexDirection: 'row', marginTop: 8 }}>
                <Body style={{ flex: 1 }}>{t.label}</Body>
                <Mono>{t.count}</Mono>
              </View>
            ))}
          </>
        ) : null}
        <PointsNote />
      </ScrollView>
    </Screen>
  );
}
