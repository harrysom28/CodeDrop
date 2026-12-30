import { Body, Card, Mono, TextTabs } from '@/components/ui';
import { boardOf, shortLabel, type BoardTab } from '@/lib/markets';
import type { MatchOption } from '@/lib/matches';
import { theme } from '@/theme';
import { useMemo, useState } from 'react';
import { Pressable, Text, View } from 'react-native';

export const optionKey = (o: { market: string; selection: string }) => `${o.market}|${o.selection}`;

/** Every bet on a game, in tabs, with one chosen at most. Shows odds, or how likely each is. */
export function MarketBoard({ options, match, value, show = 'odds', onSelect }: {
  options: MatchOption[];
  match: { homeTeam: string; awayTeam: string };
  value?: string;
  show?: 'odds' | 'chance';
  onSelect: (o: MatchOption) => void;
}) {
  const board = useMemo(() => boardOf(options), [options]);
  // Opens where the chosen bet is, so it is never picked out of sight.
  const [tab, setTab] = useState<BoardTab>(() => board.find((t) => t.sections.some((s) => s.options.some((o) => optionKey(o) === value)))?.tab ?? 'Main');
  const shown = board.find((t) => t.tab === tab) ?? board[0];
  if (!shown) return null;
  return (
    <View>
      {board.length > 1 ? (
        <View style={{ marginHorizontal: -16 }}>
          <TextTabs tabs={board.map((t) => ({ id: t.tab, label: t.tab }))} value={shown.tab} onChange={setTab} />
        </View>
      ) : null}
      {shown.sections.map((s) => (
        <Card key={s.market} style={{ marginTop: 10, padding: 12 }}>
          <Text accessibilityRole="header" style={{ color: theme.text, fontFamily: theme.font.uiSemi, fontSize: 14 }}>{s.title}</Text>
          {s.hint ? <Body muted style={{ fontSize: 12 }}>{s.hint}</Body> : null}
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', marginHorizontal: -3, marginTop: 7 }}>
            {s.options.map((o) => {
              const on = optionKey(o) === value;
              const chance = `${Math.round(o.chance * 100)}%`;
              return (
                <View key={o.selection} style={{ width: s.columns === 3 ? '33.33%' : '50%', padding: 3 }}>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityState={{ selected: on }}
                    accessibilityLabel={show === 'odds' ? `${o.label}, odds ${o.odds.toFixed(2)}` : `${o.label}, ${chance} chance`}
                    onPress={() => onSelect(o)}
                    style={{
                      minHeight: 52,
                      alignItems: 'center',
                      justifyContent: 'center',
                      paddingHorizontal: 6,
                      paddingVertical: 6,
                      borderRadius: 8,
                      borderWidth: 1,
                      borderColor: on ? theme.accent : theme.border,
                      backgroundColor: on ? theme.accent : theme.surfaceSunken,
                    }}
                  >
                    <Text numberOfLines={1} style={{ color: on ? theme.accentOn : theme.textMuted, fontFamily: theme.font.uiMed, fontSize: 12 }}>
                      {shortLabel(o, match)}
                    </Text>
                    <Mono style={{ fontFamily: theme.font.monoSemi, fontSize: 15, color: on ? theme.accentOn : theme.text }}>
                      {show === 'odds' ? o.odds.toFixed(2) : chance}
                    </Mono>
                  </Pressable>
                </View>
              );
            })}
          </View>
        </Card>
      ))}
    </View>
  );
}
