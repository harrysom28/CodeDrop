import { Body, Mono } from '@/components/ui';
import { inSlip } from '@/lib/betSlip';
import { listMarket, type MarketTab } from '@/lib/markets';
import type { Match, MatchOption } from '@/lib/matches';
import { kickoffTime } from '@/lib/matchText';
import { useSlip } from '@/lib/slipStore';
import { theme } from '@/theme';
import { router } from 'expo-router';
import { memo } from 'react';
import { Pressable, Text, View } from 'react-native';

/** The odds side of every row and heading, so the columns line up. */
export const ODDS_WIDTH = 176;
const GAP = 6;
export const oddsColumns = { width: ODDS_WIDTH, flexDirection: 'row', gap: GAP } as const;

/** One match on one line of the list, with odds that go straight into your slip. */
export const MatchRow = memo(function MatchRow({ match: m, market, line }: { match: Match; market: MarketTab; line: string }) {
  const mine = useSlip((s) => s.picks.find((p) => p.fixtureId === m.id));
  const toggle = useSlip((s) => s.toggle);
  const cells: Array<{ short: string; option?: MatchOption }> =
    market === 'picks'
      ? [{ short: 'Pick', option: m.pick ?? undefined }]
      : listMarket(market).cells(line).map(([short, name, selection]) => ({
          short,
          option: m.options.find((o) => o.market === name && o.selection === selection),
        }));
  const isMine = (o?: MatchOption) => Boolean(mine && o && inSlip([mine], { fixtureId: m.id, ...o }));
  // Your pick on this game may be under another bet type, where the odds shown here can't say so.
  const elsewhere = mine && !cells.some((c) => isMine(c.option)) ? mine.label : null;

  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 16, paddingVertical: 8, borderTopWidth: 1, borderTopColor: theme.border }}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${m.homeTeam} vs ${m.awayTeam}, ${kickoffTime(m.kickoff)}${m.bets ? `, ${m.bets} bets` : ''}${elsewhere ? `, in your slip: ${elsewhere}` : ''}`}
        onPress={() => router.push(`/match/${m.id}`)}
        style={{ flex: 1, minHeight: 56, justifyContent: 'center' }}
      >
        <Text numberOfLines={1} style={{ color: theme.text, fontFamily: theme.font.uiMed, fontSize: 14, lineHeight: 19 }}>{m.homeTeam}</Text>
        <Text numberOfLines={1} style={{ color: theme.text, fontFamily: theme.font.uiMed, fontSize: 14, lineHeight: 19 }}>{m.awayTeam}</Text>
        <Text numberOfLines={1} style={{ color: elsewhere ? theme.accent : theme.textMuted, fontFamily: theme.font.ui, fontSize: 12, lineHeight: 18 }}>
          {elsewhere ? `Slip: ${elsewhere}` : `${kickoffTime(m.kickoff)}${m.bets ? ` · ${m.bets} bets` : ''}`}
        </Text>
      </Pressable>
      <View style={oddsColumns}>
        {m.options.length ? (
          cells.map(({ short, option }) => {
            const on = isMine(option);
            return (
              <Pressable
                key={short}
                accessibilityRole="button"
                accessibilityState={{ selected: on, disabled: !option }}
                accessibilityLabel={
                  option
                    ? `${option.label}, odds ${option.odds.toFixed(2)}, ${m.homeTeam} vs ${m.awayTeam}${market === 'picks' ? `, ${Math.round(option.chance * 100)}% chance` : ''}`
                    : `${short}, no odds`
                }
                disabled={!option}
                onPress={() =>
                  option && toggle({ ...option, fixtureId: m.id, homeTeam: m.homeTeam, awayTeam: m.awayTeam, kickoff: m.kickoff })
                }
                style={{
                  flex: 1,
                  minHeight: 48,
                  flexDirection: 'row',
                  alignItems: 'center',
                  justifyContent: market === 'picks' ? 'space-between' : 'center',
                  gap: 6,
                  paddingHorizontal: market === 'picks' ? 10 : 4,
                  paddingVertical: 4,
                  borderRadius: 8,
                  borderWidth: 1,
                  borderColor: on ? theme.accent : theme.border,
                  backgroundColor: on ? theme.accent : theme.surface,
                }}
              >
                {market === 'picks' && option ? (
                  <View style={{ flex: 1 }}>
                    <Text style={{ color: on ? theme.accentOn : theme.text, fontFamily: theme.font.uiMed, fontSize: 13 }}>{option.label}</Text>
                    <Text style={{ color: on ? theme.accentOn : theme.textMuted, fontFamily: theme.font.ui, fontSize: 12 }}>
                      {Math.round(option.chance * 100)}% chance
                    </Text>
                  </View>
                ) : null}
                <Mono style={{ fontFamily: theme.font.monoSemi, fontSize: 15, color: on ? theme.accentOn : option ? theme.text : theme.textMuted }}>
                  {option ? option.odds.toFixed(2) : '–'}
                </Mono>
              </Pressable>
            );
          })
        ) : (
          <Body muted style={{ flex: 1, textAlign: 'center', fontSize: 13 }}>No odds yet</Body>
        )}
      </View>
    </View>
  );
});
