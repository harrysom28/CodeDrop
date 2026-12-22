import { PickCard, SpottedCard } from '@/components/PickCard';
import { WinnersStrip } from '@/components/WinnersStrip';
import { Body, Empty, ErrorState, IconButton, Loading, TextTabs } from '@/components/ui';
import { apiGet } from '@/lib/api';
import { ApiError } from '@/lib/api';
import { useSession } from '@/lib/session';
import { theme } from '@/theme';
import { useQuery } from '@tanstack/react-query';
import { router } from 'expo-router';
import { useState } from 'react';
import { RefreshControl, ScrollView, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Svg, { Path } from 'react-native-svg';

const TABS = ['all', 'consistent', 'following', 'trending', 'spotted'] as const;
const TAB_LABELS: Record<(typeof TABS)[number], string> = {
  all: 'All',
  consistent: 'Consistent',
  following: 'Following',
  trending: 'Trending',
  spotted: 'Spotted',
};

export default function FeedScreen() {
  const insets = useSafeAreaInsets();
  const [tab, setTab] = useState<(typeof TABS)[number]>('all');
  const lowData = useSession((s) => s.lowData);
  const q = useQuery({
    queryKey: ['feed', tab],
    queryFn: () => apiGet<{ items: Record<string, unknown>[]; relaxed?: boolean }>(`/feed?tab=${tab}`),
    retry: 1,
  });

  return (
    <View style={{ flex: 1, backgroundColor: theme.bg }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', paddingLeft: 16, paddingRight: 8, paddingTop: insets.top + 4 }}>
        <Text style={{ flex: 1, fontFamily: theme.font.title, fontSize: 22, color: theme.text }}>CodeDrop</Text>
        <IconButton label="Leaders" onPress={() => router.push('/leaders')}>
          <Svg width={22} height={22} viewBox="0 0 24 24" fill="none">
            <Path
              d="M8 4h8v6a4 4 0 0 1-8 0V4ZM8 6H4.5c0 3 1.2 5 3.8 5M16 6h3.5c0 3-1.2 5-3.8 5M12 14v5M8.5 20h7"
              stroke={theme.text}
              strokeWidth={1.8}
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </Svg>
        </IconButton>
        <IconButton label="Notifications" onPress={() => router.push('/notifications')}>
          <Svg width={22} height={22} viewBox="0 0 24 24" fill="none">
            <Path
              d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9M13.73 21a2 2 0 0 1-3.46 0"
              stroke={theme.text}
              strokeWidth={1.8}
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </Svg>
        </IconButton>
        <IconButton label="Post a pick" onPress={() => router.push('/post')}>
          <Svg width={24} height={24} viewBox="0 0 24 24" fill="none">
            <Path d="M12 5v14M5 12h14" stroke={theme.text} strokeWidth={2} strokeLinecap="round" />
          </Svg>
        </IconButton>
      </View>
      <TextTabs tabs={TABS.map((id) => ({ id, label: TAB_LABELS[id] }))} value={tab} onChange={setTab} />
      {q.isError && (q.error as ApiError).status === 0 ? (
        <View style={{ backgroundColor: theme.warnSurface, padding: 12, marginHorizontal: 16, borderRadius: 12 }}>
          <Body style={{ color: theme.warn }}>No connection. Showing odds from cache. Retry.</Body>
        </View>
      ) : null}
      {q.isLoading ? (
        <Loading />
      ) : q.isError && !q.data ? (
        <ErrorState message={(q.error as Error).message} onRetry={() => void q.refetch()} />
      ) : !q.data?.items.length ? (
        <Empty
          title="Nothing here yet"
          body={
            tab === 'following'
              ? 'Follow tipsters or switch to All / Spotted for public codes.'
              : tab === 'spotted'
                ? 'No public codes spotted yet.'
                : tab === 'consistent'
                  ? 'No upcoming slips yet. Check back before kickoff.'
                : 'No slips yet. Post a pick or check Spotted for public codes.'
          }
        />
      ) : (
        <ScrollView
          contentContainerStyle={{ padding: 16, paddingBottom: 40 }}
          refreshControl={<RefreshControl refreshing={q.isFetching} onRefresh={() => void q.refetch()} tintColor={theme.accent} />}
        >
          {tab === 'all' ? <WinnersStrip /> : null}
          {tab === 'consistent' ? (
            <View style={{ backgroundColor: theme.accentSurface, borderRadius: 12, padding: 12, marginBottom: 12 }}>
              <Body style={{ color: theme.textSecondary, fontSize: 13 }}>
                {q.data.relaxed
                  ? 'Few short slips today, so this also shows the next most likely ones. Wins often, pays small.'
                  : 'Short, low-odds slips. Wins often, pays small.'}
              </Body>
            </View>
          ) : null}
          {q.data.items.map((item, i) =>
            item.kind === 'spotted' || item.verification === 'unverified' ? (
              <SpottedCard key={String(item._id ?? i)} item={item} lowData={lowData} />
            ) : (
              <PickCard key={String(item._id ?? i)} pick={item} lowData={lowData} />
            ),
          )}
        </ScrollView>
      )}
    </View>
  );
}
