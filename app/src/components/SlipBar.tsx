import { Mono } from '@/components/ui';
import { freshen, MAX_PICKS, slipOdds } from '@/lib/betSlip';
import { useSlipPrices } from '@/lib/matches';
import { useSlip } from '@/lib/slipStore';
import { theme } from '@/theme';
import { router } from 'expo-router';
import { Pressable, Text, View } from 'react-native';

/** Your slip so far, pinned under the list. Hidden while the slip is empty. */
export function SlipBar({ inset = 0 }: { inset?: number }) {
  const picks = useSlip((s) => s.picks);
  const full = useSlip((s) => s.full);
  const matches = useSlipPrices(picks);
  if (!picks.length) return null;
  const open = freshen(picks, matches.data?.items).filter((p) => !p.gone);
  const count = `${picks.length} ${picks.length === 1 ? 'game' : 'games'}`;
  const odds = open.length ? slipOdds(open).toFixed(2) : '–';
  return (
    <View style={{ backgroundColor: theme.surface, borderTopWidth: 1, borderTopColor: theme.border, padding: 10, paddingBottom: 10 + inset }}>
      {full ? (
        <Text accessibilityLiveRegion="polite" style={{ color: theme.warn, fontFamily: theme.font.uiMed, fontSize: 13, marginBottom: 8, paddingHorizontal: 6 }}>
          A slip holds {MAX_PICKS} games at most. Remove one to add another.
        </Text>
      ) : null}
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`Your slip, ${count}, odds ${odds}`}
        onPress={() => router.push('/slip')}
        style={{
          minHeight: 48,
          flexDirection: 'row',
          alignItems: 'center',
          gap: 12,
          paddingHorizontal: 16,
          borderRadius: theme.radius.card,
          backgroundColor: theme.accent,
        }}
      >
        <Text style={{ flex: 1, color: theme.accentOn, fontFamily: theme.font.uiSemi, fontSize: 15 }}>Your slip · {count}</Text>
        <Mono style={{ color: theme.accentOn, fontFamily: theme.font.monoSemi, fontSize: 18 }}>{odds}</Mono>
      </Pressable>
    </View>
  );
}
