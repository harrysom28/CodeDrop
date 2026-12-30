import { Badge, badgeFromVerification } from '@/components/Badge';
import { CopyCode } from '@/components/CopyCode';
import { LegRow } from '@/components/SlipLegs';
import { Body, Button, Card, ErrorState, Loading, Mono, Screen, TextLink, Tick } from '@/components/ui';
import { apiGet, apiPost } from '@/lib/api';
import { PLAY_STATUS } from '@/lib/play';
import { useSession } from '@/lib/session';
import { startsIn, type SlipLeg } from '@/lib/slipText';
import { theme } from '@/theme';
import { BOOKIE_LABELS, type Bookie } from '@codedrop/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { router, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { KeyboardAvoidingView, Platform, Pressable, ScrollView, Text, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

interface Pick {
  tipsterId: string;
  tipsterHandle?: string | null;
  verification: string;
  result: string;
  profitUnits: number;
  totalOdds: number;
  firstKickoff: string;
  lockedAt: string;
  copyCount: number;
  locked: boolean;
  code: string | null;
  bookie: Bookie | null;
  note?: string | null;
  legs: Array<SlipLeg & { kickoff: string }>;
}

const RESULT_COLOR: Record<string, string> = { won: theme.accent, lost: theme.loss };

export default function SlipDetail() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const insets = useSafeAreaInsets();
  const q = useQuery({ queryKey: ['pick', id], queryFn: () => apiGet<Pick>(`/picks/${id}`) });

  if (q.isLoading) return <Loading />;
  if (q.isError) return <ErrorState message={(q.error as Error).message} onRetry={() => void q.refetch()} />;
  const p = q.data!;
  const kickoff = new Date(p.firstKickoff);
  const pending = p.result === 'pending';
  const canCopy = pending && !p.locked && kickoff.getTime() > Date.now();

  return (
    <Screen style={{ paddingHorizontal: 0 }}>
      <KeyboardAvoidingView
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        keyboardVerticalOffset={insets.top + 44}
        style={{ flex: 1 }}
      >
        <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ padding: theme.gutter }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
            <Text
              accessibilityRole="link"
              onPress={() => router.push(`/tipster/${p.tipsterId}`)}
              style={{ flexShrink: 1, color: theme.text, fontFamily: theme.font.uiSemi, fontSize: 16 }}
            >
              {p.tipsterHandle ?? 'Tipster'}
            </Text>
            <Badge kind={badgeFromVerification(p.verification)} />
          </View>

          <View style={{ flexDirection: 'row', alignItems: 'baseline', gap: 8, marginTop: 16 }}>
            <Mono style={{ fontSize: 40 }}>{p.totalOdds.toFixed(2)}</Mono>
            <Body>odds</Body>
            <View style={{ flex: 1 }} />
            {pending ? (
              <Body>{startsIn(kickoff)}</Body>
            ) : (
              <Mono style={{ fontSize: 18, color: RESULT_COLOR[p.result] ?? theme.textMuted }}>
                {p.result.toUpperCase()} {p.profitUnits > 0 ? '+' : ''}
                {p.profitUnits.toFixed(1)}u
              </Mono>
            )}
          </View>

          {p.locked ? (
            <Card style={{ marginTop: 16 }}>
              <Body>Only this tipster's subscribers can see the games and code before kickoff.</Body>
            </Card>
          ) : (
            <Card style={{ marginTop: 16, gap: 16 }}>
              {p.legs.map((l, i) => (
                <LegRow key={i} leg={{ ...l, odds: Number(l.odds) }} extra={when(new Date(l.kickoff))} />
              ))}
            </Card>
          )}
          {p.note ? <Body style={{ marginTop: 16 }}>{p.note}</Body> : null}
          <Body muted style={{ marginTop: 16, fontSize: 13 }}>
            Locked {when(new Date(p.lockedAt))}, before kickoff.{p.copyCount ? ` Copied ${p.copyCount === 1 ? 'once' : `${p.copyCount} times`}.` : ''}
          </Body>
          <View style={{ minHeight: theme.tap, justifyContent: 'center', alignSelf: 'flex-start' }}>
            <TextLink href={`/proof/${id}`}>See the proof</TextLink>
          </View>
        </ScrollView>

        {canCopy ? (
          <CopyBar id={id} pick={p} bottom={insets.bottom} />
        ) : pending && !p.locked ? (
          <Body style={{ padding: theme.gutter, paddingBottom: theme.gutter + insets.bottom }}>The games have started, so this can't be copied.</Body>
        ) : null}
      </KeyboardAvoidingView>
    </Screen>
  );
}

