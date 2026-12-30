import { MatchRow, oddsColumns } from '@/components/MatchRow';
import { PointsNote } from '@/components/Points';
import { Sheet } from '@/components/Sheet';
import { Body, Button, Chip, Empty, ErrorState, Loading, TextTabs, Tick } from '@/components/ui';
import { dayOf, filterMatches, leagueChoices, matchSections, type LeagueChoice } from '@/lib/matchList';
import { DEFAULT_LINE, LIST_MARKETS, listMarket, type MarketTab } from '@/lib/markets';
import { useMatches } from '@/lib/matches';
import { kickoffDay } from '@/lib/matchText';
import { theme } from '@/theme';
import { useMemo, useState } from 'react';
import { Pressable, RefreshControl, ScrollView, SectionList, Text, View } from 'react-native';
import Svg, { Path } from 'react-native-svg';

const count = (n: number) => `${n} ${n === 1 ? 'match' : 'matches'}`;

/** Upcoming games with their odds. Filters stay put while the list scrolls. */
export function OddsList() {
  const q = useMatches();
  const [market, setMarket] = useState<MarketTab>('result');
  const [line, setLine] = useState(DEFAULT_LINE);
  const [day, setDay] = useState<string | null>(null);
  const [leagues, setLeagues] = useState<string[]>([]);
  const [choosing, setChoosing] = useState(false);
  const all = q.data?.items;
  const days = useMemo(() => [...new Map((all ?? []).map((m) => [dayOf(m.kickoff), m.kickoff])).entries()].sort(), [all]);
  const choices = useMemo(() => leagueChoices(filterMatches(all ?? [], { day, leagues: [] })), [all, day]);
  const items = useMemo(() => filterMatches(all ?? [], { day, leagues }), [all, day, leagues]);
  const sections = useMemo(() => matchSections(market === 'picks' ? items.filter((m) => m.pick) : items), [items, market]);

  if (q.isLoading) return <Loading />;
  if (q.isError && !all) return <ErrorState message={(q.error as Error).message} onRetry={() => void q.refetch()} />;
  if (!all?.length) return <Empty title="No matches yet" body="Upcoming games appear here as soon as they are loaded." />;
  const record = q.data!.record;
  const only = leagues.length === 1 ? leagues[0]!.split('|')[1] : null;

  return (
    <View style={{ flex: 1 }}>
      <View style={{ gap: 10, paddingTop: 10, paddingBottom: listMarket(market).lines ? 10 : 0 }}>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6, paddingHorizontal: 16 }}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`Choose leagues, ${only ?? (leagues.length ? `${leagues.length} chosen` : 'all shown')}`}
            onPress={() => setChoosing(true)}
            style={{
              minHeight: theme.tap,
              flexDirection: 'row',
              alignItems: 'center',
              gap: 6,
              paddingHorizontal: 14,
              borderRadius: 8,
              borderWidth: 1,
              borderColor: leagues.length ? theme.accentBorder : theme.borderStrong,
              backgroundColor: leagues.length ? theme.accentSurface : 'transparent',
            }}
          >
            <Text numberOfLines={1} style={{ maxWidth: 150, color: leagues.length ? theme.accent : theme.text, fontFamily: theme.font.uiMed }}>
              {only ?? (leagues.length ? `${leagues.length} leagues` : 'Leagues')}
            </Text>
            <Svg width={14} height={14} viewBox="0 0 16 16" fill="none">
              <Path d="M4 6l4 4 4-4" stroke={leagues.length ? theme.accent : theme.textMuted} strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" />
            </Svg>
          </Pressable>
          <Chip label="All days" on={!day} onPress={() => setDay(null)} />
          {days.map(([id, kickoff]) => (
            <Chip key={id} label={kickoffDay(kickoff)} on={day === id} onPress={() => setDay(id)} />
          ))}
        </ScrollView>
        <TextTabs tabs={(Object.keys(LIST_MARKETS) as MarketTab[]).map((id) => ({ id, label: LIST_MARKETS[id].label }))} value={market} onChange={setMarket} />
        {listMarket(market).lines ? (
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6, paddingHorizontal: 16 }}>
            {listMarket(market).lines!.map((l) => (
              <Chip key={l} label={l} on={line === l} onPress={() => setLine(l)} />
            ))}
          </ScrollView>
        ) : null}
      </View>

      {/* Different games start from the top. Switching between odds for the same games keeps your place. */}
      <SectionList
        key={[day, market === 'picks', ...leagues].join()}
        style={{ flex: 1 }}
        sections={sections}
        keyExtractor={(m) => m.id}
        stickySectionHeadersEnabled
        initialNumToRender={12}
        refreshControl={<RefreshControl refreshing={q.isRefetching} onRefresh={() => void q.refetch()} tintColor={theme.accent} />}
        ListHeaderComponent={
          market === 'picks' ? (
            <Body muted style={{ fontSize: 13, paddingHorizontal: 16, paddingBottom: 10 }}>
              {record.settled
                ? `Our picks so far: ${record.won} of ${record.settled} right. We expected ${Math.round(record.expectedRate! * record.settled)}.`
                : 'Our picks have no results yet. Every one is counted here, right or wrong.'}
            </Body>
          ) : undefined
        }
        renderSectionHeader={({ section: s }) => (
          <View
            style={{ flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 16, paddingVertical: 8, borderTopWidth: 1, borderTopColor: theme.border, backgroundColor: theme.surfaceSunken }}
          >
            <View accessible accessibilityRole="header" style={{ flex: 1 }}>
              <Text numberOfLines={1} style={{ color: theme.text, fontFamily: theme.font.uiSemi, fontSize: 14 }}>{s.league}</Text>
              <Text numberOfLines={1} style={{ color: theme.textMuted, fontFamily: theme.font.ui, fontSize: 12 }}>
                {[kickoffDay(s.kickoff), s.country].filter(Boolean).join(' · ')}
              </Text>
            </View>
            {/* Decorative: each odds button already says what it is. */}
            <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={oddsColumns}>
              {listMarket(market).cells(line).map(([short]) => (
                <Text key={short} style={{ flex: 1, textAlign: 'center', color: theme.textMuted, fontFamily: theme.font.uiMed, fontSize: 12 }}>
                  {short}
                </Text>
              ))}
            </View>
          </View>
        )}
        renderItem={({ item }) => <MatchRow match={item} market={market} line={line} />}
        ListEmptyComponent={
          <View style={{ padding: 24, gap: 12 }}>
            <Body style={{ textAlign: 'center' }}>No matches for these filters.</Body>
            <Button
              label="Show all matches"
              variant="outline"
              onPress={() => {
                setDay(null);
                setLeagues([]);
              }}
            />
          </View>
        }
        ListFooterComponent={<PointsNote />}
      />

      <Sheet open={choosing} onClose={() => setChoosing(false)}>
        <LeagueRow label="All leagues" on={!leagues.length} onPress={() => setLeagues([])} />
        {choices.map((c, i) => (
          <LeagueRow
            key={c.id}
            label={c.league}
            choice={c}
            heading={c.country !== choices[i - 1]?.country ? (c.country ?? 'International') : undefined}
            on={leagues.includes(c.id)}
            onPress={() => setLeagues(leagues.includes(c.id) ? leagues.filter((l) => l !== c.id) : [...leagues, c.id])}
          />
        ))}
        <View style={{ marginTop: 12 }}>
          <Button label={`Show ${count(items.length)}`} onPress={() => setChoosing(false)} />
        </View>
      </Sheet>
    </View>
  );
}

function LeagueRow({ label, choice, heading, on, onPress }: { label: string; choice?: LeagueChoice; heading?: string; on: boolean; onPress: () => void }) {
  return (
    <>
      {heading ? <Body muted style={{ fontSize: 12, marginTop: 12 }}>{heading}</Body> : null}
      <Pressable
        accessibilityRole="checkbox"
        accessibilityState={{ checked: on }}
        accessibilityLabel={choice ? `${label}, ${choice.country ?? 'International'}, ${count(choice.count)}` : label}
        onPress={onPress}
        style={{ minHeight: 46, flexDirection: 'row', alignItems: 'center', gap: 12 }}
      >
        <Text style={{ flex: 1, color: theme.text, fontFamily: theme.font.uiMed, fontSize: 15 }}>{label}</Text>
        {choice ? <Body muted>{choice.count}</Body> : null}
        <Tick on={on} />
      </Pressable>
    </>
  );
}
