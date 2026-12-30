import { Body, Mono } from '@/components/ui';
import { apiGet } from '@/lib/api';
import { theme } from '@/theme';
import { useQuery } from '@tanstack/react-query';
import { router } from 'expo-router';
import { Pressable, ScrollView } from 'react-native';

type Winner = {
  kind: 'pick' | 'spotted';
  _id: string;
  totalOdds: number;
  legs: number;
  channel?: string;
  profitUnits?: number;
};

/** Horizontal strip of real recent wins. Renders nothing until something has actually won. */
export function WinnersStrip() {
  const q = useQuery({
    queryKey: ['feed', 'winners'],
    queryFn: () => apiGet<{ windowHours: number; items: Winner[] }>('/feed/winners'),
    staleTime: 5 * 60_000,
  });
  const items = q.data?.items ?? [];
  if (!items.length) return null;
  const title = (q.data?.windowHours ?? 36) > 48 ? 'Won this week' : 'Just won';

  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      style={{ marginHorizontal: -theme.gutter, marginTop: -4, marginBottom: 12, flexGrow: 0 }}
      contentContainerStyle={{ gap: 8, paddingHorizontal: theme.gutter, alignItems: 'center' }}
    >
      <Body muted style={{ fontSize: 13, marginRight: 4 }}>{title}</Body>
      {items.map((w) => (
        <Pressable
          key={w._id}
          accessibilityRole={w.kind === 'pick' ? 'button' : undefined}
          accessibilityLabel={`Won at ${w.totalOdds.toFixed(2)} odds. ${w.kind === 'pick' ? 'Verified pick' : `Unverified, from ${w.channel ?? 'a channel'}`}, ${w.legs} game${w.legs === 1 ? '' : 's'}.`}
          disabled={w.kind !== 'pick'}
          onPress={() => router.push(`/pick/${w._id}`)}
          style={{
            minHeight: theme.tap,
            flexDirection: 'row',
            alignItems: 'center',
            gap: 8,
            paddingHorizontal: 12,
            borderRadius: theme.radius.card,
            backgroundColor: theme.accentSurface,
          }}
        >
          <Mono style={{ color: theme.accent, fontSize: 15 }}>{w.totalOdds.toFixed(2)}</Mono>
          <Body style={{ fontSize: 13 }}>
            {w.kind === 'pick' ? 'Verified' : (w.channel ?? 'Unverified')} · {w.legs} game{w.legs === 1 ? '' : 's'}
          </Body>
        </Pressable>
      ))}
    </ScrollView>
  );
}
