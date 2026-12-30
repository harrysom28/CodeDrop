import { theme } from '@/theme';
import { router } from 'expo-router';
import { Pressable, Text } from 'react-native';
import Svg, { Path } from 'react-native-svg';

export type BadgeKind = 'stake' | 'receipt' | 'pick' | 'unverified';

const COPY: Record<BadgeKind, { label: string; bg: string; color: string; dashed?: boolean }> = {
  stake: { label: 'Stake verified', bg: theme.accent, color: theme.accentOn },
  receipt: { label: 'Receipt verified', bg: theme.accentSurface, color: theme.accent },
  pick: { label: 'Verified', bg: theme.infoSurface, color: theme.info },
  unverified: {
    label: 'Unverified',
    bg: 'transparent',
    color: theme.textMuted,
    dashed: true,
  },
};

export function Badge({ kind }: { kind: BadgeKind }) {
  const c = COPY[kind];
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${c.label}. Opens explainer.`}
      hitSlop={10}
      onPress={() => router.push('/badge')}
      style={{
        alignSelf: 'flex-start',
        flexDirection: 'row',
        alignItems: 'center',
        gap: 4,
        backgroundColor: c.bg,
        borderRadius: theme.radius.pill,
        paddingHorizontal: 8,
        paddingVertical: 3,
        borderWidth: c.dashed ? 1 : 0,
        borderStyle: c.dashed ? 'dashed' : 'solid',
        borderColor: c.dashed ? theme.unverifiedBorder : 'transparent',
      }}
    >
      {c.dashed ? null : (
        <Svg width={12} height={12} viewBox="0 0 16 16" fill="none">
          <Path d="M3 8.5l3.2 3.2L13 4.5" stroke={c.color} strokeWidth={2.4} strokeLinecap="round" strokeLinejoin="round" />
        </Svg>
      )}
      <Text style={{ fontFamily: theme.font.uiSemi, fontSize: 12, color: c.color }}>{c.label}</Text>
    </Pressable>
  );
}

export function badgeFromVerification(v?: string): BadgeKind {
  if (v === 'stake') return 'stake';
  if (v === 'receipt') return 'receipt';
  if (v === 'unverified') return 'unverified';
  return 'pick';
}
