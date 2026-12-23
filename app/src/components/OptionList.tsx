import { Body, Card, Mono } from '@/components/ui';
import type { MatchOption } from '@/lib/matches';
import { theme } from '@/theme';
import { Pressable, Text, View } from 'react-native';

export const optionKey = (o: { market: string; selection: string }) => `${o.market}|${o.selection}`;

/** Every result you can back in a match, one of them chosen. */
export function OptionList({ options, pick, value, showOdds = true, onChange }: {
  options: MatchOption[];
  pick: MatchOption | null;
  value?: string;
  showOdds?: boolean;
  onChange: (key: string) => void;
}) {
  return (
    <Card style={{ marginTop: 8, padding: 0 }}>
      <View style={{ flexDirection: 'row', gap: 12, paddingHorizontal: 16, paddingTop: 10 }}>
        <View style={{ flex: 1 }} />
        <Body muted style={{ width: 56, textAlign: 'right', fontSize: 12 }}>Chance</Body>
        {showOdds ? <Body muted style={{ width: 56, textAlign: 'right', fontSize: 12 }}>Odds</Body> : null}
      </View>
      {options.map((o, i) => {
        const key = optionKey(o);
        const on = key === value;
        return (
          <Pressable
            key={key}
            accessibilityRole="radio"
            accessibilityState={{ selected: on }}
            onPress={() => onChange(key)}
            style={{
              minHeight: 48,
              flexDirection: 'row',
              alignItems: 'center',
              gap: 12,
              paddingHorizontal: 16,
              borderTopWidth: i ? 1 : 0,
              borderTopColor: theme.border,
              backgroundColor: on ? theme.accentSurface : 'transparent',
            }}
          >
            <View style={{ flex: 1 }}>
              <Text style={{ color: on ? theme.accent : theme.text, fontFamily: theme.font.uiMed, fontSize: 15 }}>{o.label}</Text>
              {pick && optionKey(pick) === key ? <Body muted style={{ fontSize: 12 }}>Our pick</Body> : null}
            </View>
            <Mono style={{ width: 56, textAlign: 'right', color: theme.textSecondary }}>{Math.round(o.chance * 100)}%</Mono>
            {showOdds ? <Mono style={{ width: 56, textAlign: 'right' }}>{o.odds.toFixed(2)}</Mono> : null}
          </Pressable>
        );
      })}
    </Card>
  );
}
