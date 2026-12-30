import { Outcome, PointsNote, StakePicker } from '@/components/Points';
import { LegRow } from '@/components/SlipLegs';
import { Body, Button, Card, Empty, IconButton, Mono, Screen } from '@/components/ui';
import { track } from '@/lib/analytics';
import { apiPost } from '@/lib/api';
import { freshen, MAX_PAYOUT, slipChance, slipOdds, slipReturn, stakeProblem } from '@/lib/betSlip';
import { useCurrency, usePoints, useSlipPrices } from '@/lib/matches';
import { chanceInWords, kickoffText } from '@/lib/matchText';
import { useSlip } from '@/lib/slipStore';
import { theme } from '@/theme';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { router } from 'expo-router';
import { ScrollView, Text, TextInput, View } from 'react-native';
import Svg, { Path } from 'react-native-svg';

export default function SlipScreen() {
  const qc = useQueryClient();
  const { picks, stake, setPicks, setStake, clear } = useSlip();
  const matches = useSlipPrices(picks);
  const { currency, money } = useCurrency();
  const balance = usePoints();
  const legs = freshen(picks, matches.data?.items);
  const open = legs.filter((l) => !l.gone);
  const gone = legs.length - open.length;
  const odds = slipOdds(open);
  const returns = slipReturn(open, stake);
  const problem = stakeProblem(stake, balance.data?.balance, currency);

  const play = useMutation({
    mutationFn: () =>
      apiPost<{ toReturn: number }>('/me/wagers', {
        legs: open.map(({ fixtureId, market, selection }) => ({ fixtureId, market, selection })),
        stake,
        odds,
      }),
    onSuccess: () => {
      track('points_bet_placed', { games: open.length });
      clear();
      void qc.invalidateQueries({ queryKey: ['points'] });
      void qc.invalidateQueries({ queryKey: ['plays'] });
      void qc.invalidateQueries({ queryKey: ['wallet'] });
    },
    // The odds may have moved or a game may have started, so show the slip as it is now.
    onError: () => void matches.refetch(),
  });
  const change = (fn: () => void) => {
    fn();
    play.reset();
  };

  if (play.isSuccess) {
    return (
      <Screen>
        <Outcome done={`You're on. It returns ${money(play.data.toReturn)} if every game lands.`} />
        <View style={{ marginTop: 16, gap: 10 }}>
          <Button label="See my plays" onPress={() => router.replace('/plays')} />
          <Button label="Build another slip" variant="outline" onPress={() => router.back()} />
        </View>
      </Screen>
    );
  }
  if (!legs.length) return <Empty title="Your slip is empty" body="Tap the odds on any match in Play to add it here." />;

  return (
    <Screen style={{ paddingHorizontal: 0 }}>
      <ScrollView contentContainerStyle={{ padding: 16, paddingBottom: 40 }} keyboardShouldPersistTaps="handled" automaticallyAdjustKeyboardInsets>
        <View style={{ flexDirection: 'row', alignItems: 'center' }}>
          <View style={{ flex: 1 }}>
            <Mono style={{ fontSize: 34 }}>{open.length ? odds.toFixed(2) : '–'}</Mono>
            {open.length ? <Body>Lands {chanceInWords(slipChance(open))}</Body> : null}
          </View>
          <Button label="Clear" variant="ghost" onPress={() => change(clear)} />
        </View>

        <Card style={{ marginTop: 12, padding: 0 }}>
          {legs.map((l, i) => (
            <View
              key={l.fixtureId}
              style={{ flexDirection: 'row', alignItems: 'center', paddingLeft: 16, paddingRight: 4, paddingVertical: 12, borderTopWidth: i ? 1 : 0, borderTopColor: theme.border }}
            >
              <View style={{ flex: 1 }}>
                <LegRow leg={l} extra={l.gone ? undefined : `${kickoffText(l.kickoff)} · ${Math.round(l.chance * 100)}% chance`} />
                {l.gone || l.was ? (
                  <Body style={{ fontSize: 13, color: theme.warn, marginTop: 4 }}>
                    {l.gone ? 'No longer available' : `Odds were ${l.was!.toFixed(2)}`}
                  </Body>
                ) : null}
              </View>
              <IconButton
                label={`Remove ${l.homeTeam} vs ${l.awayTeam}`}
                onPress={() => change(() => setPicks(picks.filter((p) => p.fixtureId !== l.fixtureId)))}
              >
                <Svg width={16} height={16} viewBox="0 0 16 16" fill="none">
                  <Path d="M4 4l8 8M12 4l-8 8" stroke={theme.textMuted} strokeWidth={1.8} strokeLinecap="round" />
                </Svg>
              </IconButton>
            </View>
          ))}
        </Card>

        {gone ? (
          <View style={{ marginTop: 16 }}>
            <Button
              label={`Remove ${gone} ${gone === 1 ? 'game' : 'games'} you can't play`}
              onPress={() => change(() => setPicks(picks.filter((p) => open.some((o) => o.fixtureId === p.fixtureId))))}
            />
          </View>
        ) : (
          <View style={{ marginTop: 16, gap: 12 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
              <Text style={{ flex: 1, color: theme.text, fontFamily: theme.font.uiSemi, fontSize: 15 }}>{currency === 'naira' ? 'Stake (₦)' : 'Stake'}</Text>
              <TextInput
                accessibilityLabel={`Stake in ${currency}`}
                value={stake ? String(stake) : ''}
                onChangeText={(t) => change(() => setStake(Number(t.replace(/\D/g, '').slice(0, 5))))}
                keyboardType="number-pad"
                placeholder="0"
                placeholderTextColor={theme.textMuted}
                style={{
                  width: 120,
                  minHeight: 48,
                  paddingHorizontal: 14,
                  textAlign: 'right',
                  borderRadius: theme.radius.card,
                  borderWidth: 1,
                  borderColor: problem ? theme.warn : theme.borderStrong,
                  backgroundColor: theme.surface,
                  color: theme.text,
                  fontFamily: theme.font.mono,
                  fontSize: 18,
                }}
              />
            </View>
            <StakePicker value={stake} onChange={(n) => change(() => setStake(n))} />
            {problem ? <Body accessibilityLiveRegion="polite" style={{ color: theme.warn }}>{problem}</Body> : null}
            {currency === 'naira' && balance.data && stake > balance.data.balance ? <Button label="Add money" variant="outline" onPress={() => router.push('/wallet')} /> : null}
            {returns === MAX_PAYOUT ? <Body muted style={{ fontSize: 13 }}>{money(MAX_PAYOUT)} is the most a slip can return.</Body> : null}
            <Button
              label={play.isPending ? 'Placing' : `Play ${money(stake)}, returns ${money(returns)}`}
              disabled={play.isPending || Boolean(problem)}
              onPress={() => play.mutate()}
            />
          </View>
        )}
        <Outcome error={play.error} />
        <PointsNote />
      </ScrollView>
    </Screen>
  );
}
