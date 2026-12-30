import { theme } from '@/theme';
import { BOOKIES, BOOKIE_LABELS, type Bookie } from '@codedrop/shared';
import { Pressable, Text, View } from 'react-native';

/** Tap every bookie you use. The first one tapped is the main one, and at least one stays on. */
export function BookieGrid({ value, onChange }: { value: Bookie[]; onChange: (next: Bookie[]) => void }) {
  function toggle(b: Bookie) {
    if (!value.includes(b)) onChange([...value, b]);
    else if (value.length > 1) onChange(value.filter((x) => x !== b));
  }
  return (
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
      {BOOKIES.map((b) => {
        const on = value.includes(b);
        return (
          <Pressable
            key={b}
            accessibilityRole="checkbox"
            accessibilityState={{ checked: on }}
            onPress={() => toggle(b)}
            style={{
              width: '48%',
              minHeight: 56,
              borderRadius: 12,
              borderWidth: 1,
              borderColor: on ? theme.accentBorder : theme.border,
              backgroundColor: on ? theme.accentSurface : theme.surface,
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            <Text style={{ color: on ? theme.accent : theme.text, fontFamily: theme.font.uiSemi }}>{BOOKIE_LABELS[b]}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}