/** Copying never records a bet by itself: people copy codes they don't end up placing. */
function CopyBar({ id, pick, bottom }: { id: string; pick: Pick; bottom: number }) {
  const qc = useQueryClient();
  const user = useSession((s) => s.user);
  const { code, bookie } = pick;
  const [track, setTrack] = useState(!code);
  const [stake, setStake] = useState(String(user?.unitNaira ?? 1000));
  const [state, setState] = useState<'idle' | 'busy' | 'done'>('idle');
  const [error, setError] = useState<string | null>(null);

  async function record() {
    const stakeNaira = Number(stake);
    if (track && !(Number.isInteger(stakeNaira) && stakeNaira >= 1)) throw new Error('Enter your stake in whole naira.');
    await apiPost(`/picks/${id}/copy`, {
      bookie: bookie ?? user?.mainBookie ?? 'sportybet',
      ...(track ? { stakeNaira } : {}),
    });
    setState('done');
    if (track) {
      void qc.invalidateQueries({ queryKey: ['bets'] });
      void qc.invalidateQueries({ queryKey: PLAY_STATUS });
    }
  }

  return (
    <View
      style={{
        padding: theme.gutter,
        paddingBottom: Math.max(bottom, theme.gutter),
        gap: 12,
        borderTopWidth: 1,
        borderTopColor: theme.border,
        backgroundColor: theme.surface,
      }}
    >
      {state === 'done' ? null : (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: theme.tap }}>
          <Pressable
            accessibilityRole="checkbox"
            accessibilityState={{ checked: track, disabled: !code }}
            disabled={!code}
            onPress={() => setTrack((v) => !v)}
            style={{ flex: 1, flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: theme.tap }}
          >
            <Tick on={track} />
            <Text style={{ flex: 1, color: theme.text, fontFamily: theme.font.uiMed }}>{track ? 'Add to My bets, staking' : 'Add to My bets'}</Text>
          </Pressable>
          {track ? (
            <View style={{ flexDirection: 'row', alignItems: 'center', borderRadius: 10, borderWidth: 1, borderColor: theme.borderStrong, paddingHorizontal: 12 }}>
              <Mono style={{ color: theme.textMuted }}>₦</Mono>
              <TextInput
                value={stake}
                onChangeText={setStake}
                keyboardType="number-pad"
                accessibilityLabel="Stake in naira"
                style={{ minWidth: 80, minHeight: theme.tap, paddingLeft: 4, color: theme.text, fontFamily: theme.font.mono, fontSize: 16 }}
              />
            </View>
          ) : null}
        </View>
      )}
      {code && bookie ? (
        <CopyCode id={id} kind="pick" code={code} bookie={bookie} record={record} note={track ? 'Added to My bets.' : undefined} />
      ) : (
        <>
          <Body>This pick has no booking code, so add the games on your bookie yourself.</Body>
          <Button
            label={state === 'done' ? 'Added to My bets' : state === 'busy' ? 'Adding' : 'Add to My bets'}
            disabled={state !== 'idle'}
            onPress={() => {
              setState('busy');
              setError(null);
              record().catch((e: Error) => {
                setState('idle');
                setError(e.message);
              });
            }}
          />
          {error ? <Body accessibilityRole="alert" style={{ color: theme.loss }}>{error}</Body> : null}
        </>
      )}
      <Body muted style={{ fontSize: 13 }}>
        Odds can change. Check them{bookie ? ` on ${BOOKIE_LABELS[bookie]}` : ''} before you bet.
      </Body>
    </View>
  );
}

function when(d: Date) {
  return d.toLocaleString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
}
