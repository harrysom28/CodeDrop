import { Body, Button, Card, Chip, Mono } from '@/components/ui';
import { apiPost } from '@/lib/api';
import { usePoints } from '@/lib/matches';
import { points, STAKES } from '@/lib/matchText';
import { theme } from '@/theme';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { router } from 'expo-router';
import { Pressable, Text, View } from 'react-native';

/** Balance, today's free points and the way to your own plays. */
export function PointsBar() {
  const qc = useQueryClient();
  const q = usePoints();
  const claim = useMutation({
    mutationFn: () => apiPost<{ balance: number; dailyReady: boolean }>('/me/points/daily'),
    onSuccess: (data) => qc.setQueryData(['points'], data),
  });
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 16, paddingBottom: 8 }}>
      <Pressable accessibilityRole="button" onPress={() => router.push('/plays')} style={{ flex: 1, minHeight: theme.tap, justifyContent: 'center' }}>
        <Mono style={{ fontSize: 24 }}>{q.data ? points(q.data.balance) : '…'}</Mono>
        <Text style={{ color: theme.accent, fontFamily: theme.font.uiMed, fontSize: 13 }}>My plays</Text>
      </Pressable>
      {q.data?.dailyReady ? (
        <Button label={claim.isPending ? 'Adding' : "Get today's 100"} variant="outline" disabled={claim.isPending} onPress={() => claim.mutate()} />
      ) : null}
    </View>
  );
}

export function StakePicker({ value, onChange }: { value: number; onChange: (n: number) => void }) {
  return (
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
      {STAKES.map((n) => (
        <Chip key={n} label={String(n)} on={value === n} onPress={() => onChange(n)} />
      ))}
    </View>
  );
}

export function PointsNote() {
  return (
    <Body muted style={{ textAlign: 'center', fontSize: 12, marginVertical: theme.space[4] }}>
      18+ only. Points are for play. They have no cash value and can't be withdrawn.
    </Body>
  );
}

const Notice = ({ text, bad }: { text: string; bad?: boolean }) => (
  <Card style={{ marginTop: 10, backgroundColor: bad ? theme.warnSurface : theme.accentSurface, borderColor: bad ? theme.warnSurface : theme.accentBorder }}>
    <Body accessibilityLiveRegion="polite" style={{ color: bad ? theme.warn : theme.accent }}>{text}</Body>
  </Card>
);

/** What just happened: a confirmation, or why it didn't go through. */
export function Outcome({ done, error }: { done?: string | null; error?: Error | null }) {
  if (error) return <Notice bad text={error.message} />;
  return done ? <Notice text={done} /> : null;
}
