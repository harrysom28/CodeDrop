import { Body, Button, Card, Empty, ErrorState, Loading, Mono, Screen } from '@/components/ui';
import { apiGet, apiPost } from '@/lib/api';
import { track } from '@/lib/analytics';
import { theme } from '@/theme';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { router } from 'expo-router';
import { useState } from 'react';
import { Pressable, ScrollView, Text, View } from 'react-native';

export default function Leaders() {
  const qc = useQueryClient();
  const [followed, setFollowed] = useState<string[]>([]);
  const q = useQuery({
    queryKey: ['leaderboard'],
    queryFn: () =>
      apiGet<{
        items: Array<{
          tipsterId: string;
          rank: number;
          adjustedRoi: number;
          settled: number;
          avgClv?: number;
          tipster?: { handle?: string; displayName?: string };
        }>;
      }>('/leaderboard?days=90'),
  });
  const follow = useMutation({
    mutationFn: (id: string) => apiPost(`/follows/${id}`),
    onMutate: () => track('follow'),
    onSuccess: (_, id) => {
      setFollowed((f) => [...f, id]);
      void qc.invalidateQueries({ queryKey: ['tipster', id] });
    },
  });

  if (q.isLoading) return <Loading />;
  if (q.isError) return <ErrorState message={(q.error as Error).message} onRetry={() => void q.refetch()} />;

  return (
    <Screen style={{ paddingHorizontal: 0 }}>
      <ScrollView contentContainerStyle={{ padding: 16 }}>
        <Body muted>
          Ranked on adjusted return. It takes 100 settled picks to get in, and shorter records are marked down, so one lucky weekend can't top the table.
        </Body>
        {!q.data?.items.length ? (
          <Empty title="Nobody ranked yet" body="ID-verified tipsters appear after 100 settled locked picks." />
        ) : (
          q.data.items.map((row) => (
            <Card key={row.tipsterId} style={{ marginTop: 10, flexDirection: 'row', alignItems: 'center', gap: 12 }}>
              <Pressable
                accessibilityRole="button"
                onPress={() => router.push(`/tipster/${row.tipsterId}`)}
                style={{ flex: 1, flexDirection: 'row', alignItems: 'center', gap: 12 }}
              >
                <Mono style={{ width: 28, fontSize: 20, color: row.rank <= 3 ? theme.text : theme.textMuted }}>{row.rank}</Mono>
                <View style={{ flex: 1 }}>
                  <Text style={{ color: theme.text, fontFamily: theme.font.uiSemi, fontSize: 15 }}>
                    {row.tipster?.handle ?? row.tipster?.displayName ?? 'tipster'}
                  </Text>
                  <Body muted style={{ fontSize: 13 }}>
                    {row.settled} picks{row.avgClv != null ? ` · Beat close ${(row.avgClv * 100).toFixed(1)}%` : ''}
                  </Body>
                </View>
                <Mono style={{ fontSize: 18, color: row.adjustedRoi >= 0 ? theme.accent : theme.loss }}>
                  {row.adjustedRoi > 0 ? '+' : ''}
                  {(row.adjustedRoi * 100).toFixed(1)}%
                </Mono>
              </Pressable>
              <Button
                label={followed.includes(row.tipsterId) ? 'Following' : 'Follow'}
                variant="outline"
                disabled={followed.includes(row.tipsterId)}
                onPress={() => follow.mutate(row.tipsterId)}
              />
            </Card>
          ))
        )}
      </ScrollView>
    </Screen>
  );
}
